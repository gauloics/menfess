import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { baseCredentials, bases } from "../db/schema.js";
import { decryptSecret } from "../lib/crypto.js";
import { sendOpenForm } from "../lib/telegram.js";
import { timingSafeHeader } from "../lib/telegram-init.js";

export const telegramRoutes = new Hono();

telegramRoutes.post("/telegram/:slug/webhook", async (c) => {
  const slug = c.req.param("slug");
  const [base] = await db.select().from(bases).where(eq(bases.slug, slug)).limit(1);
  if (!base) return c.json({ ok: true });
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, base.id)).limit(1);
  if (!cred?.telegramWebhookSecret || !cred.telegramBotTokenEnc) return c.json({ ok: true });
  const header = c.req.header("x-telegram-bot-api-secret-token") ?? "";
  if (!timingSafeHeader(header, cred.telegramWebhookSecret)) return c.json({ ok: false }, 401);
  const update = (await c.req.json().catch(() => ({}))) as {
    message?: { chat?: { id?: number }; text?: string };
  };
  const chatId = update.message?.chat?.id;
  if (chatId) {
    await sendOpenForm(decryptSecret(cred.telegramBotTokenEnc), chatId, slug);
  }
  return c.json({ ok: true });
});
