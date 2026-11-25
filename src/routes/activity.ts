import { Hono } from "hono";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { safeEqual } from "../lib/crypto.js";
import { recordInboundUnfollow } from "../lib/creator-analytics.js";
import { handleInboundBotDm } from "../lib/bot-notification.js";
import { chatConversationPathId } from "../lib/x-chat.js";
import { confirmActivityPost } from "../lib/manual-post.js";
import { activityEventMicros, recordApiUsage } from "../lib/api-usage.js";
import { recordWebhookEvent, updateWebhookEventStatus } from "../lib/webhook-events.js";

export const activityRoutes = new Hono();

export type NormalizedDmEvent = {
  eventId: string | null;
  senderId: string;
  recipientId?: string | null;
  conversationId?: string | null;
  text?: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/**
 * Reads one chat.received event. The message body stays inside encoded_event
 * and is not used for the canned reply.
 */
export function normalizeInboundChatEvent(event: unknown): NormalizedDmEvent | null {
  const rawEvent = asRecord(event);
  const data = asRecord(rawEvent?.data);
  if (data?.event_type !== "chat.received") return null;
  const payload = asRecord(data.payload);
  const senderId = payload?.sender_id ? String(payload.sender_id).trim() : "";
  if (!senderId || senderId === env.xBotUserId) return null;
  const rawConversationId = payload?.conversation_id ? String(payload.conversation_id).trim() : "";
  const eventId = payload?.id
    ? String(payload.id)
    : data.event_uuid
      ? String(data.event_uuid)
      : null;
  return {
    eventId,
    senderId,
    recipientId: env.xBotUserId || null,
    conversationId: rawConversationId ? chatConversationPathId(rawConversationId) : null,
    text: null,
  };
}

/**
 * Normalizes all variations of X DM webhook payloads into a unified array.
 * Supports:
 * 1. Account Activity API v2: event.data.payload.direct_message_events
 * 2. Account Activity API v1.1: event.direct_message_events
 * 3. Flat v2 fallback: event.data.payload.sender_id
 * 4. General dm_events array
 */
export function normalizeInboundDmEvents(event: unknown): NormalizedDmEvent[] {
  if (!event || typeof event !== "object") return [];

  const rawEvent = event as Record<string, unknown>;
  const data = rawEvent.data as Record<string, unknown> | undefined;

  // Never treat chat.received events as legacy DM events to prevent duplicate inbound processing
  if (data?.event_type === "chat.received") return [];

  const results: NormalizedDmEvent[] = [];
  const seenKeys = new Set<string>();
  const dataPayload = data?.payload as Record<string, unknown> | undefined;

  // 1. Account Activity v2: event.data.payload.direct_message_events
  const payloadDms = dataPayload?.direct_message_events;
  if (Array.isArray(payloadDms)) {
    for (const item of payloadDms) {
      const msg = item?.message_create;
      const sId = msg?.sender_id ? String(msg.sender_id).trim() : null;
      if (sId) {
        const cId = dataPayload?.dm_conversation_id
          ? String(dataPayload.dm_conversation_id)
          : item?.dm_conversation_id
            ? String(item.dm_conversation_id)
            : null;
        const eId = item?.id ? String(item.id) : null;
        const key = `${sId}:${eId ?? ""}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          results.push({
            eventId: eId,
            senderId: sId,
            recipientId: msg?.target?.recipient_id ? String(msg.target.recipient_id) : null,
            conversationId: cId,
            text: msg?.message_data?.text ?? null,
          });
        }
      }
    }
  }

  // 2. Account Activity v1.1: event.direct_message_events
  const rootDms = rawEvent.direct_message_events;
  if (Array.isArray(rootDms)) {
    for (const item of rootDms) {
      const msg = item?.message_create;
      const sId = msg?.sender_id ? String(msg.sender_id).trim() : null;
      if (sId) {
        const cId = item?.dm_conversation_id
          ? String(item.dm_conversation_id)
          : rawEvent.dm_conversation_id
            ? String(rawEvent.dm_conversation_id)
            : null;
        const eId = item?.id ? String(item.id) : null;
        const key = `${sId}:${eId ?? ""}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          results.push({
            eventId: eId,
            senderId: sId,
            recipientId: msg?.target?.recipient_id ? String(msg.target.recipient_id) : null,
            conversationId: cId,
            text: msg?.message_data?.text ?? null,
          });
        }
      }
    }
  }

  // 3. Fallback: single payload direct sender_id (data.payload.sender_id)
  if (dataPayload?.sender_id) {
    const sId = String(dataPayload.sender_id).trim();
    const eId = dataPayload?.id ? String(dataPayload.id) : (data?.event_uuid ? String(data.event_uuid) : null);
    const key = `${sId}:${eId ?? ""}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push({
        eventId: eId,
        senderId: sId,
        recipientId: dataPayload.recipient_id ? String(dataPayload.recipient_id) : null,
        conversationId: dataPayload.dm_conversation_id ? String(dataPayload.dm_conversation_id) : null,
        text: typeof dataPayload.text === "string" ? dataPayload.text : null,
      });
    }
  }

  // 4. Fallback: root dm_events array
  const dmEvents = rawEvent.dm_events;
  if (Array.isArray(dmEvents)) {
    for (const item of dmEvents) {
      const sId = item?.sender_id ? String(item.sender_id).trim() : null;
      if (sId) {
        const eId = item?.id ? String(item.id) : null;
        const key = `${sId}:${eId ?? ""}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          results.push({
            eventId: eId,
            senderId: sId,
            recipientId: item?.recipient_id ? String(item.recipient_id) : null,
            conversationId: item?.dm_conversation_id ? String(item.dm_conversation_id) : null,
            text: typeof item?.text === "string" ? item.text : null,
          });
        }
      }
    }
  }

  return results;
}

activityRoutes.get("/x/activity", (c) => {
  const token = c.req.query("crc_token");
  if (!token || !env.xClientSecret) return c.text("Missing crc_token", 400);
  return c.json({ response_token: webhookSignature(env.xClientSecret, token) });
});

activityRoutes.post("/x/activity", async (c) => {
  const raw = await c.req.text();
  const oauth2Sig = c.req.header("x-twitter-webhooks-signature-oauth2");
  const oauth1Sig = c.req.header("x-twitter-webhooks-signature");
  const signature = oauth2Sig || oauth1Sig || "";

  if (!env.xClientSecret) {
    console.error("[x/activity] X_CLIENT_SECRET is missing from server env.");
    return c.text("Configuration error", 500);
  }

  const expectedSig = webhookSignature(env.xClientSecret, raw);
  const isValid = signature ? safeEqual(expectedSig, signature) : false;

  if (!isValid) {
    console.warn(
      `[x/activity] Signature rejected. oauth2_header=${Boolean(oauth2Sig)}, oauth1_header=${Boolean(oauth1Sig)}, raw_len=${raw.length}`,
    );
    return c.text("Invalid signature", 401);
  }

  let event: Record<string, unknown> | null = null;
  try {
    event = JSON.parse(raw);
  } catch (err) {
    console.error("[x/activity] JSON parse error:", err);
    return c.text("Invalid JSON", 400);
  }

  const data = (event as { data?: { event_type?: string; event_uuid?: string; payload?: { id?: string; text?: string } } })?.data;
  const eventType = data?.event_type ?? (event?.direct_message_events ? "direct_message" : "unknown");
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

    // Inbound Chat & Direct Message handling (mutually exclusive)
    const chat = normalizeInboundChatEvent(event);
    if (chat) {
      console.log(
        `[x/activity] Inbound chat received from sender: ${chat.senderId} (conv: ${chat.conversationId ?? "recipient"})`,
      );
      const chatResult = await handleInboundBotDm(chat.senderId, {
        channel: "chat",
        conversationId: chat.conversationId,
      }).catch((err) => {
        console.error(`[x/activity] handleInboundBotDm fatal error for chat ${chat.senderId}:`, err);
        return null;
      });
      if (chatResult) {
        console.log(
          `[x/activity] Chat reply result for ${chat.senderId}: Tier=${chatResult.tier}${chatResult.subTier ? ` (${chatResult.subTier})` : ""}, sent=${chatResult.replySent}${chatResult.error ? `, err=${chatResult.error}` : ""}`,
        );
      }
    } else {
      // Inbound legacy Direct Message scan (only when not a chat.received event)
      const normalizedDms = normalizeInboundDmEvents(event);
      console.log(`[x/activity] Inbound DM scan: ${normalizedDms.length} messages found`);

      for (const dm of normalizedDms) {
        if (dm.senderId && dm.senderId !== env.xBotUserId) {
          console.log(
            `[x/activity] Inbound DM received from sender: ${dm.senderId} (conv: ${dm.conversationId ?? "with/:id"})`,
          );

          const dmResult = await handleInboundBotDm(dm.senderId, {
            conversationId: dm.conversationId,
          }).catch((err) => {
            console.error(`[x/activity] handleInboundBotDm fatal error for ${dm.senderId}:`, err);
            return null;
          });

          if (dmResult) {
            console.log(
              `[x/activity] DM reply result for ${dm.senderId}: Tier=${dmResult.tier}${dmResult.subTier ? ` (${dmResult.subTier})` : ""}, sent=${dmResult.replySent}${dmResult.error ? `, err=${dmResult.error}` : ""}`,
            );
          }
        }
      }
    }

    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "processed");
    }
  } catch (err) {
    console.error("[x/activity] Event processing failure:", err);
    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return c.body(null, 200);
});
