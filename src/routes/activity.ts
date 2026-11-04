import { Hono } from "hono";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { safeEqual } from "../lib/crypto.js";
import { confirmActivityPost } from "../lib/manual-post.js";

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
  try {
    const event = JSON.parse(raw) as { data?: { event_type?: string; payload?: { text?: string } } };
    await confirmActivityPost(event);
  } catch (err) {
    console.error("xaa event", err);
  }
  return c.body(null, 200);
});
