import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { accounts, bases, senders } from "../db/schema.js";
import { unfollowSubscriptionId } from "../lib/x-activity.js";
import { getCreatorNotificationSettings } from "../lib/creator-analytics.js";
import { accountHasX, claimLinkCode, ensureAccount, issueLinkCode } from "../lib/accounts.js";
import { upsertSender } from "../lib/auth.js";
import { env } from "../env.js";
import { globalWebhookSecret, rememberProfileChat } from "../lib/global-bot.js";
import { claimAdminChatCode, rememberAdminChat, rejectFromAdminChat } from "../lib/manual-post.js";
import { approveInstantDetach, rejectInstantDetach } from "../lib/detach.js";
import {
  answerCallback,
  editBotMessage,
  installAdminCommands,
  installPublicCommands,
  isCancelCommand,
  isTautanCommand,
  sendBotGuidance,
  sendBotNotice,
  sendBotPromptWithCancel,
  startPayload,
  tautanCode,
} from "../lib/telegram.js";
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
  message?: { chat?: { id?: number; type?: string }; message_id?: number; text?: string; from?: TgUser };
  callback_query?: {
    id?: string;
    data?: string;
    from?: TgUser;
    message?: { message_id?: number; chat?: { id?: number } };
  };
};

type UserLinkState = {
  step: "awaiting_code";
  expiresAt: number;
};

const userLinkStates = new Map<number, UserLinkState>();

function getUserLinkState(userId: number): UserLinkState | null {
  const s = userLinkStates.get(userId);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    userLinkStates.delete(userId);
    return null;
  }
  return s;
}

function setUserLinkState(userId: number, step: "awaiting_code") {
  userLinkStates.set(userId, { step, expiresAt: Date.now() + 5 * 60_000 });
}

function clearUserLinkState(userId: number) {
  userLinkStates.delete(userId);
}

async function handleTelegramUpdate(token: string, update: TgUpdate, fallbackSlug?: string) {
  await installPublicCommands(token, "global");
  const callback = update.callback_query;
  if (callback?.id) {
    const fromId = callback.from?.id;
    const chatId = callback.message?.chat?.id;
    const msgId = callback.message?.message_id;

    if (callback.data === "link:cancel") {
      if (fromId) clearUserLinkState(fromId);
      if (chatId && msgId) {
        await editBotMessage(token, BigInt(chatId), msgId, "❌ Penautan dibatalkan.");
      }
      await answerCallback(token, callback.id, "Penautan dibatalkan.");
      return;
    }

    if (callback.data === "link:prompt") {
      if (fromId) setUserLinkState(fromId, "awaiting_code");
      if (chatId) {
        await sendBotPromptWithCancel(
          token,
          chatId,
          "🔗 <b>Masukkan Kode Taut dari Web / Mini App:</b>\n\nSilakan balas chat ini dengan 6 digit kode yang Anda dapatkan di web / Mini App.\n\n<i>Ketik /batal atau klik tombol di bawah untuk membatalkan.</i>",
        );
      }
      await answerCallback(token, callback.id, "Silakan masukkan kode.");
      return;
    }

    if (callback.data?.startsWith("idt:")) {
      const parts = callback.data.split(":");
      const reqId = parts[1];
      const action = parts[2];

      if (!reqId || !fromId) {
        await answerCallback(token, callback.id, "Data tidak valid.");
        return;
      }

      try {
        if (action === "approve") {
          await approveInstantDetach(reqId, BigInt(fromId));
          if (chatId && msgId) {
            await editBotMessage(
              token,
              BigInt(chatId),
              msgId,
              "✅ <b>Akun Telegram Berhasil Dilepas</b>\n\nAkun Telegram ini telah dipisahkan ke akun baru mandiri dengan 0 kredit. Seluruh sisa kredit dan riwayat posting tetap berada di akun X.",
              "HTML",
            );
          }
          await answerCallback(token, callback.id, "✅ Pelepasan akun disetujui.");
        } else if (action === "reject") {
          await rejectInstantDetach(reqId, BigInt(fromId));
          if (chatId && msgId) {
            await editBotMessage(
              token,
              BigInt(chatId),
              msgId,
              "❌ <b>Pelepasan Ditolak</b>\n\nPermintaan pelepasan seketika telah ditolak. Akun Anda tetap tertaut.",
              "HTML",
            );
          }
          await answerCallback(token, callback.id, "❌ Pelepasan akun ditolak.");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Gagal memproses pelepasan.";
        await answerCallback(token, callback.id, msg);
      }
      return;
    }

    const submissionId = callback.data?.startsWith("cx:") ? callback.data.slice(3) : "";
    const rejected =
      fromId && /^[0-9a-f-]{36}$/i.test(submissionId)
        ? await rejectFromAdminChat(BigInt(fromId), submissionId)
        : false;
    if (rejected && chatId && msgId) {
      await editBotMessage(token, BigInt(chatId), msgId, "Ditolak.");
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

  if (isCancelCommand(message.text)) {
    clearUserLinkState(fromId);
    await sendBotNotice(token, chatId, "❌ Penautan dibatalkan.");
    return;
  }

  const userState = getUserLinkState(fromId);
  if (userState?.step === "awaiting_code") {
    const trimmed = (message.text ?? "").trim();
    if (trimmed.startsWith("/") && !isTautanCommand(trimmed)) {
      clearUserLinkState(fromId);
    } else {
      const directCode = trimmed.match(/^(\d{4,12})$/)?.[1] || tautanCode(trimmed);
      if (directCode) {
        clearUserLinkState(fromId);
        if (await accountHasX(account.id)) {
          await sendBotGuidance(token, chatId, fallbackSlug, {
            hasX: true,
            notice: "✅ Akun X sudah tertaut. Tidak perlu menautkan lagi.",
          });
          return;
        }
        try {
          await claimLinkCode(sender.id, directCode);
          await sendBotGuidance(token, chatId, fallbackSlug, {
            hasX: true,
            notice: "✅ <b>Akun X Berhasil Ditautkan!</b>\n\nNotifikasi dan form menfess kini aktif. Anda dapat langsung membuka Mini App.",
          });
        } catch (err) {
          const notice = err instanceof Error ? err.message : "Kode taut tidak valid.";
          await sendBotPromptWithCancel(
            token,
            chatId,
            `❌ <b>${notice}</b>\n\nSilakan masukkan kode yang benar, atau klik tombol di bawah untuk membatalkan:`,
          );
          setUserLinkState(fromId, "awaiting_code");
        }
        return;
      } else {
        await sendBotPromptWithCancel(
          token,
          chatId,
          "⚠️ Format kode tidak sesuai (harus 6 digit angka).\n\nSilakan ketik kode yang benar, atau klik tombol Batalkan:",
        );
        return;
      }
    }
  }

  if (isTautanCommand(message.text)) {
    const code = tautanCode(message.text);
    if (code) {
      clearUserLinkState(fromId);
      if (await accountHasX(account.id)) {
        await sendBotGuidance(token, chatId, fallbackSlug, {
          hasX: true,
          notice: "✅ Akun X sudah tertaut. Tidak perlu menautkan lagi.",
        });
        return;
      }
      try {
        await claimLinkCode(sender.id, code);
        await sendBotGuidance(token, chatId, fallbackSlug, {
          hasX: true,
          notice: "✅ <b>Akun X Berhasil Ditautkan!</b>\n\nNotifikasi dan form menfess kini aktif.",
        });
      } catch (err) {
        const notice = err instanceof Error ? err.message : "Kode taut tidak valid.";
        await sendBotPromptWithCancel(
          token,
          chatId,
          `❌ <b>${notice}</b>\n\nSilakan periksa kembali kode Anda atau klik tombol Batalkan:`,
        );
        setUserLinkState(fromId, "awaiting_code");
      }
      return;
    }

    if (await accountHasX(account.id)) {
      await sendBotGuidance(token, chatId, fallbackSlug, {
        hasX: true,
        notice: "✅ Akun X Anda sudah tertaut. Tidak perlu menautkan lagi.",
      });
      return;
    }

    setUserLinkState(fromId, "awaiting_code");
    await sendBotPromptWithCancel(
      token,
      chatId,
      "🔗 <b>Masukkan Kode Taut dari Web / Mini App:</b>\n\nSilakan balas chat ini dengan 6 digit kode yang Anda dapatkan di web / Mini App.\n\n<i>Ketik /batal atau klik tombol di bawah untuk membatalkan.</i>",
    );
    return;
  }

  const payload = startPayload(message.text);
  const deepLinkCode = payload?.match(/^taut(?:an)?_(\d{4,12})$/i)?.[1];
  if (deepLinkCode) {
    clearUserLinkState(fromId);
    if (await accountHasX(account.id)) {
      await sendBotGuidance(token, chatId, fallbackSlug, {
        hasX: true,
        notice: "✅ Akun X sudah tertaut. Tidak perlu menautkan lagi.",
      });
      return;
    }
    try {
      await claimLinkCode(sender.id, deepLinkCode);
      await sendBotGuidance(token, chatId, fallbackSlug, {
        hasX: true,
        notice: "✅ <b>Akun X Berhasil Ditautkan!</b>\n\nNotifikasi dan form menfess kini aktif.",
      });
      return;
    } catch (err) {
      const notice = err instanceof Error ? err.message : "Kode taut dari link tidak valid atau kedaluwarsa.";
      await sendBotGuidance(token, chatId, fallbackSlug, { hasX: false, notice });
      return;
    }
  }

  const [startBase] = payload && payload !== "tautan" && !payload.startsWith("taut")
    ? await db.select().from(bases).where(eq(bases.slug, payload)).limit(1)
    : [];
  const slug = startBase?.slug || fallbackSlug;

  const hasX = await accountHasX(account.id);
  if (hasX) {
    let unfollowSubActive = false;
    let tgChannelActive = false;
    let xHandle: string | null = null;

    try {
      const [xSender] = await db
        .select({ id: senders.id, platformSubject: senders.platformSubject, handle: senders.handle })
        .from(senders)
        .where(and(eq(senders.accountId, account.id), eq(senders.channel, "x")))
        .limit(1);

      if (xSender) {
        xHandle = xSender.handle;
        if (xSender.platformSubject) {
          const subId = await unfollowSubscriptionId(xSender.platformSubject).catch(() => null);
          unfollowSubActive = Boolean(subId);
        }
        const settings = await getCreatorNotificationSettings(xSender.id).catch(() => null);
        tgChannelActive = settings?.channel === "telegram" || settings?.channel === "both";
      }
    } catch (err) {
      console.warn("[telegram] Failed to resolve unfollow status for account:", err);
    }

    const [freshAcc] = await db
      .select({ points: accounts.points })
      .from(accounts)
      .where(eq(accounts.id, account.id))
      .limit(1);

    await sendBotGuidance(token, chatId, slug, {
      hasX: true,
      unfollowSubActive,
      tgChannelActive,
      userPoints: freshAcc?.points ?? account.points ?? 0,
      xHandle,
      tgUsername: message.from?.username,
    });
    return;
  }

  let linkCode: string | undefined;
  try {
    linkCode = await issueLinkCode(account.id);
  } catch (err) {
    console.error("Gagal membuat link code di /start:", err);
  }

  await sendBotGuidance(token, chatId, slug, {
    hasX: false,
    linkCode,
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
