import { db } from "../db/index.js";
import { baseCredentials, bases } from "../db/schema.js";
import { env } from "../env.js";
import { decryptSecret, newToken } from "./crypto.js";
import { ApiError } from "./errors.js";
import { parseAndVerifyInitData } from "./telegram-init.js";

export { parseAndVerifyInitData, timingSafeHeader } from "./telegram-init.js";

export async function resolveTelegramInitData(initData: string, slugHint?: string) {
  const creds = await db.select().from(baseCredentials);
  const allBases = await db.select().from(bases);
  const byId = new Map(allBases.map((b) => [b.id, b]));
  const ordered = slugHint
    ? [
        ...creds.filter((c) => byId.get(c.baseId)?.slug === slugHint),
        ...creds.filter((c) => byId.get(c.baseId)?.slug !== slugHint),
      ]
    : creds;
  for (const cred of ordered) {
    if (!cred.telegramBotTokenEnc) continue;
    const token = decryptSecret(cred.telegramBotTokenEnc);
    const user = parseAndVerifyInitData(initData, token);
    if (user) return { user, base: byId.get(cred.baseId)!, botToken: token, cred };
  }
  return null;
}

async function botCall(token: string, method: string, body: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json()) as { ok: boolean; result?: Record<string, unknown>; description?: string };
}

export async function telegramGetMe(token: string) {
  const json = await botCall(token, "getMe", {});
  if (!json.ok || !json.result) {
    throw new ApiError("UNAVAILABLE", { message: json.description || "Bot Telegram tidak valid." });
  }
  return json.result as { id: number; username?: string };
}

export async function installBaseBot(baseSlug: string, token: string) {
  const me = await telegramGetMe(token);
  const secret = newToken();
  const publicUrl = env.publicBaseUrl.replace(/\/$/, "");
  if (publicUrl.startsWith("https://")) {
    const webhook = `${publicUrl}/v1/telegram/${baseSlug}/webhook`;
    const mini = `${publicUrl}/?base=${encodeURIComponent(baseSlug)}`;
    await botCall(token, "setWebhook", {
      url: webhook,
      secret_token: secret,
      allowed_updates: ["message"],
    });
    await botCall(token, "setChatMenuButton", {
      menu_button: { type: "web_app", text: "Kirim menfess", web_app: { url: mini } },
    });
  }
  return { me, secret };
}

function formKeyboard(slug: string) {
  const publicUrl = env.publicBaseUrl.replace(/\/$/, "") || "https://t.me";
  return {
    inline_keyboard: [[{ text: "Buka form", web_app: { url: `${publicUrl}/?base=${encodeURIComponent(slug)}` } }]],
  };
}

export async function sendBotGuidance(
  token: string,
  chatId: number,
  slug: string,
  input: { hasX: boolean; notice?: string },
) {
  const text = input.notice
    ? input.notice
    : input.hasX
      ? "Kirim menfess lewat form, bukan lewat chat ini."
      : "Belum taut akun X. Buka form, ketuk Buka login X (browser sistem). Cadangan: di web masuk X, buat kode, lalu kirim /tautan 123456 di sini. Menfess dari chat tidak diterima.";
  await botCall(token, "sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: formKeyboard(slug),
  });
}

export async function sendXLoginButton(token: string, chatId: number, authorizeUrl: string) {
  const json = await botCall(token, "sendMessage", {
    chat_id: chatId,
    text: "Ketuk tombol di bawah untuk masuk akun X di browser. Setelah selesai, buka form lagi.",
    reply_markup: {
      inline_keyboard: [[{ text: "Masuk dengan X", url: authorizeUrl }]],
    },
  });
  if (!json.ok) {
    throw new Error(json.description || "Gagal mengirim tombol login X ke chat Telegram.");
  }
  const messageId = Number(json.result?.message_id);
  if (!Number.isFinite(messageId)) {
    throw new Error("Telegram tidak mengembalikan pesan login.");
  }
  return messageId;
}

export async function sendBotNotice(token: string, chatId: number, text: string) {
  await botCall(token, "sendMessage", { chat_id: chatId, text });
}

export async function finishXLoginMessage(token: string, chatId: number, messageId: number | null, text: string) {
  if (messageId && messageId > 0) {
    const edited = await botCall(token, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: { inline_keyboard: [] },
    });
    if (edited.ok) return;
  }
  await botCall(token, "sendMessage", { chat_id: chatId, text });
}
