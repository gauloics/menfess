import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, creatorNotificationSettings, senders } from "../db/schema.js";
import { env } from "../env.js";
import { sendBotNotice } from "./telegram.js";

export type UnfollowNotificationTarget = {
  id?: string;
  username?: string | null;
  name?: string | null;
  isMutual?: boolean;
};

/**
 * Sends a Direct Message to a recipient via X API v2 using the bot token.
 */
export async function sendXDirectMessage(
  recipientUserId: string,
  text: string,
  customFetch?: typeof fetch,
): Promise<{ ok: boolean; error?: string }> {
  if (!env.xBotToken) {
    console.warn("X_BOT_BEARER_TOKEN is not configured; skipping X DM dispatch.");
    return { ok: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi di server." };
  }

  const fetcher = customFetch ?? fetch;
  const url = `https://api.x.com/2/dm_conversations/with/${encodeURIComponent(recipientUserId)}/messages`;

  try {
    const res = await fetcher(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.xBotToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
      const errMsg = errJson.detail || errJson.title || `X DM API responded with status ${res.status}`;
      console.error("Failed to send X DM:", errMsg);
      return { ok: false, error: errMsg };
    }

    return { ok: true };
  } catch (err) {
    console.error("Network error sending X DM:", err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Formats a clean, readable unfollow alert message.
 */
export function formatUnfollowMessage(unfollow: UnfollowNotificationTarget): string {
  const handle = unfollow.username ? `@${unfollow.username.replace(/^@/, "")}` : "";
  const displayName = unfollow.name && handle ? `${unfollow.name} (${handle})` : unfollow.name || handle || "Seseorang";
  const mutualBadge = unfollow.isMutual ? " [Mutual]" : "";
  const link = unfollow.username ? `\nhttps://x.com/${unfollow.username.replace(/^@/, "")}` : "";

  return `🔔 Notifikasi Unfollower X\n\nAkun ${displayName}${mutualBadge} telah berhenti mengikuti akun Anda di X.${link}`;
}

/**
 * Dispatches notification according to creator's multi-channel preference.
 */
export async function dispatchUnfollowNotification(input: {
  senderId: string;
  xUserId: string;
  unfollowUser: UnfollowNotificationTarget;
  customFetch?: typeof fetch;
}) {
  const [settings] = await db
    .select()
    .from(creatorNotificationSettings)
    .where(eq(creatorNotificationSettings.senderId, input.senderId))
    .limit(1);

  // If not configured or set to 'none', do not send push notices
  if (!settings || settings.channel === "none") {
    return { sentTelegram: false, sentXDm: false };
  }

  let sentTelegram = false;
  let sentXDm = false;
  const text = formatUnfollowMessage(input.unfollowUser);

  // 1. Telegram Dispatch
  if (settings.channel === "telegram" || settings.channel === "both") {
    const [sender] = await db.select().from(senders).where(eq(senders.id, input.senderId)).limit(1);
    if (sender?.accountId) {
      const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
      if (account?.profileTelegramChatId && env.globalBotToken) {
        try {
          await sendBotNotice(env.globalBotToken, account.profileTelegramChatId, text);
          sentTelegram = true;
        } catch (err) {
          console.error("Failed to dispatch Telegram unfollow notice:", err);
        }
      }
    }
  }

  // 2. X DM Dispatch
  if (settings.channel === "x_dm" || settings.channel === "both") {
    // Only send if user has completed the opt-in verification
    if (settings.xDmVerified && input.xUserId) {
      const result = await sendXDirectMessage(input.xUserId, text, input.customFetch);
      sentXDm = result.ok;
    } else {
      console.info(`Skipping X DM for sender ${input.senderId}: xDmVerified=${settings.xDmVerified}`);
    }
  }

  return { sentTelegram, sentXDm };
}

/**
 * Sends a test notification to verify channel configuration.
 */
export async function sendTestNotification(
  senderId: string,
  xUserId: string,
  targetChannel: "telegram" | "x_dm" | "both",
  customFetch?: typeof fetch,
) {
  let telegramResult: { ok: boolean; error?: string } = { ok: false, error: "Telegram tidak dipilih" };
  let xResult: { ok: boolean; error?: string } = { ok: false, error: "X DM tidak dipilih" };

  if (targetChannel === "telegram" || targetChannel === "both") {
    const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
    if (!sender?.accountId) {
      telegramResult = { ok: false, error: "Akun pengirim tidak ditemukan" };
    } else {
      const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
      if (!account?.profileTelegramChatId) {
        telegramResult = { ok: false, error: "Akun Telegram belum disambungkan ke profil ini." };
      } else if (!env.globalBotToken) {
        telegramResult = { ok: false, error: "GLOBAL_BOT_TOKEN belum disetel di server." };
      } else {
        try {
          await sendBotNotice(
            env.globalBotToken,
            account.profileTelegramChatId,
            "🔔 Tes Notifikasi: Bot Telegram berhasil terhubung dan siap mengirimkan peringatan unfollower ke chat ini.",
          );
          telegramResult = { ok: true };
        } catch (err) {
          telegramResult = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
    }
  }

  if (targetChannel === "x_dm" || targetChannel === "both") {
    if (!env.xBotToken) {
      xResult = { ok: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi di file .env server." };
    } else {
      xResult = await sendXDirectMessage(
        xUserId,
        "🔔 Tes Notifikasi: Bot X berhasil terhubung dan siap mengirimkan peringatan unfollower ke DM ini.",
        customFetch,
      );
    }
  }

  return { telegram: telegramResult, xDm: xResult };
}
