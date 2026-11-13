import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, platformSettings } from "../db/schema.js";
import { env } from "../env.js";
import { newToken } from "./crypto.js";
import { installPublicCommands, sendBotNotice, telegramGetMe } from "./telegram.js";

const SECRET_KEY = "global_bot_webhook_secret";
const USERNAME_KEY = "global_bot_username";

export type GlobalBotView = { ok: boolean; username: string | null };

let view: GlobalBotView = { ok: false, username: null };

export function globalBotView() {
  return view;
}

async function setting(key: string) {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, key)).limit(1);
  return row?.value ?? null;
}

async function saveSetting(key: string, value: string) {
  await db
    .insert(platformSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value } });
}

export async function globalBotUsername() {
  return view.username ?? (await setting(USERNAME_KEY));
}

export function globalBotLink(start = "tautan") {
  if (!view.username) return null;
  return `https://t.me/${view.username}?start=${encodeURIComponent(start)}`;
}

export async function installGlobalBot() {
  const token = env.globalBotToken;
  if (!token) {
    view = { ok: false, username: null };
    return;
  }
  try {
    const me = await telegramGetMe(token);
    view = { ok: false, username: me.username ?? null };
    if (me.username) await saveSetting(USERNAME_KEY, me.username);
    await installPublicCommands(token);
    const publicUrl = env.publicBaseUrl.replace(/\/$/, "");
    if (!publicUrl.startsWith("https://")) {
      console.error("global bot webhook skipped: PUBLIC_BASE_URL is not https");
      return;
    }
    let secret = await setting(SECRET_KEY);
    if (!secret) {
      secret = newToken();
      await saveSetting(SECRET_KEY, secret);
    }
    const set = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `${publicUrl}/v1/telegram/webhook`,
        secret_token: secret,
        allowed_updates: ["message", "callback_query"],
      }),
    });
    const json = (await set.json()) as { ok?: boolean; description?: string };
    if (!json.ok) {
      console.error("global bot webhook", json.description);
      return;
    }
    await fetch(`https://api.telegram.org/bot${token}/setChatMenuButton`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        menu_button: { type: "web_app", text: "Kirim menfess", web_app: { url: publicUrl } },
      }),
    });
    view = { ok: true, username: me.username ?? view.username };
  } catch (err) {
    console.error("global bot install", err);
    view = { ok: false, username: view.username };
  }
}

export async function globalWebhookSecret() {
  return setting(SECRET_KEY);
}

export async function rememberProfileChat(accountId: string, chatId: bigint) {
  await db.update(accounts).set({ profileTelegramChatId: chatId }).where(eq(accounts.id, accountId));
}

export async function profileChatForAccount(accountId: string) {
  const [row] = await db
    .select({ chatId: accounts.profileTelegramChatId })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return row?.chatId ?? null;
}

export async function sendGlobalText(chatId: bigint, text: string) {
  if (!env.globalBotToken) return false;
  try {
    await sendBotNotice(env.globalBotToken, chatId, text);
    return true;
  } catch (err) {
    console.error("global bot send", err);
    return false;
  }
}
