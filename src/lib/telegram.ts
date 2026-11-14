import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { bases } from "../db/schema.js";
import { env } from "../env.js";
import { intentPostUrl } from "./compose.js";
import { ApiError } from "./errors.js";
import { parseAndVerifyInitData } from "./telegram-init.js";

export { parseAndVerifyInitData, timingSafeHeader } from "./telegram-init.js";

export async function resolveTelegramInitData(initData: string, slugHint?: string) {
  if (!env.globalBotToken) return null;
  const user = parseAndVerifyInitData(initData, env.globalBotToken);
  if (!user) return null;
  const [base] = slugHint
    ? await db.select().from(bases).where(eq(bases.slug, slugHint)).limit(1)
    : [];
  return { user, base: base ?? null, botToken: env.globalBotToken };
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

const publicCommands = [
  { command: "start", description: "Buka petunjuk dan form menfess" },
  { command: "tautan", description: "Tautkan akun X dengan kode dari web" },
];

const adminCommands = [
  ...publicCommands,
  { command: "chat", description: "Daftarkan chat admin dengan kode dari dasbor" },
];

async function setCommandMenu(token: string, commands: { command: string; description: string }[], scope: object) {
  const json = await botCall(token, "setMyCommands", { commands, scope });
  if (!json.ok) console.error("telegram commands", json.description);
}

const publicCommandsReady = new Set<string>();

export async function installPublicCommands(token: string, slug?: string) {
  if (slug && publicCommandsReady.has(slug)) return;
  if (slug) publicCommandsReady.add(slug);
  await setCommandMenu(token, publicCommands, { type: "default" });
  await setCommandMenu(token, publicCommands, { type: "all_private_chats" });
}

export async function installAdminCommands(token: string, chatId: bigint) {
  await setCommandMenu(token, adminCommands, { type: "chat", chat_id: chatId.toString() });
}

function formKeyboard(slug?: string) {
  const publicUrl = env.publicBaseUrl.replace(/\/$/, "") || "https://t.me";
  const url = slug ? `${publicUrl}/?base=${encodeURIComponent(slug)}` : publicUrl;
  return {
    inline_keyboard: [[{ text: "Buka form", web_app: { url } }]],
  };
}

export async function sendBotGuidance(
  token: string,
  chatId: number,
  slug: string | undefined,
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
    text: "Masuk dengan kata sandi akun X. Login Google tidak bekerja di Mini App Telegram: tombol itu membuka browser lain dan tidak kembali ke aplikasi.",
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

export async function sendBotNotice(token: string, chatId: number | bigint, text: string) {
  await botCall(token, "sendMessage", { chat_id: chatId.toString(), text });
}

export async function sendAdminPostCard(
  token: string,
  chatId: bigint,
  text: string,
  postText: string,
  submissionId: string,
) {
  const url = intentPostUrl(postText);
  const actions = url
    ? [
        { text: "Posting", url },
        { text: "Tolak", callback_data: `cx:${submissionId}` },
      ]
    : [{ text: "Tolak", callback_data: `cx:${submissionId}` }];
  const json = await botCall(token, "sendMessage", {
    chat_id: chatId.toString(),
    text: url ? text : `${text}\n\nTeks terlalu panjang untuk tombol. Salin teks di atas, lalu tempel di composer X.`,
    reply_markup: { inline_keyboard: [actions] },
  });
  if (!json.ok) {
    console.error("telegram admin card", json.description);
    return null;
  }
  const messageId = Number(json.result?.message_id);
  return Number.isFinite(messageId) ? messageId : null;
}

export async function editBotMessage(token: string, chatId: bigint, messageId: number, text: string) {
  await botCall(token, "editMessageText", {
    chat_id: chatId.toString(),
    message_id: messageId,
    text,
    reply_markup: { inline_keyboard: [] },
  });
}

export async function answerCallback(token: string, callbackId: string, text: string) {
  await botCall(token, "answerCallbackQuery", { callback_query_id: callbackId, text });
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
