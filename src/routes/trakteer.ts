import { Hono } from "hono";
import { env } from "../env.js";
import { safeEqual } from "../lib/crypto.js";
import { creditTip, ingestTrakteerHistory, parseTipPayload } from "../lib/trakteer.js";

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
  let credited = 0;
  if (env.trakteerApiKey) {
    const result = await ingestTrakteerHistory();
    credited = result.credited;
  } else {
    const tip = parseTipPayload(body);
    if (tip) {
      const result = await creditTip(tip);
      if (result.ok && result.reason === "credited") credited = result.credits;
    }
  }
  return c.json({ ok: true, credited });
});
