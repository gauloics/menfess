import { desc, eq, inArray, lte } from "drizzle-orm";
import { db } from "../db/index.js";
import { accountDetaches, accounts, baseCredentials, linkCodes, platformSettings, senders, submissions } from "../db/schema.js";
import { decryptSecret } from "./crypto.js";
import { ApiError } from "./errors.js";
import { sendBotNotice } from "./telegram.js";

const GRACE_KEY = "unlink_grace_hours";

export async function unlinkGraceHours() {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, GRACE_KEY)).limit(1);
  const n = Number(row?.value ?? 72);
  if (!Number.isFinite(n)) return 72;
  return Math.min(720, Math.max(1, Math.floor(n)));
}

export async function setUnlinkGraceHours(hours: number) {
  const value = String(Math.min(720, Math.max(1, Math.floor(hours))));
  await db
    .insert(platformSettings)
    .values({ key: GRACE_KEY, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value } });
  return Number(value);
}

export async function pendingDetach(accountId: string) {
  const [row] = await db.select().from(accountDetaches).where(eq(accountDetaches.accountId, accountId)).limit(1);
  return row ?? null;
}

export async function assertLinkOpen(accountId: string) {
  if (await pendingDetach(accountId)) throw new ApiError("DETACH_HOLD");
}

export async function scheduleDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE");
  const members = await db.select().from(senders).where(eq(senders.accountId, me.accountId));
  const dropChannel = me.channel === "telegram" ? "x" : "telegram";
  if (!members.some((s) => s.channel === dropChannel)) throw new ApiError("DETACH_NONE");
  if (await pendingDetach(me.accountId)) throw new ApiError("DETACH_PENDING");
  const hours = await unlinkGraceHours();
  const executeAt = new Date(Date.now() + hours * 3_600_000);
  await db.insert(accountDetaches).values({
    id: crypto.randomUUID(),
    accountId: me.accountId,
    channel: dropChannel,
    executeAt,
  });
  if (dropChannel === "telegram") {
    const tg = members.find((s) => s.channel === "telegram" && s.platformSubject);
    if (tg) await notifyTelegram(tg.id, tg.platformSubject!, executeAt);
  }
  return { channel: dropChannel, execute_at: executeAt.toISOString(), grace_hours: hours };
}

export async function cancelDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE", { message: "Tidak ada penggantian yang menunggu." });
  const row = await pendingDetach(me.accountId);
  if (!row) throw new ApiError("DETACH_NONE", { message: "Tidak ada penggantian yang menunggu." });
  await db.delete(accountDetaches).where(eq(accountDetaches.id, row.id));
}

export async function executeDueDetaches() {
  const due = await db.select().from(accountDetaches).where(lte(accountDetaches.executeAt, new Date()));
  for (const row of due) {
    const members = await db.select().from(senders).where(eq(senders.accountId, row.accountId));
    const leaving = members.filter((s) => s.channel === row.channel);
    const staying = members.filter((s) => s.channel !== row.channel);
    if (!leaving.length || !staying.length) {
      await db.delete(accountDetaches).where(eq(accountDetaches.id, row.id));
      continue;
    }
    const keeper = staying[0]!;
    const leavingIds = leaving.map((s) => s.id);
    await db.transaction(async (tx) => {
      await tx.update(submissions).set({ senderId: keeper.id }).where(inArray(submissions.senderId, leavingIds));
      for (const sender of leaving) {
        const id = crypto.randomUUID();
        await tx.insert(accounts).values({ id, credits: 0 });
        await tx.update(senders).set({ accountId: id }).where(eq(senders.id, sender.id));
      }
      await tx.delete(linkCodes).where(eq(linkCodes.accountId, row.accountId));
      await tx.delete(accountDetaches).where(eq(accountDetaches.id, row.id));
    });
  }
}

async function notifyTelegram(senderId: string, chatIdRaw: string, executeAt: Date) {
  const chatId = Number(chatIdRaw);
  if (!Number.isFinite(chatId) || chatId <= 0) return;
  const [latest] = await db
    .select({ baseId: submissions.baseId })
    .from(submissions)
    .where(eq(submissions.senderId, senderId))
    .orderBy(desc(submissions.createdAt))
    .limit(1);
  if (!latest) return;
  const [cred] = await db
    .select({ tokenEnc: baseCredentials.telegramBotTokenEnc })
    .from(baseCredentials)
    .where(eq(baseCredentials.baseId, latest.baseId))
    .limit(1);
  if (!cred?.tokenEnc) return;
  const when = executeAt.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
  try {
    await sendBotNotice(
      decryptSecret(cred.tokenEnc),
      chatId,
      `Ada permintaan melepas akun Telegram ini dari tautan X. Kredit tetap di akun X. Buka Mini App sebelum ${when} untuk membatalkan, kalau Telegram ini memang masih milikmu.`,
    );
  } catch (err) {
    console.error("detach notify", err);
  }
}
