import { Hono } from "hono";
import { requireSender } from "../lib/auth.js";
import { getCreatorFollowerEvents, resolveCreatorXSender } from "../lib/creator-analytics.js";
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
