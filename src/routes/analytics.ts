import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import { accounts, senders } from "../db/schema.js";
import { env } from "../env.js";
import { sendTestNotification } from "../lib/bot-notification.js";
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
import { subscribeUnfollow, unfollowSubscriptionId } from "../lib/x-activity.js";

export const analytics = new Hono();

analytics.get("/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const followerEvents = await getCreatorFollowerEvents(actor.senderId, 10);
  const resolved = await resolveCreatorXSender(actor.senderId);
  const subscriptionId = await unfollowSubscriptionId(resolved.credentials.xUserId);

  return c.json({
    ok: true,
    unfollowSubscribed: Boolean(subscriptionId),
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
  const resolved = await resolveCreatorXSender(actor.senderId);
  const userToken = await liveSenderXAccess(resolved.senderId);
  const result = await subscribeUnfollow({ xUserId: resolved.credentials.xUserId, userToken });
  if (!result.ok) throw new ApiError("UNAVAILABLE", { message: result.message });
  return c.json({ ok: true, subscription_id: result.subscriptionId, already: result.already });
});

/**
 * Get notification preferences & status for creator
 */
analytics.get("/notifications", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const settings = await getCreatorNotificationSettings(actor.senderId);
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);

  let telegramLinked = false;
  if (sender?.accountId) {
    const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
    telegramLinked = Boolean(account?.profileTelegramChatId);
  }

  return c.json({
    ok: true,
    settings,
    telegramLinked,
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
  const updated = await updateCreatorNotificationSettings(actor.senderId, body.channel);

  return c.json({
    ok: true,
    settings: updated,
  });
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
