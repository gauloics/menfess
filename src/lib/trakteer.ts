import { and, eq, gt, inArray, sql as dsql } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, payCodes, trakteerOrders } from "../db/schema.js";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import { extractPayCode, parseTipPayload, type TipEvent } from "./trakteer-parse.js";
import { recordApiUsage } from "./api-usage.js";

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

export async function fetchSupportHistory(limit = 25) {
  if (!env.trakteerApiKey) return [];
  const target = Math.max(1, limit);
  const results: TipEvent[] = [];
  let page = 1;

  while (results.length < target) {
    const pageLimit = Math.min(25, target - results.length);
    const url = new URL("https://api.trakteer.id/v1/public/supports");
    url.searchParams.set("limit", String(pageLimit));
    url.searchParams.set("page", String(page));
    url.searchParams.set(
      "include",
      "order_id,support_message,supporter_message,status,quantity,supporter_email,supporter_name,updated_at,amount",
    );
    const res = await fetch(url, {
      headers: {
        key: env.trakteerApiKey,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      await recordApiUsage({
        provider: "trakteer",
        operation: "trakteer.supports",
        units: 0,
        httpStatus: res.status,
        detail: "supports",
      });
      console.error("trakteer history", res.status, await res.text().catch(() => ""));
      break;
    }
    await recordApiUsage({
      provider: "trakteer",
      operation: "trakteer.supports",
      units: 1,
      httpStatus: res.status,
      detail: "supports",
    });
    const rows = historyRows(await res.json());
    const events = rows
      .map((row) => parseTipPayload(row))
      .filter((x): x is TipEvent => Boolean(x));
    if (events.length === 0) break;
    results.push(...events);
    if (rows.length < pageLimit) break;
    page += 1;
    if (page > 4) break;
  }

  return results.slice(0, target);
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

function tipOpen(event: TipEvent) {
  const failed = event.status.includes("fail") || event.status.includes("refund") || event.status.includes("pending");
  return !failed && event.status !== "new-tip-failed" && event.quantity >= 1;
}

function withinClaimWindow(event: TipEvent) {
  if (!event.updatedAt) return true;
  const t = Date.parse(event.updatedAt);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t <= 7 * 86400_000;
}

async function recordCredit(accountId: string, event: TipEvent) {
  const [seen] = await db.select().from(trakteerOrders).where(eq(trakteerOrders.orderId, event.orderId)).limit(1);
  if (seen) return { ok: true as const, reason: "duplicate" as const, credits: 0 };
  const credits = event.quantity * env.trakteerCreditsPerUnit;
  try {
    await db.insert(trakteerOrders).values({
      orderId: event.orderId,
      accountId,
      quantity: event.quantity,
      credits,
      supportMessage: event.message.slice(0, 500),
    });
  } catch {
    return { ok: true as const, reason: "duplicate" as const, credits: 0 };
  }
  await db
    .update(accounts)
    .set({ credits: dsql`${accounts.credits} + ${credits}` })
    .where(eq(accounts.id, accountId));
  return { ok: true as const, reason: "credited" as const, credits };
}

export async function creditTip(event: TipEvent) {
  if (!tipOpen(event)) return { ok: false as const, reason: "status" as const, credits: 0 };
  const code = extractPayCode(event.message);
  if (!code) return { ok: false as const, reason: "code" as const, credits: 0 };
  const [row] = await db.select().from(payCodes).where(eq(payCodes.code, code)).limit(1);
  if (!row || row.expiresAt <= new Date()) return { ok: false as const, reason: "expired" as const, credits: 0 };
  return recordCredit(row.accountId, event);
}

export async function claimForgottenTips(accountId: string, email: string) {
  const want = email.trim().toLowerCase();
  if (!want.includes("@") || want.length > 120) throw new ApiError("BODY_REQUIRED", { field: "email" });
  if (!env.trakteerApiKey) throw new ApiError("PAY_UNAVAILABLE");
  const events = await fetchSupportHistory(50);
  let credited = 0;
  let n = 0;
  for (const event of events) {
    if (event.email !== want) continue;
    if (!tipOpen(event) || !withinClaimWindow(event)) continue;
    if (extractPayCode(event.message)) continue;
    const result = await recordCredit(accountId, event);
    if (result.reason === "credited") {
      credited += result.credits;
      n += 1;
    }
  }
  return { credited, matched: n };
}

export async function listTrakteerHistory(limit = 25) {
  if (!env.trakteerApiKey) throw new ApiError("PAY_UNAVAILABLE");
  const events = await fetchSupportHistory(limit);
  const ids = events.map((e) => e.orderId);
  const seen = ids.length
    ? await db.select({ orderId: trakteerOrders.orderId }).from(trakteerOrders).where(inArray(trakteerOrders.orderId, ids))
    : [];
  const credited = new Set(seen.map((r) => r.orderId));
  return events.map((e) => ({
    order_id: e.orderId,
    quantity: e.quantity,
    status: e.status,
    message: e.message,
    email: e.email,
    supporter_name: e.supporterName,
    amount: e.amount,
    updated_at: e.updatedAt,
    pay_code: extractPayCode(e.message),
    credited: credited.has(e.orderId),
  }));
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
