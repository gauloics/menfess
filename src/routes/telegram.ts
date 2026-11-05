import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { baseCredentials, bases } from "../db/schema.js";
import { accountHasX, claimLinkCode, ensureAccount } from "../lib/accounts.js";
import { upsertSender } from "../lib/auth.js";
import { decryptSecret } from "../lib/crypto.js";
import { claimAdminChatCode, rememberAdminChat, rejectFromAdminChat } from "../lib/manual-post.js";
import { answerCallback, editBotMessage, installAdminCommands, installPublicCommands, sendBotGuidance, sendBotNotice } from "../lib/telegram.js";
import { timingSafeHeader } from "../lib/telegram-init.js";
import { recordWebhookEvent, updateWebhookEventStatus } from "../lib/webhook-events.js";

export const telegramRoutes = new Hono();

type TgUser = {
  id?: number;
  username?: string;
  first_name?: string;
};

function tautanCode(text: string | undefined) {
  const m = (text ?? "").trim().match(/^\/tautan(?:@\w+)?\s+(\d{4,12})$/i);
  return m?.[1] ?? null;
}

telegramRoutes.post("/telegram/:slug/webhook", async (c) => {
  const slug = c.req.param("slug");
  const [base] = await db.select().from(bases).where(eq(bases.slug, slug)).limit(1);
  if (!base) return c.json({ ok: true });
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, base.id)).limit(1);
  if (!cred?.telegramWebhookSecret || !cred.telegramBotTokenEnc) return c.json({ ok: true });
    const header = c.req.header("x-telegram-bot-api-secret-token") ?? "";
  if (!timingSafeHeader(header, cred.telegramWebhookSecret)) return c.json({ ok: false }, 401);
  const update = (await c.req.json().catch(() => ({}))) as {
    update_id?: number;
    message?: { chat?: { id?: number; type?: string }; text?: string; from?: TgUser };
    callback_query?: {
      id?: string;
      data?: string;
      from?: TgUser;
      message?: { message_id?: number; chat?: { id?: number } };
    };
  };

  const tgEventType = update.callback_query ? "callback_query" : update.message?.text?.startsWith("/") ? "command" : "message";
  const recorded = await recordWebhookEvent({
    source: "telegram",
    eventType: tgEventType,
    externalEventId: update.update_id ? String(update.update_id) : null,
    payload: update,
    status: "processed",
  });
  const token = decryptSecret(cred.telegramBotTokenEnc);
  await installPublicCommands(token, slug);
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
    return c.json({ ok: true });
  }
  const message = update.message;
  if (!message) return c.json({ ok: true });
  const chatId = message.chat?.id;
  const fromId = message.from?.id;
  const isPrivate = message.chat?.type === "private" || (!message.chat?.type && chatId === fromId);
  if (!chatId || !fromId || !isPrivate) return c.json({ ok: true });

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
    return c.json({ ok: true });
  }

  const sender = await upsertSender("telegram", String(fromId), {
    displayName: message.from?.first_name,
    handle: message.from?.username,
  });
  const { account } = await ensureAccount(sender);
  if (await rememberAdminChat(account.id, BigInt(fromId))) await installAdminCommands(token, BigInt(fromId));
  const code = tautanCode(message.text);
  if (code && (await accountHasX(account.id))) {
    await sendBotGuidance(token, chatId, slug, {
      hasX: true,
      notice: "Akun X sudah tertaut. Tidak perlu menautkan lagi.",
    });
    return c.json({ ok: true });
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
    return c.json({ ok: true });
  }

  await sendBotGuidance(token, chatId, slug, { hasX: await accountHasX(account.id) });
  return c.json({ ok: true });
});
