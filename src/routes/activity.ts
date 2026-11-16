import { Hono } from "hono";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { safeEqual } from "../lib/crypto.js";
import { recordInboundUnfollow, autoVerifyBotOptinByXUserId } from "../lib/creator-analytics.js";
import { handleInboundBotDm } from "../lib/bot-notification.js";
import { confirmActivityPost } from "../lib/manual-post.js";
import { activityEventMicros, recordApiUsage } from "../lib/api-usage.js";
import { recordWebhookEvent, updateWebhookEventStatus } from "../lib/webhook-events.js";

export const activityRoutes = new Hono();

activityRoutes.get("/x/activity", (c) => {
  const token = c.req.query("crc_token");
  if (!token || !env.xClientSecret) return c.text("Missing crc_token", 400);
  return c.json({ response_token: webhookSignature(env.xClientSecret, token) });
});

activityRoutes.post("/x/activity", async (c) => {
  const raw = await c.req.text();
  const signature = c.req.header("x-twitter-webhooks-signature-oauth2") ?? "";
  if (!env.xClientSecret || !signature || !safeEqual(webhookSignature(env.xClientSecret, raw), signature)) {
    return c.text("Invalid signature", 401);
  }

  let event: Record<string, unknown> | null = null;
  try {
    event = JSON.parse(raw);
  } catch (err) {
    console.error("xaa parse json error", err);
    return c.text("Invalid JSON", 400);
  }

  const data = (event as { data?: { event_type?: string; event_uuid?: string; payload?: { id?: string; text?: string } } })?.data;
  const eventType = data?.event_type ?? "unknown";
  const externalEventId = data?.event_uuid ?? data?.payload?.id ?? null;
  await recordApiUsage({
    provider: "x",
    operation: `x.activity.${eventType}`,
    source: "Webhook",
    units: 1,
    unitMicros: activityEventMicros(eventType),
    httpStatus: 200,
    detail: eventType,
  });

  const recorded = await recordWebhookEvent({
    source: "x_activity",
    eventType,
    externalEventId,
    payload: event,
    status: "received",
  });

  try {
    await confirmActivityPost(event as { data?: { event_type?: string; payload?: { text?: string } } });
    await recordInboundUnfollow(event as Parameters<typeof recordInboundUnfollow>[0]);

    // Inbound Direct Message detection & feedback
    const dmEvents = (event as { direct_message_events?: Array<{ message_create?: { sender_id?: string } }> })?.direct_message_events;
    if (dmEvents && Array.isArray(dmEvents)) {
      for (const dm of dmEvents) {
        const senderXId = dm.message_create?.sender_id;
        if (senderXId && senderXId !== env.xBotUserId) {
          await handleInboundBotDm(senderXId).catch((err) =>
            console.error("handleInboundBotDm error:", err),
          );
        }
      }
    }
    if (eventType === "dm.create" || eventType === "direct_message") {
      const senderXId = (data?.payload as { sender_id?: string })?.sender_id;
      if (senderXId && senderXId !== env.xBotUserId) {
        await handleInboundBotDm(senderXId).catch((err) =>
          console.error("handleInboundBotDm v2 error:", err),
        );
      }
    }

    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "processed");
    }
  } catch (err) {
    console.error("xaa event error", err);
    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return c.body(null, 200);
});
