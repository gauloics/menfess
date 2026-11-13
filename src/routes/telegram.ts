import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { bases } from "../db/schema.js";
import { accountHasX, claimLinkCode, ensureAccount } from "../lib/accounts.js";
import { upsertSender } from "../lib/auth.js";
import { env } from "../env.js";
import { globalWebhookSecret, rememberProfileChat } from "../lib/global-bot.js";
import { claimAdminChatCode, rememberAdminChat, rejectFromAdminChat } from "../lib/manual-post.js";
import { answerCallback, editBotMessage, installAdminCommands, installPublicCommands, sendBotGuidance, sendBotNotice } from "../lib/telegram.js";
import { timingSafeHeader } from "../lib/telegram-init.js";
import { recordWebhookEvent } from "../lib/webhook-events.js";

export const telegramRoutes = new Hono();

type TgUser = {
  id?: number;
  username?: string;
  first_name?: string;
};

type TgUpdate = {
  update_id?: number;
  message?: { chat?: { id?: number; type?: string }; text?: string; from?: TgUser };
  callback_query?: {
    id?: string;
    data?: string;
    from?: TgUser;
    message?: { message_id?: number; chat?: { id?: number } };
  };
};

function tautanCode(text: string | undefined) {
  const m = (text ?? "").trim().match(/^\/tautan(?:@\w+)?\s+(\d{4,12})$/i);
  return m?.[1] ?? null;
}

function startPayload(text: string | undefined) {
  const m = (text ?? "").trim().match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  return m?.[1] ?? null;
}

async function handleTelegramUpdate(token: string, update: TgUpdate, fallbackSlug?: string) {
  await installPublicCommands(token, "global");
  const callback = update.callback_query;
  if (callback?.id) {
    const submissionId = callback.data?.startsWith("cx:") ? callback.data.slice(3) : "";
    const fromId = callback.from?.id;
    const rejected =
      fromId && /^[0-9a-f-]{36}$/i.test(submissionId)
        ? await rejectFromAdminChat(BigInt(fromId), submissionId)
        : false;
    if (rejected && callback.message?.chat?.id && callback.message.message_id) {
      await editBotMessage(token, BigInt(callback.message.chat.id), callback.message.message_id, "Ditolak.");
    }
    await answerCallback(token, callback.id, rejected ? "Ditolak." : "Tidak bisa menolak.");
    return;
  }
  const message = update.message;
  if (!message) return;
  const chatId = message.chat?.id;
  const fromId = message.from?.id;
  const isPrivate = message.chat?.type === "private" || (!message.chat?.type && chatId === fromId);
  if (!chatId || !fromId || !isPrivate) return;

  const sender = await upsertSender("telegram", String(fromId), {
    displayName: message.from?.first_name,
    handle: message.from?.username,
  });
  const { account } = await ensureAccount(sender);
  await rememberProfileChat(account.id, BigInt(chatId));

  const chatCode = (message.text ?? "").trim().match(/^\/chat(?:@\w+)?\s+(\d{4,12})$/i)?.[1];
  if (chatCode) {
    const bound = await claimAdminChatCode(chatCode, BigInt(fromId));
    if (bound) await installAdminCommands(token, BigInt(fromId));
    await sendBotNotice(
      token,
      chatId,
      bound
        ? "Chat ini sekarang menerima kartu posting. Kiriman berikutnya masuk ke sini."
        : "Kode chat tidak valid atau kedaluwarsa. Buat kode baru di dasbor admin.",
    );
    return;
  }

  if (await rememberAdminChat(account.id, BigInt(fromId))) await installAdminCommands(token, BigInt(fromId));

  const payload = startPayload(message.text);
  const [startBase] = payload && payload !== "tautan"
    ? await db.select().from(bases).where(eq(bases.slug, payload)).limit(1)
    : [];
  const slug = startBase?.slug || fallbackSlug;
  const code = tautanCode(message.text);
  if (code && (await accountHasX(account.id))) {
    await sendBotGuidance(token, chatId, slug, {
      hasX: true,
      notice: "Akun X sudah tertaut. Tidak perlu menautkan lagi.",
    });
    return;
  }
  if (code) {
    try {
      await claimLinkCode(sender.id, code);
      await sendBotGuidance(token, chatId, slug, {
        hasX: true,
        notice: "Akun X tertaut. Buka form untuk mengirim. Chat ini tidak menerima menfess.",
      });
    } catch (err) {
      const notice = err instanceof Error ? err.message : "Kode taut tidak valid.";
      await sendBotGuidance(token, chatId, slug, { hasX: false, notice });
    }
    return;
  }

  const linked = payload === "tautan" ? "Chat ini tertaut. Notifikasi dan form menfess masuk lewat bot ini." : undefined;
  await sendBotGuidance(token, chatId, slug, {
    hasX: await accountHasX(account.id),
    notice: linked,
  });
}

telegramRoutes.post("/telegram/webhook", async (c) => {
  if (!env.globalBotToken) return c.json({ ok: true });
  const secret = await globalWebhookSecret();
  const header = c.req.header("x-telegram-bot-api-secret-token") ?? "";
  if (!secret || !timingSafeHeader(header, secret)) return c.json({ ok: false }, 401);
  const update = (await c.req.json().catch(() => ({}))) as TgUpdate;
  const tgEventType = update.callback_query ? "callback_query" : update.message?.text?.startsWith("/") ? "command" : "message";
  await recordWebhookEvent({
    source: "telegram",
    eventType: tgEventType,
    externalEventId: update.update_id ? String(update.update_id) : null,
    payload: update,
    status: "processed",
  });
  await handleTelegramUpdate(env.globalBotToken, update);
  return c.json({ ok: true });
});

telegramRoutes.post("/telegram/:slug/webhook", async (c) => {
  return c.json({ ok: true });
});
