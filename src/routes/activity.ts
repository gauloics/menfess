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
  const signature =
    c.req.header("x-twitter-webhooks-signature-oauth2") ??
    c.req.header("x-twitter-webhooks-signature") ??
    "";
  if (!env.xClientSecret || !signature || !safeEqual(webhookSignature(env.xClientSecret, raw), signature)) {
    console.warn("[x/activity] Invalid or missing signature");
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
    // Handles:
    // 1. Account Activity API v2 dm.received: event.data.payload.direct_message_events
    // 2. Account Activity API v1.1: event.direct_message_events
    // 3. Simplified v2 / fallback: event.data.payload.sender_id
    const inboundSenderIds = new Set<string>();

    const v1DmEvents = (event as { direct_message_events?: Array<{ message_create?: { sender_id?: string } }> })?.direct_message_events;
    if (Array.isArray(v1DmEvents)) {
      for (const dm of v1DmEvents) {
        const sId = dm.message_create?.sender_id;
        if (sId) inboundSenderIds.add(sId);
      }
    }

    const payloadDmEvents = (data?.payload as { direct_message_events?: Array<{ message_create?: { sender_id?: string } }> })?.direct_message_events;
    if (Array.isArray(payloadDmEvents)) {
      for (const dm of payloadDmEvents) {
        const sId = dm.message_create?.sender_id;
        if (sId) inboundSenderIds.add(sId);
      }
    }

    const directSenderId = (data?.payload as { sender_id?: string })?.sender_id;
    if (directSenderId) {
      inboundSenderIds.add(directSenderId);
    }

    for (const senderXId of inboundSenderIds) {
      if (senderXId && senderXId !== env.xBotUserId) {
        console.log(`[x/activity] Processing inbound DM from sender: ${senderXId}`);
        await handleInboundBotDm(senderXId).catch((err) =>
          console.error(`[x/activity] handleInboundBotDm error for ${senderXId}:`, err),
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
