import { randomInt } from "node:crypto";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { admins, baseCredentials, bases, platformSettings, senders, submissions } from "../db/schema.js";
import { isAllowlistedAdmin } from "./admin-x.js";
import { composePostText, pickQueuedMatch } from "./compose.js";
import { decryptSecret } from "./crypto.js";
import { allowPostCallbacks, editBotMessage, sendAdminPostCard } from "./telegram.js";

const ADMIN_CHAT_KEY = "admin_tg_bind";

type ActivityPayload = {
  id?: string;
  text?: string;
  author_id?: string;
  created_at?: string;
  in_reply_to_tweet_id?: string;
  referenced_tweets?: unknown[];
};

export type NotifyResult = "sent" | "auto" | "no_bot" | "no_admin" | "telegram_rejected";

export async function notifyManualPost(
  base: typeof bases.$inferSelect,
  submissionId: string,
  body: string,
): Promise<NotifyResult> {
  if (base.autoPublish) return "auto";
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, base.id)).limit(1);
  if (!cred?.telegramBotTokenEnc) return "no_bot";
  const recipients = await db.select().from(admins).where(isNotNull(admins.telegramUserId));
  if (recipients.length === 0) {
    console.error("manual post has no telegram admin", base.slug);
    return "no_admin";
  }
  const token = decryptSecret(cred.telegramBotTokenEnc);
  if (cred.telegramWebhookSecret) await allowPostCallbacks(token, base.slug, cred.telegramWebhookSecret);
  const text = composePostText(base.prefix, body, base.suffix);
  const notice = `Menfess baru di ${base.name}.\n\n${text}\n\nBuka dengan akun @${base.handleX.replace(/^@/, "")}, lalu kirim. Jika akunnya salah, ganti akun dan tekan Posting lagi.`;
  for (const admin of recipients) {
    if (!admin.telegramUserId) continue;
    const sent = await sendAdminPostCard(token, admin.telegramUserId, notice, text, submissionId);
    if (!sent) continue;
    await db
      .update(submissions)
      .set({ adminChatId: admin.telegramUserId, adminMessageId: sent, updatedAt: new Date() })
      .where(eq(submissions.id, submissionId));
    return "sent";
  }
  return "telegram_rejected";
}

export async function confirmActivityPost(event: { data?: { event_type?: string; payload?: ActivityPayload } }) {
  const payload = event.data?.payload;
  if (event.data?.event_type !== "post.create" || !payload?.id || !payload.text || !payload.author_id || !payload.created_at) {
    return;
  }
  if (payload.in_reply_to_tweet_id || (payload.referenced_tweets && payload.referenced_tweets.length > 0)) return;
  const createdAt = new Date(payload.created_at);
  if (Number.isNaN(createdAt.getTime())) return;
  const owned = await db.select().from(bases).where(eq(bases.xUserId, payload.author_id));
  for (const base of owned) {
    if (base.autoPublish) continue;
    const waiting = await db
      .select()
      .from(submissions)
      .where(and(eq(submissions.baseId, base.id), eq(submissions.status, "queued")))
      .orderBy(asc(submissions.createdAt));
    const hit = pickQueuedMatch({
      text: payload.text,
      createdAt,
      waiting: waiting.map((row) => ({
        id: row.id,
        text: composePostText(base.prefix, row.body, base.suffix),
        createdAt: row.createdAt,
      })),
    });
    if (!hit) continue;
    const [saved] = await db
      .update(submissions)
      .set({
        status: "published",
        xPostId: payload.id,
        publishedAt: createdAt,
        errorCode: null,
        errorDetail: null,
        updatedAt: new Date(),
      })
      .where(and(eq(submissions.id, hit.id), eq(submissions.status, "queued")))
      .returning();
    if (!saved) continue;
    await db.update(bases).set({ lastPublishedAt: createdAt, updatedAt: new Date() }).where(eq(bases.id, base.id));
    if (saved.adminChatId && saved.adminMessageId) {
      const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, base.id)).limit(1);
      if (cred?.telegramBotTokenEnc) {
        await editBotMessage(
          decryptSecret(cred.telegramBotTokenEnc),
          saved.adminChatId,
          saved.adminMessageId,
          `Sudah terbit.\nhttps://x.com/i/status/${payload.id}`,
        );
      }
    }
    return;
  }
}

export async function rememberAdminChat(accountId: string, telegramUserId: bigint) {
  const linked = await db
    .select()
    .from(senders)
    .where(and(eq(senders.accountId, accountId), eq(senders.channel, "x")));
  let bound = false;
  for (const sender of linked) {
    if (!sender.platformSubject || !isAllowlistedAdmin(sender.platformSubject)) continue;
    await db.update(admins).set({ telegramUserId }).where(eq(admins.xUserId, sender.platformSubject));
    bound = true;
  }
  if (!bound) console.error("telegram chat not bound: this chat is not linked to the admin X account");
  return bound;
}

export async function issueAdminChatCode(adminId: string) {
  const code = String(randomInt(100000, 1000000));
  const value = JSON.stringify({ adminId, code, exp: Date.now() + 10 * 60_000 });
  await db
    .insert(platformSettings)
    .values({ key: ADMIN_CHAT_KEY, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value } });
  return code;
}

export async function claimAdminChatCode(code: string, telegramUserId: bigint) {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, ADMIN_CHAT_KEY)).limit(1);
  if (!row) return false;
  let parsed: { adminId?: string; code?: string; exp?: number };
  try {
    parsed = JSON.parse(row.value) as { adminId?: string; code?: string; exp?: number };
  } catch {
    return false;
  }
  if (!parsed.adminId || parsed.code !== code || !parsed.exp || parsed.exp < Date.now()) return false;
  await db.update(admins).set({ telegramUserId: null }).where(eq(admins.telegramUserId, telegramUserId));
  const [saved] = await db
    .update(admins)
    .set({ telegramUserId })
    .where(eq(admins.id, parsed.adminId))
    .returning({ id: admins.id });
  if (!saved) return false;
  await db.delete(platformSettings).where(eq(platformSettings.key, ADMIN_CHAT_KEY));
  return true;
}

export async function rejectFromAdminChat(fromId: bigint, submissionId: string) {
  const [admin] = await db.select().from(admins).where(eq(admins.telegramUserId, fromId)).limit(1);
  if (!admin) return false;
  const [saved] = await db
    .update(submissions)
    .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
    .where(and(eq(submissions.id, submissionId), eq(submissions.status, "queued")))
    .returning();
  return Boolean(saved);
}
