import { Hono } from "hono";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { safeEqual } from "../lib/crypto.js";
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
