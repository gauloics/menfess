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

export function isTautanCommand(text: string | undefined): boolean {
  return /^\/(?:tautan|tautkan)(?:@\w+)?(?:\s+.*)?$/i.test((text ?? "").trim());
}

export function tautanCode(text: string | undefined): string | null {
  const m = (text ?? "").trim().match(/^\/(?:tautan|tautkan)(?:@\w+)?\s+(\d{4,12})$/i);
  return m?.[1] ?? null;
}

export function isCancelCommand(text: string | undefined): boolean {
  const t = (text ?? "").trim();
  return /^\/(?:batal|cancel)(?:@\w+)?$/i.test(t) || /^(?:batal|cancel)$/i.test(t);
}

export function startPayload(text: string | undefined): string | null {
  const m = (text ?? "").trim().match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  return m?.[1] ?? null;
}

const publicCommands = [
  { command: "start", description: "Buka petunjuk dan form menfess" },
  { command: "tautkan", description: "Tautkan akun X dengan kode dari web" },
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
  const url = slug ? `${publicUrl}/tg?base=${encodeURIComponent(slug)}` : `${publicUrl}/tg`;
  return {
    inline_keyboard: [[{ text: "🚀 Buka Mini App", web_app: { url } }]],
  };
}

export type BotGuidanceOptions = {
  hasX: boolean;
  notice?: string;
  linkCode?: string;
  unfollowSubActive?: boolean;
  tgChannelActive?: boolean;
  userPoints?: number;
  xHandle?: string | null;
  tgUsername?: string | null;
};

export function formatTelegramGuidance(
  slug: string | undefined,
  input: BotGuidanceOptions,
): { text: string; buttonText: string; url: string; parseMode?: "HTML" } {
  const publicUrl = env.publicBaseUrl.replace(/\/$/, "") || "https://t.me";
  const url = slug ? `${publicUrl}/tg?base=${encodeURIComponent(slug)}` : `${publicUrl}/tg`;

  if (input.notice) {
    return {
      text: input.notice,
      buttonText: "🚀 Buka Mini App",
      url,
      parseMode: "HTML",
    };
  }

  // When all unfollow tracker prerequisites are met for Telegram
  if (input.hasX && input.unfollowSubActive && input.tgChannelActive) {
    const greetingUser = input.tgUsername ? `@${input.tgUsername.replace(/^@/, "")}` : "Kak";
    const xUser = input.xHandle ? `@${input.xHandle.replace(/^@/, "")}` : "akun X Anda";
    const points = input.userPoints ?? 0;

    const text =
      `Halo ${greetingUser}! 🎉 Sempurna! Akun Telegram Anda telah tertaut dengan ${xUser} dan langganan pelacak unfollow aktif.\n\n` +
      `📊 Status Akun Anda:\n` +
      `• Saldo Poin Tools: ${points} Poin\n` +
      `• Saluran Notifikasi Telegram: Aktif\n\n` +
      `ℹ️ Informasi Fitur:\n` +
      `Saat ini belum ada fitur lain yang dapat dilakukan melalui chat bot ini selain menerima notifikasi unfollow otomatis dan pengiriman menfess melalui Mini App.\n\n` +
      `💡 Ada saran atau permintaan fitur baru? Silakan kirimkan DM langsung ke akun @AE_Confess di X.\n\n` +
      `Kelola akun atau kirim menfess di Studio:\n👉 ${publicUrl}/profil`;

    return {
      text,
      buttonText: "🚀 Buka Mini App",
      url,
    };
  }

  if (input.hasX) {
    return {
      text: "✅ Akun Anda sudah tertaut dengan X. Kirim menfess lewat Mini App/form, bukan lewat chat ini.",
      buttonText: "🚀 Buka Form Menfess",
      url,
    };
  }

  const codeBlock = input.linkCode
    ? `\n\n🔑 <b>Kode Tautan Telegram Anda:</b>\n👉 <code>${input.linkCode}</code> <i>(ketuk untuk menyalin)</i>\n⏱️ Berlaku selama 10 menit.\n\n<b>Cara Menautkan Langsung:</b>\n1. Buka Mini App / Web Menfess.\n2. Pada kartu 'Sambungkan Telegram', masukkan kode di atas lalu klik Tautkan.`
    : "";

  const text = `👋 Halo! Akun Telegram ini <b>belum tertaut</b> dengan akun X.${codeBlock}\n\n💡 <i>Punya kode dari web?</i> Klik tombol di bawah atau ketik /tautkan`;

  return {
    text,
    buttonText: "🚀 Buka Mini App",
    url,
    parseMode: "HTML",
  };
}

export async function sendBotGuidance(
  token: string,
  chatId: number,
  slug: string | undefined,
  input: BotGuidanceOptions,
) {
  const guidance = formatTelegramGuidance(slug, input);

  if (!input.hasX && !input.notice) {
    await botCall(token, "sendMessage", {
      chat_id: chatId,
      text: guidance.text,
      parse_mode: guidance.parseMode,
      reply_markup: {
        inline_keyboard: [
          [{ text: guidance.buttonText, web_app: { url: guidance.url } }],
          [{ text: "🔗 Masukkan Kode dari Web", callback_data: "link:prompt" }],
        ],
      },
    });
    return;
  }

  await botCall(token, "sendMessage", {
    chat_id: chatId,
    text: guidance.text,
    ...(guidance.parseMode ? { parse_mode: guidance.parseMode } : {}),
    reply_markup: {
      inline_keyboard: [[{ text: guidance.buttonText, web_app: { url: guidance.url } }]],
    },
  });
}

export async function sendInstantDetachConfirmation(
  token: string,
  chatId: bigint,
  requestId: string,
  initiatorHandle: string,
  credits: number,
  expiresAt: Date,
) {
  const timeStr = expiresAt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  const text = `⚠️ <b>Permintaan Pelepasan Akun Seketika</b>\n\nAkun X <b>@${initiatorHandle}</b> meminta untuk melepaskan akun Telegram ini dari tautan sekarang juga.\n\n🔒 <b>Ketentuan Keamanan & Kredit:</b>\n• Seluruh sisa kredit (<b>${credits} kredit</b>) dan riwayat kiriman <b>TETAP</b> berada di akun X @${initiatorHandle}.\n• Akun Telegram ini akan dilepas dan menjadi akun baru mandiri dengan 0 kredit.\n• Tindakan ini tidak dapat dibatalkan setelah disetujui.\n\n⏱️ <i>Konfirmasi berlaku hingga pukul ${timeStr} (15 menit).</i>`;

  const keyboard = {
    inline_keyboard: [
      [{ text: "✅ Setujui Pelepasan Seketika", callback_data: `idt:${requestId}:approve` }],
      [{ text: "❌ Tolak & Batalkan", callback_data: `idt:${requestId}:reject` }],
    ],
  };

  const res = await botCall(token, "sendMessage", {
    chat_id: chatId.toString(),
    text,
    parse_mode: "HTML",
    reply_markup: keyboard,
  });

  const messageId = Number(res.result?.message_id);
  return { messageId: Number.isFinite(messageId) ? messageId : null };
}

export async function sendBotPromptWithCancel(
  token: string,
  chatId: number | bigint,
  text: string,
) {
  return botCall(token, "sendMessage", {
    chat_id: chatId.toString(),
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "❌ Batalkan", callback_data: "link:cancel" }]],
    },
  });
}

export async function sendXLoginButton(token: string, chatId: number, authorizeUrl: string) {
  const json = await botCall(token, "sendMessage", {
    chat_id: chatId,
    text: "Gunakan username, email, atau nomor ponsel dan kata sandi akun X. Tombol 'Login Google' tidak didukung di Telegram Mini App karena tidak akan kembali ke aplikasi.",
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

export async function editBotMessage(
  token: string,
  chatId: bigint,
  messageId: number,
  text: string,
  parseMode?: "HTML" | "Markdown" | "MarkdownV2",
) {
  await botCall(token, "editMessageText", {
    chat_id: chatId.toString(),
    message_id: messageId,
    text,
    ...(parseMode ? { parse_mode: parseMode } : {}),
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
