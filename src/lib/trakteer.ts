import { and, eq, gt, sql as dsql } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, payCodes, trakteerOrders } from "../db/schema.js";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import { extractPayCode, parseTipPayload, type TipEvent } from "./trakteer-parse.js";

export { extractPayCode, parseTipPayload, type TipEvent } from "./trakteer-parse.js";

const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function historyRows(json: unknown): Record<string, unknown>[] {
  if (!json || typeof json !== "object") return [];
  const root = json as Record<string, unknown>;
  const buckets = [root.data, root.result, (root.result as Record<string, unknown> | undefined)?.data];
  for (const b of buckets) {
    if (Array.isArray(b)) return b.filter((x) => x && typeof x === "object") as Record<string, unknown>[];
    if (b && typeof b === "object" && Array.isArray((b as { data?: unknown }).data)) {
      return ((b as { data: unknown[] }).data.filter((x) => x && typeof x === "object") as Record<string, unknown>[]);
    }
  }
  return [];
}

export async function fetchSupportHistory(limit = 20) {
  if (!env.trakteerApiKey) return [];
  const url = new URL("https://api.trakteer.id/v1/public/supports");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", "1");
  url.searchParams.set("include", "order_id,support_message,status,quantity");
  const res = await fetch(url, {
    headers: {
      key: env.trakteerApiKey,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    console.error("trakteer history", res.status, await res.text().catch(() => ""));
    return [];
  }
  const rows = historyRows(await res.json());
  return rows
    .map((row) => parseTipPayload(row))
    .filter((x): x is TipEvent => Boolean(x));
}

export async function issuePayCode(accountId: string) {
  const [live] = await db
    .select()
    .from(payCodes)
    .where(and(eq(payCodes.accountId, accountId), gt(payCodes.expiresAt, new Date())))
    .limit(1);
  if (live) return live.code;
  await db.delete(payCodes).where(eq(payCodes.accountId, accountId));
  for (let i = 0; i < 8; i++) {
    let code = "MF-";
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    for (const b of bytes) code += ALPH[b % ALPH.length];
    try {
      await db.insert(payCodes).values({
        code,
        accountId,
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
      });
      return code;
    } catch {
      /* collision */
    }
  }
  throw new ApiError("UNAVAILABLE");
}

export async function creditTip(event: TipEvent) {
  const failed = event.status.includes("fail") || event.status.includes("refund") || event.status.includes("pending");
  if (failed || event.status === "new-tip-failed") return { ok: false, reason: "status" as const };
  if (event.quantity < 1) return { ok: false, reason: "quantity" as const };
  const code = extractPayCode(event.message);
  if (!code) return { ok: false, reason: "code" as const };
  const [row] = await db.select().from(payCodes).where(eq(payCodes.code, code)).limit(1);
  if (!row || row.expiresAt <= new Date()) return { ok: false, reason: "expired" as const };
  const [seen] = await db.select().from(trakteerOrders).where(eq(trakteerOrders.orderId, event.orderId)).limit(1);
  if (seen) return { ok: true, reason: "duplicate" as const, credits: 0 };
  const credits = event.quantity * env.trakteerCreditsPerUnit;
  try {
    await db.insert(trakteerOrders).values({
      orderId: event.orderId,
      accountId: row.accountId,
      quantity: event.quantity,
      credits,
      supportMessage: event.message.slice(0, 500),
    });
  } catch {
    return { ok: true, reason: "duplicate" as const, credits: 0 };
  }
  await db
    .update(accounts)
    .set({ credits: dsql`${accounts.credits} + ${credits}` })
    .where(eq(accounts.id, row.accountId));
  return { ok: true, reason: "credited" as const, credits };
}

export async function ingestTrakteerHistory() {
  const events = await fetchSupportHistory();
  let credited = 0;
  for (const event of events) {
    const result = await creditTip(event);
    if (result.ok && result.reason === "credited") credited += result.credits;
  }
  return { scanned: events.length, credited };
}

export function payPublicConfig() {
  const page = env.trakteerPageUrl.trim();
  return {
    enabled: Boolean(page),
    page_url: page || null,
    credits_per_unit: env.trakteerCreditsPerUnit,
  };
}
