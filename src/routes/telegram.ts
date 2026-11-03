import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { baseCredentials, bases } from "../db/schema.js";
import { accountHasX, claimLinkCode, ensureAccount } from "../lib/accounts.js";
import { upsertSender } from "../lib/auth.js";
import { decryptSecret } from "../lib/crypto.js";
import { sendBotGuidance } from "../lib/telegram.js";
import { timingSafeHeader } from "../lib/telegram-init.js";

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
    message?: { chat?: { id?: number; type?: string }; text?: string; from?: TgUser };
  };
  const message = update.message;
  if (!message) return c.json({ ok: true });
  const chatId = message.chat?.id;
  const fromId = message.from?.id;
  const isPrivate = message.chat?.type === "private" || (!message.chat?.type && chatId === fromId);
  if (!chatId || !fromId || !isPrivate) return c.json({ ok: true });

  const token = decryptSecret(cred.telegramBotTokenEnc);
  const sender = await upsertSender("telegram", String(fromId), {
    displayName: message.from?.first_name,
    handle: message.from?.username,
  });
  const { account } = await ensureAccount(sender);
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
