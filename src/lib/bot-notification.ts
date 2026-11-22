import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, creatorNotificationSettings, platformSettings, senders, senderXCredentials, webhookEvents } from "../db/schema.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { sendBotNotice } from "./telegram.js";
import { unfollowSubscriptionId } from "./x-activity.js";
import { liveSenderXAccess } from "./sender-x.js";
import { sendXChatMessage } from "./x-chat.js";
import { getCreatorNotificationSettings } from "./creator-analytics.js";
import { ensureAccount } from "./accounts.js";

import { getActiveBotToken, setActiveBotToken, getActiveChatKeys, BOT_TOKEN_SETTING_KEY } from "./bot-token.js";
export { getActiveBotToken, setActiveBotToken, BOT_TOKEN_SETTING_KEY };

export type UnfollowNotificationTarget = {
  id?: string;
  username?: string | null;
  name?: string | null;
  isMutual?: boolean;
};

export type SendXDmOptions = {
  conversationId?: string | null;
  customFetch?: typeof fetch;
  channel?: "dm" | "chat";
};

export async function deliverBotReply(recipientUserId: string, text: string, options: SendXDmOptions) {
  const botToken = await getActiveBotToken();
  const chatKeys = await getActiveChatKeys();
  if (options.channel === "chat" || botToken.startsWith("xcbot_") || Boolean(chatKeys.keysB64)) {
    return sendXChatMessage(recipientUserId, text, options);
  }
  return sendXDirectMessage(recipientUserId, text, options);
}

/**
 * Sends a Direct Message to a recipient via X API v2 using the bot token.
 * Prefers replying to an active conversation ID if provided, otherwise falls back to 1:1 participant endpoint.
 */
export async function sendXDirectMessage(
  recipientUserId: string,
  text: string,
  options?: SendXDmOptions | typeof fetch,
): Promise<{ ok: boolean; conversationId?: string; error?: string }> {
  const botToken = await getActiveBotToken();
  if (!botToken) {
    console.warn("X_BOT_BEARER_TOKEN is not configured; skipping X DM dispatch.");
    return { ok: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi di server." };
  }

  const customFetch = typeof options === "function" ? options : options?.customFetch;
  const conversationId = typeof options === "object" ? options?.conversationId : undefined;
  const fetcher = customFetch ?? fetch;

  const url = conversationId
    ? `https://api.x.com/2/dm_conversations/${encodeURIComponent(conversationId)}/messages`
    : `https://api.x.com/2/dm_conversations/with/${encodeURIComponent(recipientUserId)}/messages`;

  try {
    const res = await fetcher(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
      const errMsg = errJson.detail || errJson.title || `X DM API responded with status ${res.status}`;
      console.error(`Failed to send X DM to ${recipientUserId} (${url}):`, errMsg);
      return { ok: false, error: errMsg };
    }

    const resJson = (await res.json().catch(() => ({}))) as {
      data?: { dm_conversation_id?: string; dm_event_id?: string };
    };

    return {
      ok: true,
      conversationId: resJson.data?.dm_conversation_id,
    };
  } catch (err) {
    console.error(`Network error sending X DM to ${recipientUserId}:`, err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Checks if a specific user has sent an inbound message (DM or X Chat) to the bot
 * by inspecting recorded inbound webhook events in the database.
 */
export async function hasRecordedInboundBotMessage(xUserId: string): Promise<boolean> {
  if (!xUserId) return false;
  try {
    const since = new Date(Date.now() - 30 * 86400_000);
    const [row] = await db
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.source, "x_activity"),
          gte(webhookEvents.createdAt, since),
          inArray(webhookEvents.eventType, ["chat.received", "dm.received", "direct_message"]),
          sql`${webhookEvents.payload}::text like ${"%" + xUserId + "%"}`,
        ),
      )
      .limit(1);
    return Boolean(row);
  } catch (err) {
    console.warn("[hasRecordedInboundBotMessage] DB lookup error:", err);
    return false;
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
  const botToken = await getActiveBotToken();
  if (!botToken) {
    return { hasSent: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi." };
  }

  // Token xcbot_ adalah token X Chat E2EE dan tidak kompatibel dengan v2 plaintext dm_conversations.
  // Percayakan deteksi interaksi pada event webhook inbound di database.
  if (botToken.startsWith("xcbot_")) {
    return { hasSent: false };
  }

  const fetcher = customFetch ?? fetch;
  const url = `https://api.x.com/2/dm_conversations/with/${encodeURIComponent(userXId)}/dm_events?max_results=10&dm_event.fields=sender_id,text,created_at`;

  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${botToken}`,
      },
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
      const errMsg = errJson.detail || errJson.title || `X API error ${res.status}`;
      console.error(`[checkUserSentDm] X API error ${res.status} for user ${userXId}:`, errMsg);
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
): Promise<{ isFollowing: boolean; status: "following" | "not_following" | "unknown"; error?: string }> {
  if (!userAccessToken || !botUserId) {
    return { isFollowing: false, status: "unknown" };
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
      return { isFollowing: false, status: "unknown", error: errJson.detail || errJson.title || `Status ${res.status}` };
    }

    const data = (await res.json().catch(() => ({}))) as {
      data?: { connection_status?: string[] };
    };
    const connection = data.data?.connection_status;
    if (!Array.isArray(connection)) return { isFollowing: false, status: "unknown" };
    const isFollowing = connection.includes("following");
    return { isFollowing, status: isFollowing ? "following" : "not_following" };
  } catch (err) {
    console.error("Network error checking follow status:", err);
    return { isFollowing: false, status: "unknown", error: err instanceof Error ? err.message : String(err) };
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
  billing?: "empty" | "stopped";
}) {
  const trace: Record<string, unknown> = {
    senderId: input.senderId,
    xUserId: input.xUserId,
    billing: input.billing ?? null,
    targetUserId: input.unfollowUser.id,
  };

  const settings = await getCreatorNotificationSettings(input.senderId);
  trace.settings = settings;

  const billingNote =
    input.billing === "empty"
      ? "\n\n⚠️ Poin Tools Anda habis. Kirim menfess baru untuk mendapatkan 11 Poin gratis, atau tukar kredit ke poin di Studio."
      : input.billing === "stopped"
        ? "\n\n⚠️ Poin Tools tidak cukup untuk event ini, jadi pelacak unfollow dinonaktifkan sementara. Kirim menfess baru (+11 Poin) atau tukar kredit di Studio, lalu aktifkan kembali."
        : "";
  const forced = input.billing === "stopped";
  trace.forced = forced;

  if (!forced && (!settings || settings.channel === "none")) {
    trace.decision = "skip_channel_none";
    console.warn("[unfollow-notify] Notification skipped: channel is none", trace);
    return { sentTelegram: false, sentXDm: false, trace };
  }

  let sentTelegram = false;
  let sentXDm = false;
  const text = formatUnfollowMessage(input.unfollowUser) + billingNote;
  const sendTelegram = forced || settings.channel === "telegram" || settings.channel === "both";
  const sendXDm = forced || settings.channel === "x_dm" || settings.channel === "both";

  if (sendTelegram) {
    try {
      const [sender] = await db.select().from(senders).where(eq(senders.id, input.senderId)).limit(1);
      let accountId = sender?.accountId ?? (settings as { accountId?: string | null }).accountId ?? null;
      if (!accountId && sender) {
        try {
          const ensured = await ensureAccount(sender);
          accountId = ensured.account.id;
        } catch (err) {
          console.warn(`[unfollow-notify] Failed to ensureAccount for sender ${input.senderId}:`, err);
        }
      }
      trace.senderAccountId = accountId;

      if (!accountId) {
        trace.telegram = "skip_no_account_id";
        console.warn(`[unfollow-notify] Telegram skipped: no accountId found for sender ${input.senderId}`);
      } else {
        const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
        trace.hasTelegramChatId = Boolean(account?.profileTelegramChatId);
        trace.hasBotToken = Boolean(env.globalBotToken);

        if (!account?.profileTelegramChatId) {
          trace.telegram = "skip_no_chat_id";
          console.warn(`[unfollow-notify] Telegram skipped: account ${accountId} has no profileTelegramChatId`);
        } else if (!env.globalBotToken) {
          trace.telegram = "skip_no_bot_token";
          console.warn("[unfollow-notify] Telegram skipped: GLOBAL_BOT_TOKEN is not configured");
        } else {
          try {
            await sendBotNotice(env.globalBotToken, account.profileTelegramChatId, text);
            sentTelegram = true;
            trace.telegram = "sent";
            console.info(`[unfollow-notify] Telegram notice sent successfully to chat ${account.profileTelegramChatId}`);
          } catch (err) {
            trace.telegram = "error";
            trace.telegramError = err instanceof Error ? err.message : String(err);
            console.error("[unfollow-notify] Failed to dispatch Telegram unfollow notice:", trace.telegramError);
          }
        }
      }
    } catch (dbErr) {
      trace.telegram = "db_error";
      trace.telegramError = dbErr instanceof Error ? dbErr.message : String(dbErr);
      console.warn(`[unfollow-notify] Telegram DB lookup error:`, trace.telegramError);
    }
  } else {
    trace.telegram = "not_selected";
  }

  if (sendXDm) {
    let canSendX = settings.xDmVerified;
    if (!canSendX && input.xUserId) {
      const hasInbound = await hasRecordedInboundBotMessage(input.xUserId);
      if (hasInbound) {
        canSendX = true;
        await markBotDmVerified(input.senderId).catch(() => {});
      } else if (forced || settings.channel === "x_dm" || settings.channel === "both") {
        // Break circular dependency: user explicitly opted in to X DM, allow delivery attempt
        canSendX = true;
      }
    }

    if (!canSendX) {
      trace.xDm = "skip_not_verified";
      console.warn(`[unfollow-notify] X DM skipped: sender ${input.senderId} xDmVerified is false`);
    } else if (!input.xUserId) {
      trace.xDm = "skip_no_x_user";
      console.warn(`[unfollow-notify] X DM skipped: no xUserId provided`);
    } else {
      try {
        const result = await deliverBotReply(input.xUserId, text, {
          customFetch: input.customFetch,
          channel: "chat",
        });
        sentXDm = result.ok;
        trace.xDm = result.ok ? "sent" : "rejected";
        trace.xDmResult = result;
        if (result.ok) {
          await markBotDmVerified(input.senderId).catch(() => {});
          console.info(`[unfollow-notify] X Chat message delivered successfully to ${input.xUserId}`);
        } else {
          console.warn(`[unfollow-notify] deliverBotReply rejected for ${input.xUserId}:`, result.error);
        }
      } catch (err) {
        trace.xDm = "error";
        trace.xDmError = err instanceof Error ? err.message : String(err);
        console.error("[unfollow-notify] X DM delivery fatal error:", trace.xDmError);
      }
    }
  } else {
    trace.xDm = "not_selected";
  }

  trace.sentTelegram = sentTelegram;
  trace.sentXDm = sentXDm;
  console.info("[unfollow-notify] Final dispatch result:", trace);
  return { sentTelegram, sentXDm, trace };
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
    const botToken = await getActiveBotToken();
    if (!botToken) {
      xResult = { ok: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi di server." };
    } else {
      xResult = await deliverBotReply(
        xUserId,
        "🔔 Tes Notifikasi: Bot X berhasil terhubung dan siap mengirimkan peringatan unfollower ke DM ini.",
        {
          customFetch,
          channel: "chat",
        },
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
      : { operational: false, reason: "Bot X belum terverifikasi. Follow bot, lalu kirim satu pesan." };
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

export type InboundBotDmResult = {
  tier: 1 | 2 | 3;
  subTier?: "3A" | "3B";
  senderXId: string;
  senderId?: string;
  isRegistered: boolean;
  hasUnfollowSub: boolean;
  isFollowing?: boolean;
  replySent: boolean;
  replyText: string;
  error?: string;
};

/**
 * Handles an inbound DM sent to Bot X, categorizing the sender into 3 tiers:
 * Tier 1: User NOT in database (send onboarding guidance).
 * Tier 2: User IN database, but NOT subscribed to paid unfollow webhook (prompt to subscribe).
 * Tier 3: User IN database AND subscribed:
 *   - 3A: Follow is not confirmed (not_following or unknown) — ask to follow, do not mark verified.
 *   - 3B: connection_status includes following — mark xDmVerified, then continue the DM channel flow.
 */
export async function handleInboundBotDm(
  senderXId: string,
  options?: SendXDmOptions | typeof fetch,
): Promise<InboundBotDmResult> {
  const customFetch = typeof options === "function" ? options : options?.customFetch;
  const conversationId = typeof options === "object" ? options?.conversationId : undefined;
  const channel = typeof options === "object" ? options?.channel : undefined;
  const sendOpts: SendXDmOptions = { conversationId, customFetch, channel };

  const botUser = env.xBotUsername || "menfess_bot";
  const baseUrl = env.publicBaseUrl || "https://menfess.id";

  // 1. Check if user is in database (with resilient try/catch)
  let senderRow: { senderId: string; xUsername: string | null } | undefined;
  try {
    const [cred] = await db
      .select({ senderId: senderXCredentials.senderId, xUsername: senderXCredentials.xUsername })
      .from(senderXCredentials)
      .where(eq(senderXCredentials.xUserId, senderXId))
      .limit(1);

    senderRow = cred;
    if (!senderRow) {
      const [s] = await db
        .select({ senderId: senders.id, xUsername: senders.handle })
        .from(senders)
        .where(and(eq(senders.channel, "x"), eq(senders.platformSubject, senderXId)))
        .limit(1);
      if (s) senderRow = s;
    }
  } catch (dbErr) {
    console.warn("[bot-notification] DB lookup failure in handleInboundBotDm (treating as unauthenticated):", dbErr);
  }

  // Tier 1: NOT in DB
  if (!senderRow) {
    const replyText =
      `Halo! 👋 Terima kasih telah menghubungi @${botUser}.\n\n` +
      `Akun Anda belum terdaftar di Menfess Studio. Layanan pelacak unfollow otomatis memerlukan pendaftaran akun terlebih dahulu.\n\n` +
      `Silakan buka dan hubungkan akun X Anda di:\n👉 ${baseUrl}/profil`;

    const sendRes = await deliverBotReply(senderXId, replyText, sendOpts);
    return {
      tier: 1,
      senderXId,
      isRegistered: false,
      hasUnfollowSub: false,
      replySent: sendRes.ok,
      replyText,
      error: sendRes.error,
    };
  }

  // 2. Check if subscribed to paid unfollow webhook
  let subId: string | null = null;
  try {
    subId = await unfollowSubscriptionId(senderXId);
  } catch (subErr) {
    console.warn("[bot-notification] unfollowSubscriptionId lookup error:", subErr);
  }
  const userHandle = senderRow.xUsername ? `@${senderRow.xUsername}` : "Kak";

  // Tier 2: IN DB, but NOT subscribed to paid unfollow webhook
  if (!subId) {
    const replyText =
      `Halo ${userHandle}! 👋 Akun Anda sudah terdaftar di Menfess Studio, namun Anda belum mendaftarkan langganan pelacak unfollow (event webhook berbayar).\n\n` +
      `Untuk mulai memantau siapa yang unfollow akun Anda dan menerima notifikasi DM ini, silakan aktifkan langganan pelacak unfollow di Studio:\n` +
      `👉 ${baseUrl}/profil`;

    const sendRes = await deliverBotReply(senderXId, replyText, sendOpts);
    return {
      tier: 2,
      senderXId,
      senderId: senderRow.senderId,
      isRegistered: true,
      hasUnfollowSub: false,
      replySent: sendRes.ok,
      replyText,
      error: sendRes.error,
    };
  }

  // 3. Tier 3: IN DB AND subscribed to paid unfollow webhook -> Check follow status
  let followStatus: "following" | "not_following" | "unknown" = "unknown";
  try {
    const userAccess = await liveSenderXAccess(senderRow.senderId);
    if (env.xBotUserId) {
      const followCheck = await checkUserFollowsBot(userAccess, env.xBotUserId, customFetch);
      followStatus = followCheck.status;
    }
  } catch (err) {
    console.warn("Follow check error in handleInboundBotDm:", err);
  }

  const [notifySettings] = await db
    .select({ channel: creatorNotificationSettings.channel })
    .from(creatorNotificationSettings)
    .where(eq(creatorNotificationSettings.senderId, senderRow.senderId))
    .limit(1);
  const dmChannelOn = notifySettings?.channel === "x_dm" || notifySettings?.channel === "both";

  // Tri-State Follow Check & Smart Inbound Fallback:
  // If followStatus === "not_following" (explicitly not following), revoke verified and prompt to follow (Tier 3A).
  // If followStatus === "following" OR "unknown", this active inbound message acts as soft-pass (Tier 3B).
  if (followStatus === "not_following") {
    try {
      await revokeBotDmVerified(senderRow.senderId);
    } catch (markErr) {
      console.warn("[bot-notification] revoke inbound dm verified failed:", markErr);
    }
    const profileUrl = `https://x.com/${encodeURIComponent(botUser)}`;
    const replyText =
      `Halo ${userHandle}! Langganan pelacak unfollow Anda sudah aktif, tetapi akun Anda belum mem-follow @${botUser}. Saluran DM belum diaktifkan.\n\n` +
      `Buka profil bot lalu tekan Follow di halaman itu. Setelah follow, kirim pesan ini lagi:\n` +
      `👉 ${profileUrl}\n\n` +
      `Jika sudah follow dan status tetap belum terkonfirmasi, login ulang di Studio supaya izin baru aktif:\n` +
      `👉 ${baseUrl}/profil`;

    const sendRes = await deliverBotReply(senderXId, replyText, sendOpts);
    return {
      tier: 3,
      subTier: "3A",
      senderXId,
      senderId: senderRow.senderId,
      isRegistered: true,
      hasUnfollowSub: true,
      isFollowing: false,
      replySent: sendRes.ok,
      replyText,
      error: sendRes.error,
    };
  }

  try {
    await markBotDmVerified(senderRow.senderId);
  } catch (markErr) {
    console.warn("[bot-notification] mark inbound dm verified failed:", markErr);
  }

  if (!dmChannelOn) {
    const replyText =
      `Halo ${userHandle}! Langganan pelacak unfollow Anda sudah aktif.\n\n` +
      `Opsi notifikasi Bot X (DM) belum dinyalakan. Buka Studio lalu pilih Bot X (DM) sebagai saluran notifikasi:\n` +
      `👉 ${baseUrl}/profil`;
    const sendRes = await deliverBotReply(senderXId, replyText, sendOpts);
    return {
      tier: 3,
      subTier: "3B",
      senderXId,
      senderId: senderRow.senderId,
      isRegistered: true,
      hasUnfollowSub: true,
      isFollowing: true,
      replySent: sendRes.ok,
      replyText,
      error: sendRes.error,
    };
  }

  const replyText =
    `Halo ${userHandle}! 🎉 Sempurna! Langganan pelacak unfollow Anda aktif dan Anda telah mem-follow @${botUser}.\n\n` +
    `Saluran Bot X (DM) sudah dipilih. Notifikasi unfollow akan masuk ke DM ini.\n` +
    `👉 ${baseUrl}/profil`;

  const sendRes = await deliverBotReply(senderXId, replyText, sendOpts);
  return {
    tier: 3,
    subTier: "3B",
    senderXId,
    senderId: senderRow.senderId,
    isRegistered: true,
    hasUnfollowSub: true,
    isFollowing: true,
    replySent: sendRes.ok,
    replyText,
    error: sendRes.error,
  };
}

export async function revokeBotDmVerified(senderId: string) {
  await writeBotDmVerified(senderId, false);
}

export async function markBotDmVerified(senderId: string) {
  await writeBotDmVerified(senderId, true);
}

async function writeBotDmVerified(senderId: string, verified: boolean) {
  const now = new Date();
  const [sender] = await db
    .select({ id: senders.id, accountId: senders.accountId })
    .from(senders)
    .where(eq(senders.id, senderId))
    .limit(1);

  let targetIds = [senderId];
  if (sender?.accountId) {
    const siblingRows = await db
      .select({ id: senders.id })
      .from(senders)
      .where(eq(senders.accountId, sender.accountId));
    targetIds = siblingRows.map((r) => r.id);
  }

  for (const sId of targetIds) {
    const [existing] = await db
      .select()
      .from(creatorNotificationSettings)
      .where(eq(creatorNotificationSettings.senderId, sId))
      .limit(1);

    if (existing) {
      await db
        .update(creatorNotificationSettings)
        .set({
          xDmVerified: verified,
          xDmOptinAt: verified ? now : null,
          updatedAt: now,
        })
        .where(eq(creatorNotificationSettings.senderId, sId));
    } else if (verified) {
      await db.insert(creatorNotificationSettings).values({
        senderId: sId,
        channel: "none",
        xDmVerified: true,
        xDmOptinAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
}
