import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import { accounts, senders, webhookEvents } from "../db/schema.js";
import { env } from "../env.js";
import { ensureAccount } from "../lib/accounts.js";
import { checkUserFollowsBot, checkUserSentDm, isChannelOperational, sendTestNotification } from "../lib/bot-notification.js";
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
import { getUnfollowCosts } from "../lib/unfollow-pricing.js";
import { subscribeUnfollow, unfollowSubscriptionId } from "../lib/x-activity.js";

async function hasRecordedInboundBotMessage(xUserId: string) {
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
}

export const analytics = new Hono();

analytics.get("/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const followerEvents = await getCreatorFollowerEvents(actor.senderId, 10);
  const resolved = await resolveCreatorXSender(actor.senderId);
  const subscriptionId = await unfollowSubscriptionId(resolved.credentials.xUserId);

  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  let userCredits = 0;
  if (sender) {
    const { account } = await ensureAccount(sender);
    userCredits = account.credits;
  }

  const pricing = await getUnfollowCosts();

  return c.json({
    ok: true,
    unfollowSubscribed: Boolean(subscriptionId),
    pricing,
    userCredits,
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
    });
  }

  const { signupCost } = await getUnfollowCosts();
  const cost = signupCost;

  let debited = false;
  if (cost > 0) {
    const [updated] = await db
      .update(accounts)
      .set({ credits: sql`${accounts.credits} - ${cost}` })
      .where(and(eq(accounts.id, account.id), gte(accounts.credits, cost)))
      .returning({ id: accounts.id, credits: accounts.credits });

    if (!updated) {
      throw new ApiError("INSUFFICIENT_CREDITS", {
        message: `Kredit tidak cukup. Membutuhkan ${cost} kredit untuk mendaftarkan jejak unfollow. Saldo Anda: ${account.credits} kredit.`,
      });
    }
    debited = true;
  }

  const userToken = await liveSenderXAccess(resolved.senderId);
  const result = await subscribeUnfollow({ xUserId: resolved.credentials.xUserId, userToken });

  if (!result.ok) {
    if (debited && cost > 0) {
      await db
        .update(accounts)
        .set({ credits: sql`${accounts.credits} + ${cost}` })
        .where(eq(accounts.id, account.id));
    }
    throw new ApiError("UNAVAILABLE", { message: result.message });
  }

  const [currentAcc] = await db.select({ credits: accounts.credits }).from(accounts).where(eq(accounts.id, account.id)).limit(1);

  return c.json({
    ok: true,
    subscription_id: result.subscriptionId,
    already: result.already,
    cost,
    credits: currentAcc?.credits ?? account.credits,
  });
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

  if (settings.xDmVerified) {
    // #region agent log
    fetch("http://127.0.0.1:7512/ingest/5bff4346-856b-4744-96cc-42698c6b0aef",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"dc73e7"},body:JSON.stringify({sessionId:"dc73e7",runId:"pre-fix",hypothesisId:"H4",location:"analytics.ts:verify-status",message:"already verified in db",data:{verified:true,channel:settings.channel,telegramLinked},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return c.json({
      ok: true,
      verified: true,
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

  // Not verified yet: query X API to check if user has initiated a DM or follows bot
  try {
    const resolved = await resolveCreatorXSender(actor.senderId);
    let isFollowing = false;

    // 1. Follow check (best-effort)
    if (env.xBotUserId) {
      try {
        const userAccess = await liveSenderXAccess(resolved.senderId);
        const followCheck = await checkUserFollowsBot(userAccess, env.xBotUserId);
        isFollowing = followCheck.isFollowing;
      } catch {
        // Non-blocking if follow check fails
      }
    }

    const priorInbound = await hasRecordedInboundBotMessage(resolved.credentials.xUserId);
    if (priorInbound) {
      const verifiedSettings = await verifyBotOptin(actor.senderId);
      // #region agent log
      fetch("http://127.0.0.1:7512/ingest/5bff4346-856b-4744-96cc-42698c6b0aef",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"dc73e7"},body:JSON.stringify({sessionId:"dc73e7",runId:"post-fix",hypothesisId:"H4",location:"analytics.ts:verify-status",message:"verified from stored inbound message",data:{verified:true,channel:verifiedSettings.channel},timestamp:Date.now()})}).catch(()=>{});
      // #endregion
      return c.json({
        ok: true,
        verified: true,
        autoVerified: true,
        telegramLinked,
        isFollowing,
        hasSentDm: true,
        settings: verifiedSettings,
        readiness: {
          telegram: telegramLinked,
          xDm: true,
          both: telegramLinked,
        },
      });
    }

    // 2. DM check (crucial for anti-spam consent)
    const dmCheck = await checkUserSentDm(resolved.credentials.xUserId);
    // #region agent log
    fetch("http://127.0.0.1:7512/ingest/5bff4346-856b-4744-96cc-42698c6b0aef",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"dc73e7"},body:JSON.stringify({sessionId:"dc73e7",runId:"pre-fix",hypothesisId:"H4",location:"analytics.ts:verify-status",message:"live dm and follow check",data:{verified:dmCheck.hasSent,isFollowing,hasSentDm:dmCheck.hasSent,dmError:dmCheck.error?String(dmCheck.error).slice(0,140):null,channel:settings.channel},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    if (dmCheck.hasSent) {
      const verifiedSettings = await verifyBotOptin(actor.senderId);
      return c.json({
        ok: true,
        verified: true,
        autoVerified: true,
        telegramLinked,
        isFollowing,
        hasSentDm: true,
        settings: verifiedSettings,
        readiness: {
          telegram: telegramLinked,
          xDm: true,
          both: telegramLinked,
        },
      });
    }

    return c.json({
      ok: true,
      verified: false,
      telegramLinked,
      isFollowing,
      hasSentDm: false,
      settings,
      readiness: {
        telegram: telegramLinked,
        xDm: false,
        both: false,
      },
    });
  } catch (err) {
    // #region agent log
    fetch("http://127.0.0.1:7512/ingest/5bff4346-856b-4744-96cc-42698c6b0aef",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"dc73e7"},body:JSON.stringify({sessionId:"dc73e7",runId:"pre-fix",hypothesisId:"H5",location:"analytics.ts:verify-status",message:"verify-status threw",data:{error:err instanceof Error?err.message.slice(0,140):String(err).slice(0,140)},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return c.json({
      ok: true,
      verified: false,
      telegramLinked,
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

  const verified = await verifyBotOptin(actor.senderId);

  return c.json({
    ok: true,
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
