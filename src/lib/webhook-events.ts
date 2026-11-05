import { and, count, desc, eq, ilike, lt, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { webhookEvents } from "../db/schema.js";

export type WebhookSource = "x_activity" | "telegram" | "trakteer" | string;
export type WebhookStatus = "received" | "processed" | "ignored" | "failed";

export async function recordWebhookEvent(opts: {
  source: WebhookSource;
  eventType?: string;
  externalEventId?: string | null;
  payload: unknown;
  status?: WebhookStatus;
  error?: string;
}) {
  const id = crypto.randomUUID();
  try {
    const [row] = await db
      .insert(webhookEvents)
      .values({
        id,
        source: opts.source,
        eventType: opts.eventType ?? null,
        externalEventId: opts.externalEventId ? String(opts.externalEventId) : null,
        payload: opts.payload ?? {},
        status: opts.status ?? "received",
        error: opts.error ?? null,
        processedAt: opts.status && opts.status !== "received" ? new Date() : null,
      })
      .returning();
    return row;
  } catch (err) {
    console.error("failed to record webhook event:", err);
    return null;
  }
}

export async function updateWebhookEventStatus(
  id: string,
  status: WebhookStatus,
  opts?: { error?: string | null; eventType?: string },
) {
  try {
    await db
      .update(webhookEvents)
      .set({
        status,
        error: opts?.error ?? null,
        ...(opts?.eventType ? { eventType: opts.eventType } : {}),
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, id));
  } catch (err) {
    console.error("failed to update webhook event status:", err);
  }
}

export async function listWebhookEvents(opts: {
  source?: string;
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);

  const conditions = [];
  if (opts.source && opts.source !== "all") {
    conditions.push(eq(webhookEvents.source, opts.source));
  }
  if (opts.status && opts.status !== "all") {
    conditions.push(eq(webhookEvents.status, opts.status));
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    conditions.push(
      or(
        ilike(webhookEvents.eventType, q),
        ilike(webhookEvents.externalEventId, q),
        ilike(webhookEvents.error, q),
      ),
    );
  }

  const whereClause = conditions.length ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ count: count() })
    .from(webhookEvents)
    .where(whereClause);

  const rows = await db
    .select({
      id: webhookEvents.id,
      source: webhookEvents.source,
      eventType: webhookEvents.eventType,
      externalEventId: webhookEvents.externalEventId,
      status: webhookEvents.status,
      error: webhookEvents.error,
      processedAt: webhookEvents.processedAt,
      createdAt: webhookEvents.createdAt,
    })
    .from(webhookEvents)
    .where(whereClause)
    .orderBy(desc(webhookEvents.createdAt))
    .limit(limit)
    .offset(offset);

  return {
    total: Number(totalRow?.count ?? 0),
    events: rows,
    limit,
    offset,
  };
}

export async function getWebhookEventPayload(id: string) {
  const [row] = await db
    .select()
    .from(webhookEvents)
    .where(eq(webhookEvents.id, id))
    .limit(1);
  return row ?? null;
}

export async function pruneOldWebhookEvents(olderThanDays = 30) {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000);
  const deleted = await db
    .delete(webhookEvents)
    .where(lt(webhookEvents.createdAt, cutoff));
  return deleted;
}

