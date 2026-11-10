import { Hono } from "hono";
import { requireSender } from "../lib/auth.js";
import {
  fetchCreatorTopTweets,
  fetchLiveCreatorMetrics,
  fetchOriginalityLedger,
  getCreatorFollowerEvents,
  getCreatorMetricHistory,
} from "../lib/creator-analytics.js";
import { ApiError } from "../lib/errors.js";

export const analytics = new Hono();

/**
 * Overview endpoint: provides summary cards, deltas, 14-day trend, and recent unfollows.
 */
analytics.get("/overview", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");

  const followerEvents = await getCreatorFollowerEvents(actor.senderId, 10);

  return c.json({
    ok: true,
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

analytics.get("/originality", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const ledger = await fetchOriginalityLedger(actor.senderId);
  return c.json({ ok: true, ...ledger });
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


