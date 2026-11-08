import { Hono } from "hono";
import { z } from "zod";
import { requireSender } from "../lib/auth.js";
import {
  fetchCreatorTopTweets,
  fetchLiveCreatorMetrics,
  getCreatorFollowerEvents,
  getCreatorMetricHistory,
  recordFollowerEvent,
  resolveCreatorXSender,
} from "../lib/creator-analytics.js";
import { ApiError } from "../lib/errors.js";

export const analytics = new Hono();

/**
 * Overview endpoint: provides summary cards, deltas, 14-day trend, and recent unfollows.
 */
analytics.get("/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  // Fetch or retrieve current metrics & deltas
  const live = await fetchLiveCreatorMetrics(actor.senderId);
  const history = await getCreatorMetricHistory(actor.senderId, 14);
  const followerEvents = await getCreatorFollowerEvents(actor.senderId, 10);

  return c.json({
    ok: true,
    user: live.user,
    current: live.current,
    deltas: live.deltas,
    history,
    unfollows: followerEvents.events.filter((e) => e.eventType === "unfollow"),
    unfollowStats: {
      recentUnfollows: followerEvents.totalUnfollows,
      recentFollows: followerEvents.totalFollows,
    },
  });
});

/**
 * Metric history endpoint: up to 90 days.
 */
analytics.get("/history", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const daysQuery = Number(c.req.query("days") || 30);
  const days = Math.min(90, Math.max(7, isNaN(daysQuery) ? 30 : daysQuery));

  const history = await getCreatorMetricHistory(actor.senderId, days);

  return c.json({
    ok: true,
    days,
    history,
  });
});

/**
 * Unfollow and follower event log.
 */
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

/**
 * Top tweets and best posting time recommendations.
 */
analytics.get("/top-tweets", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const limitQuery = Number(c.req.query("limit") || 15);
  const limit = Math.min(50, Math.max(5, isNaN(limitQuery) ? 15 : limitQuery));

  const { tweets, bestTimes } = await fetchCreatorTopTweets(actor.senderId, limit);

  return c.json({
    ok: true,
    tweets,
    bestTimes,
  });
});

/**
 * Manual/scheduled sync trigger.
 */
analytics.post("/sync", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const live = await fetchLiveCreatorMetrics(actor.senderId);

  return c.json({
    ok: true,
    message: "Data analitik berhasil disinkronkan dengan X.",
    current: live.current,
    deltas: live.deltas,
  });
});

/**
 * Test event generation (useful for demo & previewing unfollow notifications).
 */
analytics.post("/test-event", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const schema = z.object({
    eventType: z.enum(["unfollow", "follow"]).default("unfollow"),
    targetUsername: z.string().min(1).default("pengamat_x"),
    targetDisplayName: z.string().default("Pengamat X"),
    isMutual: z.boolean().default(false),
  });

  const body = schema.parse(await c.req.json().catch(() => ({})));
  const resolved = await resolveCreatorXSender(actor.senderId);

  const event = await recordFollowerEvent({
    senderId: resolved.senderId,
    xUserId: resolved.credentials.xUserId,
    eventType: body.eventType,
    targetUserId: `test_${Date.now()}`,
    targetUsername: body.targetUsername,
    targetDisplayName: body.targetDisplayName,
    targetAvatarUrl: "https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png",
    isMutual: body.isMutual,
  });

  return c.json({
    ok: true,
    event,
  });
});

