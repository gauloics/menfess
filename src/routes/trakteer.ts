import { Hono } from "hono";
import { env } from "../env.js";
import { safeEqual } from "../lib/crypto.js";
import { creditTip, ingestTrakteerHistory, parseTipPayload } from "../lib/trakteer.js";
import { recordWebhookEvent, updateWebhookEventStatus } from "../lib/webhook-events.js";

export const trakteerRoutes = new Hono();

function webhookAllowed(c: { req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined } }) {
  const secret = env.trakteerWebhookSecret;
  if (!secret) return true;
  const token =
    c.req.header("x-webhook-token") ??
    c.req.query("token") ??
    c.req.header("x-webhook-secret") ??
    (c.req.header("authorization")?.toLowerCase().startsWith("bearer ")
      ? c.req.header("authorization")!.slice(7).trim()
      : "");
  return Boolean(token) && safeEqual(token, secret);
}

trakteerRoutes.post("/trakteer/webhook", async (c) => {
  if (!webhookAllowed(c)) return c.json({ ok: false }, 401);
  const body = await c.req.json().catch(() => ({}));
  const tip = parseTipPayload(body);
  const externalEventId = tip?.orderId ?? (body as { order_id?: string })?.order_id ?? null;

  const recorded = await recordWebhookEvent({
    source: "trakteer",
    eventType: "donation",
    externalEventId,
    payload: body,
    status: "received",
  });

  let credited = 0;
  try {
    if (env.trakteerApiKey) {
      const result = await ingestTrakteerHistory();
      credited = result.credited;
    } else if (tip) {
      const result = await creditTip(tip);
      if (result.ok && result.reason === "credited") credited = result.credits;
    }
    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "processed");
    }
  } catch (err) {
    if (recorded?.id) {
      await updateWebhookEventStatus(recorded.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
  return c.json({ ok: true, credited });
});
