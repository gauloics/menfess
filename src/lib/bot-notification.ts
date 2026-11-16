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
 * Checks if a specific user has sent a Direct Message to the bot.
 * Queries GET /2/dm_conversations/with/:participant_id/dm_events using the bot token.
 */
export async function checkUserSentDm(
  userXId: string,
  customFetch?: typeof fetch,
): Promise<{ hasSent: boolean; error?: string }> {
  if (!env.xBotToken) {
    return { hasSent: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi." };
  }

  const fetcher = customFetch ?? fetch;
  const url = `https://api.x.com/2/dm_conversations/with/${encodeURIComponent(userXId)}/dm_events?max_results=10`;

  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${env.xBotToken}`,
      },
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
      const errMsg = errJson.detail || errJson.title || `X API error ${res.status}`;
      return { hasSent: false, error: errMsg };
    }

    const data = (await res.json().catch(() => ({}))) as {
      data?: Array<{ sender_id?: string; event_type?: string }>;
    };

    const hasSent = Boolean(data.data?.some((evt) => evt.sender_id === userXId));
    return { hasSent };
  } catch (err) {
    console.error("Network error checking user DM:", err);
    return { hasSent: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Checks if the authenticated user follows the bot using connection_status field.
 */
export async function checkUserFollowsBot(
  userAccessToken: string,
  botUserId: string,
  customFetch?: typeof fetch,
): Promise<{ isFollowing: boolean; error?: string }> {
  if (!userAccessToken || !botUserId) {
    return { isFollowing: false };
  }

  const fetcher = customFetch ?? fetch;
  const url = `https://api.x.com/2/users/${encodeURIComponent(botUserId)}?user.fields=connection_status`;

  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
      },
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
      return { isFollowing: false, error: errJson.detail || errJson.title || `Status ${res.status}` };
    }

    const data = (await res.json().catch(() => ({}))) as {
      data?: { connection_status?: string[] };
    };

    const isFollowing = Boolean(data.data?.connection_status?.includes("following"));
    return { isFollowing };
  } catch (err) {
    console.error("Network error checking follow status:", err);
    return { isFollowing: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Formats a clean, readable unfollow alert message with privacy & X rules disclaimer.
 */
export function formatUnfollowMessage(unfollow: UnfollowNotificationTarget): string {
  const handle = unfollow.username ? `@${unfollow.username.replace(/^@/, "")}` : "";
  const displayName = unfollow.name && handle ? `${unfollow.name} (${handle})` : unfollow.name || handle || "Seseorang";
  const mutualBadge = unfollow.isMutual ? " [Mutual]" : "";
  const link = unfollow.username ? `\nhttps://x.com/${unfollow.username.replace(/^@/, "")}` : "";

  return (
    `🔔 Notifikasi Unfollower X\n\n` +
    `Akun ${displayName}${mutualBadge} telah berhenti mengikuti akun Anda di X.${link}\n\n` +
    `⚠️ Catatan Privasi & Aturan X:\n` +
    `Informasi ini hanya untuk catatan pribadi Anda. Dilarang keras menggunakan informasi ini untuk menyerang, melecehkan, atau merundung pengguna tersebut karena menyalahi Peraturan X.`
  );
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

/**
 * Validates whether a notification channel has its prerequisites fulfilled.
 */
export function isChannelOperational(
  channel: "none" | "telegram" | "x_dm" | "both",
  telegramLinked: boolean,
  xDmVerified: boolean,
): { operational: boolean; reason?: string } {
  if (channel === "none") {
    return { operational: true };
  }
  if (channel === "telegram") {
    return telegramLinked
      ? { operational: true }
      : { operational: false, reason: "Akun Telegram belum tersambung. Sambungkan akun Telegram terlebih dahulu." };
  }
  if (channel === "x_dm") {
    return xDmVerified
      ? { operational: true }
      : { operational: false, reason: "Bot X belum terverifikasi. Kirim 1 pesan pembuka ke Bot X terlebih dahulu." };
  }
  if (channel === "both") {
    if (!telegramLinked && !xDmVerified) {
      return {
        operational: false,
        reason: "Akun Telegram dan izin Bot X belum siap. Selesaikan kedua syarat terlebih dahulu.",
      };
    }
    if (!telegramLinked) {
      return { operational: false, reason: "Akun Telegram belum tersambung. Sambungkan akun Telegram terlebih dahulu." };
    }
    if (!xDmVerified) {
      return { operational: false, reason: "Bot X belum terverifikasi. Kirim 1 pesan pembuka ke Bot X terlebih dahulu." };
    }
    return { operational: true };
  }
  return { operational: false, reason: "Saluran tidak valid." };
}
