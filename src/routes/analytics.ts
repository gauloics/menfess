import { isAllowlistedAdmin } from "../lib/admin-x.js";
import { auditSaveabilityDraft, getSaveabilityOverview } from "../lib/saveability-coach.js";
import { forceRefreshCreatorPersona, generateDailyContentIdeas, getAiContentOverview, getLiveTrendSnapshot } from "../lib/grok-content.js";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import { accounts, senders } from "../db/schema.js";
import { env } from "../env.js";
import { ensureAccount } from "../lib/accounts.js";
import {
  checkUserFollowsBot,
  hasRecordedInboundBotMessage,
  isChannelOperational,
  revokeBotDmVerified,
  sendTestNotification,
} from "../lib/bot-notification.js";
import { chargeUnfollowSignup, convertCreditsToPoints, refundUnfollowSignup } from "../lib/currency.js";
import { globalBotLink } from "../lib/global-bot.js";
import { requireSender } from "../lib/auth.js";
import {
  getCreatorFollowerEvents,
  getCreatorNotificationSettings,
  resolveCreatorXSender,
  updateCreatorNotificationSettings,
  verifyBotOptin,
} from "../lib/creator-analytics.js";
import { ApiError } from "../lib/errors.js";
import { liveSenderXAccess } from "../lib/sender-x.js";
import { checkAccountVisibility, hasObserverSession, rememberVisibilityCheck, visibilityCooldownSec } from "../lib/x-visibility.js";
import { getUnfollowCosts } from "../lib/unfollow-pricing.js";
import { subscribeUnfollow, unfollowSubscriptionId } from "../lib/x-activity.js";

/** Tools akun X (unfollow, visibilitas, Grok, coach). Bukan base/menfess. */
export const analytics = new Hono();

// [TEMPORARY_ADMIN_GATE] Hapus helper ini dan pemanggilannya jika semua tool siap dipublikasikan ke semua user
async function requireTemporaryAdminSender(senderId: string) {
  const resolved = await resolveCreatorXSender(senderId);
  if (!isAllowlistedAdmin(resolved.credentials.xUserId)) {
    throw new ApiError("AUTH_NOT_ADMIN", { message: "Fitur ini sementara hanya dapat diakses oleh Admin." });
  }
  return resolved;
}


analytics.get("/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const followerEvents = await getCreatorFollowerEvents(actor.senderId, 10);
  const resolved = await resolveCreatorXSender(actor.senderId);
  const subscriptionId = await unfollowSubscriptionId(resolved.credentials.xUserId);

  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  let userCredits = 0;
  let userPoints = 0;
  if (sender) {
    const { account } = await ensureAccount(sender);
    userCredits = account.credits;
    userPoints = account.points ?? 0;
  }

  const pricing = await getUnfollowCosts();

  return c.json({
    ok: true,
    unfollowSubscribed: Boolean(subscriptionId),
    pricing,
    userCredits,
    userPoints,
    unfollows: followerEvents.events.filter((e) => e.eventType === "unfollow"),
    unfollowStats: {
      recentUnfollows: followerEvents.totalUnfollows,
      recentFollows: followerEvents.totalFollows,
    },
  });
});

analytics.get("/unfollows", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const limitQuery = Number(c.req.query("limit") || 50);
  const limit = Math.min(100, Math.max(1, isNaN(limitQuery) ? 50 : limitQuery));
  const data = await getCreatorFollowerEvents(actor.senderId, limit);

  return c.json({
    ok: true,
    events: data.events,
    totalUnfollows: data.totalUnfollows,
    totalFollows: data.totalFollows,
  });
});

analytics.post("/unfollow-subscription", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");
  const { account } = await ensureAccount(sender);

  const resolved = await resolveCreatorXSender(actor.senderId);
  const existingSubId = await unfollowSubscriptionId(resolved.credentials.xUserId);
  if (existingSubId) {
    return c.json({
      ok: true,
      subscription_id: existingSubId,
      already: true,
      cost: 0,
      credits: account.credits,
      points: account.points,
    });
  }

  const { signupCost } = await getUnfollowCosts();
  const cost = signupCost;

  let debited = false;
  if (cost > 0) {
    await chargeUnfollowSignup(account.id, cost);
    debited = true;
  }

  const userToken = await liveSenderXAccess(resolved.senderId);
  const result = await subscribeUnfollow({ xUserId: resolved.credentials.xUserId, userToken });

  if (!result.ok) {
    if (debited && cost > 0) {
      await refundUnfollowSignup(account.id, cost);
    }
    throw new ApiError("UNAVAILABLE", { message: result.message });
  }

  const [currentAcc] = await db
    .select({ credits: accounts.credits, points: accounts.points })
    .from(accounts)
    .where(eq(accounts.id, account.id))
    .limit(1);

  return c.json({
    ok: true,
    subscription_id: result.subscriptionId,
    already: result.already,
    cost,
    credits: currentAcc?.credits ?? account.credits,
    points: currentAcc?.points ?? account.points ?? 0,
  });
});

analytics.post("/convert-credits", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");
  const { account } = await ensureAccount(sender);

  const body = (await c.req.json().catch(() => ({}))) as { credits?: number };
  const creditsToConvert = Number(body.credits);

  const result = await convertCreditsToPoints(account.id, creditsToConvert);
  return c.json(result);
});

async function checkTelegramLinked(senderId: string): Promise<boolean> {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender?.accountId) return false;
  const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
  return Boolean(account?.profileTelegramChatId);
}

/**
 * Get notification preferences & status for creator
 */
analytics.get("/notifications", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const settings = await getCreatorNotificationSettings(actor.senderId);
  const telegramLinked = await checkTelegramLinked(actor.senderId);

  return c.json({
    ok: true,
    settings,
    telegramLinked,
    telegramBotUrl: globalBotLink(),
    readiness: {
      telegram: telegramLinked,
      xDm: settings.xDmVerified,
      both: telegramLinked && settings.xDmVerified,
    },
    botConfig: {
      hasBotToken: Boolean(env.xBotToken),
      botUsername: env.xBotUsername,
      botUserId: env.xBotUserId,
    },
  });
});

/**
 * Update notification channel preference
 */
analytics.post("/notifications", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const schema = z.object({
    channel: z.enum(["none", "telegram", "x_dm", "both"]),
  });

  const body = schema.parse(await c.req.json().catch(() => ({})));
  const telegramLinked = await checkTelegramLinked(actor.senderId);
  const settings = await getCreatorNotificationSettings(actor.senderId);

  // Validation guards: reject locked / unfulfilled channels
  const check = isChannelOperational(body.channel, telegramLinked, settings.xDmVerified);
  if (!check.operational) {
    throw new ApiError("BODY_REQUIRED", {
      field: "channel",
      message: check.reason,
    });
  }

  const updated = await updateCreatorNotificationSettings(actor.senderId, body.channel);

  return c.json({
    ok: true,
    settings: updated,
    telegramLinked,
    readiness: {
      telegram: telegramLinked,
      xDm: updated.xDmVerified,
      both: telegramLinked && updated.xDmVerified,
    },
  });
});

/**
 * Automatically check and verify user Bot X opt-in status (DM & follow) & Telegram link
 */
analytics.get("/notifications/verify-status", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const telegramLinked = await checkTelegramLinked(actor.senderId);
  const settings = await getCreatorNotificationSettings(actor.senderId);

  const notReady = async (extra: Record<string, unknown> = {}) => {
    if (settings.xDmVerified) {
      await revokeBotDmVerified(actor.senderId);
    }
    const fresh = await getCreatorNotificationSettings(actor.senderId);
    return c.json({
      ok: true,
      verified: false,
      telegramLinked,
      settings: fresh,
      readiness: {
        telegram: telegramLinked,
        xDm: false,
        both: false,
      },
      ...extra,
    });
  };

  let followStatus: "following" | "not_following" | "unknown" = "unknown";
  let followChecked = false;
  let followError: string | undefined;
  try {
    const resolved = await resolveCreatorXSender(actor.senderId);
    if (env.xBotUserId) {
      try {
        const userAccess = await liveSenderXAccess(resolved.senderId);
        const followCheck = await checkUserFollowsBot(userAccess, env.xBotUserId);
        followStatus = followCheck.status;
        if (followCheck.error) {
          followError = followCheck.error;
          console.warn("[verify-status] Follow check error:", followCheck.error);
        }
      } catch (e) {
        followError = e instanceof Error ? e.message : String(e);
        console.error("[verify-status] liveSenderXAccess/checkUserFollowsBot error:", e);
        followStatus = "unknown";
      }
    }
    followChecked = true;

    const priorInbound = await hasRecordedInboundBotMessage(resolved.credentials.xUserId);
    const isFollowApproved = followStatus === "following" || (followStatus === "unknown" && priorInbound);

    if (!isFollowApproved) {
      return notReady({
        followStatus,
        isFollowing: false,
        hasSentDm: priorInbound,
        followError,
        tokenError: !followChecked,
      });
    }

    if (settings.xDmVerified) {
      return c.json({
        ok: true,
        verified: true,
        followStatus,
        isFollowing: true,
        telegramLinked,
        optinAt: settings.xDmOptinAt,
        settings,
        readiness: {
          telegram: telegramLinked,
          xDm: true,
          both: telegramLinked,
        },
      });
    }

    if (!priorInbound) {
      return c.json({
        ok: true,
        verified: false,
        followStatus,
        isFollowing: true,
        telegramLinked,
        hasSentDm: false,
        dmCheckError: null,
        settings,
        readiness: {
          telegram: telegramLinked,
          xDm: false,
          both: false,
        },
      });
    }

    const verifiedSettings = await verifyBotOptin(actor.senderId);
    return c.json({
      ok: true,
      verified: true,
      autoVerified: true,
      followStatus,
      telegramLinked,
      isFollowing: true,
      hasSentDm: true,
      settings: verifiedSettings,
      readiness: {
        telegram: telegramLinked,
        xDm: true,
        both: telegramLinked,
      },
    });
  } catch (err) {
    console.error("[verify-status] Error:", err);
    if (followChecked && followStatus !== "following") {
      return notReady({
        followStatus,
        isFollowing: false,
        tokenError: !followChecked,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return c.json({
      ok: true,
      verified: false,
      followStatus,
      isFollowing: followStatus === "following",
      telegramLinked,
      tokenError: !followChecked,
      error: err instanceof Error ? err.message : String(err),
      settings,
      readiness: {
        telegram: telegramLinked,
        xDm: false,
        both: false,
      },
    });
  }
});

/**
 * Confirm that user has initiated DM and followed the bot
 */
analytics.post("/notifications/verify-bot", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const resolved = await resolveCreatorXSender(actor.senderId);
  let followStatus: "following" | "not_following" | "unknown" = "unknown";
  if (env.xBotUserId) {
    const userAccess = await liveSenderXAccess(resolved.senderId);
    followStatus = (await checkUserFollowsBot(userAccess, env.xBotUserId)).status;
  }
  const priorInbound = await hasRecordedInboundBotMessage(resolved.credentials.xUserId);
  const isFollowApproved = followStatus === "following" || (followStatus === "unknown" && priorInbound);
  if (!isFollowApproved) {
    await revokeBotDmVerified(actor.senderId);
    const settings = await getCreatorNotificationSettings(actor.senderId);
    return c.json({
      ok: false,
      verified: false,
      followStatus,
      settings,
      message:
        followStatus === "not_following"
          ? "Follow bot belum terkonfirmasi."
          : "Status follow belum dapat dipastikan oleh X API (tier Free/Basic). Silakan kirim pesan DM halo ke bot terlebih dahulu.",
    }, 409);
  }

  const verified = await verifyBotOptin(actor.senderId);

  return c.json({
    ok: true,
    verified: true,
    followStatus,
    settings: verified,
  });
});

/**
 * Trigger a test notification to verify channel delivery
 */
analytics.post("/notifications/test-send", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const resolved = await resolveCreatorXSender(actor.senderId);
  const settings = await getCreatorNotificationSettings(actor.senderId);

  const schema = z.object({
    channel: z.enum(["telegram", "x_dm", "both"]).optional(),
  });

  const body = schema.parse(await c.req.json().catch(() => ({})));
  const targetChannel = body.channel || settings.channel;

  if (targetChannel === "none") {
    return c.json({
      ok: false,
      message: "Pilih salah satu saluran notifikasi aktif terlebih dahulu.",
    });
  }

  const results = await sendTestNotification(
    actor.senderId,
    resolved.credentials.xUserId,
    targetChannel as "telegram" | "x_dm" | "both",
  );

  return c.json({
    ok: true,
    results,
  });
});

/**
 * AI Daily Content Idea Generator Routes (Grok Beta)
 */
analytics.get("/ai-content/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const resolved = await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const overview = await getAiContentOverview(resolved.senderId);
  return c.json(overview);
});

analytics.get("/ai-content/trends", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const forceRefresh = c.req.query("refresh") === "1";
  const rawMode = c.req.query("mode");
  const mode = rawMode === "x_trends" || rawMode === "x_search" ? rawMode : "auto";
  const snapshot = await getLiveTrendSnapshot(forceRefresh, mode);
  return c.json({ ok: true, mode, snapshot });
});

analytics.post("/ai-content/generate", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const resolved = await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const schema = z.object({
    idempotencyKey: z.string().optional(),
    focus: z.string().trim().max(140).optional(),
    selectedTrendId: z.string().trim().max(64).optional(),
    trendMode: z.enum(["auto", "x_trends", "x_search"]).optional(),
  });
  const body = schema.parse(await c.req.json().catch(() => ({})));
  const idempotencyKey = body.idempotencyKey || crypto.randomUUID();

  const result = await generateDailyContentIdeas(
    resolved.senderId,
    idempotencyKey,
    body.focus,
    body.selectedTrendId,
    body.trendMode,
  );
  return c.json(result);
});

analytics.post("/ai-content/refresh-persona", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const resolved = await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const result = await forceRefreshCreatorPersona(resolved.senderId);
  return c.json(result);
});

/**
 * Standalone Bookmark / Saveability Coach Routes (Ide 4 OCR)
 */
analytics.get("/saveability/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const resolved = await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const overview = await getSaveabilityOverview(resolved.senderId);
  return c.json(overview);
});

analytics.post("/saveability/audit", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const resolved = await requireTemporaryAdminSender(actor.senderId); // [TEMPORARY_ADMIN_GATE]

  const schema = z.object({
    text: z.string().min(1).max(4000),
    goal: z.enum(["auto", "reach", "conversation", "saveable"]).optional().default("auto"),
  });
  const body = schema.parse(await c.req.json().catch(() => ({})));

  const result = await auditSaveabilityDraft(resolved.senderId, body.text, body.goal);
  return c.json({ ok: true, ...result });
});

analytics.post("/visibility", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const resolved = await resolveCreatorXSender(actor.senderId);
  let handle = (resolved.credentials.xUsername ?? "").replace(/^@/, "").trim();
  if (!handle) {
    const [sender] = await db
      .select({ handle: senders.handle })
      .from(senders)
      .where(eq(senders.id, resolved.senderId))
      .limit(1);
    handle = (sender?.handle ?? "").replace(/^@/, "").trim();
  }
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
    throw new ApiError("UNAVAILABLE", { message: "Username X akun ini belum tersimpan. Masuk ulang dengan X." });
  }

  const bodySchema = z.object({ targetHandle: z.string().optional() });
  const body = bodySchema.parse(await c.req.json().catch(() => ({})));
  const rawTarget = (body.targetHandle ?? "").replace(/^@/, "").trim();
  const targetHandle = rawTarget || handle;
  if (!/^[A-Za-z0-9_]{1,15}$/.test(targetHandle)) {
    throw new ApiError("BODY_REQUIRED", { field: "targetHandle", message: "Username X tidak valid (1-15 karakter huruf, angka, atau underscore)." });
  }

  const wait = visibilityCooldownSec(actor.senderId);
  if (wait > 0) {
    throw new ApiError("RATE_LIMITED", {
      retryAfterSec: wait,
      message: `Tunggu ${wait} detik sebelum mengecek lagi.`,
    });
  }
  rememberVisibilityCheck(actor.senderId);

  const isSelf = targetHandle.toLowerCase() === handle.toLowerCase();
  const userToken = isSelf ? await liveSenderXAccess(resolved.senderId).catch(() => undefined) : undefined;
  const report = await checkAccountVisibility(
    isSelf
      ? { handle: targetHandle, xUserId: resolved.credentials.xUserId, userToken }
      : { handle: targetHandle },
  );
  return c.json({ ok: true, ...report, isSelf, observerConfigured: hasObserverSession() });
});
