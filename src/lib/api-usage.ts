import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { apiUsage } from "../db/schema.js";

/** Public X list prices in millionths of a US dollar. Dedup within a UTC day is not applied. */
export const X_PRICE_MICROS = {
  postRead: 5_000,
  userRead: 10_000,
  likeRead: 1_000,
  postCreate: 15_000,
  postCreateUrl: 200_000,
} as const;

const ACTIVITY_MICROS: Record<string, number> = {
  "post.create": X_PRICE_MICROS.postRead,
  "post.mention.create": X_PRICE_MICROS.postRead,
  "post.reply.create": X_PRICE_MICROS.postRead,
  "post.quote.create": X_PRICE_MICROS.postRead,
  "post.repost.create": X_PRICE_MICROS.postRead,
  "like.create": X_PRICE_MICROS.likeRead,
  "follow.follow": X_PRICE_MICROS.userRead,
  "follow.unfollow": X_PRICE_MICROS.userRead,
  "chat.received": X_PRICE_MICROS.userRead,
  "dm.received": X_PRICE_MICROS.userRead,
  "profile.update.bio": X_PRICE_MICROS.postRead,
  "profile.update.profile_picture": X_PRICE_MICROS.postRead,
  "profile.update.banner_picture": X_PRICE_MICROS.postRead,
  "profile.update.screenname": X_PRICE_MICROS.postRead,
  "profile.update.handle": X_PRICE_MICROS.postRead,
  "profile.update.geo": X_PRICE_MICROS.postRead,
  "profile.update.url": X_PRICE_MICROS.postRead,
  "profile.update.verified_badge": X_PRICE_MICROS.postRead,
  "profile.update.affiliate_badge": X_PRICE_MICROS.postRead,
  "spaces.start": X_PRICE_MICROS.postRead,
  "spaces.end": X_PRICE_MICROS.postRead,
  "mute.mute": X_PRICE_MICROS.likeRead,
  "mute.unmute": X_PRICE_MICROS.likeRead,
  "block.block": X_PRICE_MICROS.likeRead,
  "block.unblock": X_PRICE_MICROS.likeRead,
  "broadcast.start": X_PRICE_MICROS.postRead,
  "broadcast.end": X_PRICE_MICROS.postRead,
};

const LABELS: Record<string, string> = {
  "x.posts.read": "Baca posting",
  "x.users.read": "Baca pengguna",
  "x.likes.read": "Baca suka",
  "x.posts.create": "Buat posting",
  "x.posts.delete": "Hapus posting",
  "x.oauth.token": "Token OAuth",
  "x.webhooks": "Kelola webhook",
  "x.activity.manage": "Kelola langganan",
};

export function postCreateMicros(text: string) {
  return /https?:\/\//i.test(text) ? X_PRICE_MICROS.postCreateUrl : X_PRICE_MICROS.postCreate;
}

export function activityEventMicros(eventType: string) {
  return ACTIVITY_MICROS[eventType] ?? 0;
}

export function usageLabel(operation: string) {
  if (LABELS[operation]) return LABELS[operation];
  if (operation.startsWith("x.activity.")) return `Event ${operation.slice("x.activity.".length)}`;
  return operation;
}

export async function recordApiUsage(input: {
  provider: "x";
  operation: string;
  source: string;
  units?: number;
  unitMicros?: number;
  httpStatus?: number | null;
  detail?: string | null;
}) {
  const units = Math.max(0, Math.floor(input.units ?? 0));
  const unitMicros = Math.max(0, Math.floor(input.unitMicros ?? 0));
  try {
    await db.insert(apiUsage).values({
      id: crypto.randomUUID(),
      provider: input.provider,
      operation: input.operation.slice(0, 80),
      source: input.source.slice(0, 80),
      units,
      unitMicros,
      costMicros: units * unitMicros,
      httpStatus: input.httpStatus ?? null,
      detail: input.detail ? input.detail.slice(0, 160) : null,
    });
  } catch (err) {
    console.error("api usage", err);
  }
}

function since(days: number) {
  return new Date(Date.now() - days * 86_400_000);
}

async function windowTotal(days: number) {
  const [row] = await db
    .select({
      calls: sql<number>`count(*)::int`,
      units: sql<number>`coalesce(sum(${apiUsage.units}), 0)::int`,
      costMicros: sql<number>`coalesce(sum(${apiUsage.costMicros}), 0)::int`,
    })
    .from(apiUsage)
    .where(and(eq(apiUsage.provider, "x"), gte(apiUsage.createdAt, since(days))));
  return {
    calls: Number(row?.calls ?? 0),
    units: Number(row?.units ?? 0),
    cost_micros: Number(row?.costMicros ?? 0),
  };
}

let prunedAt = 0;

async function pruneOldUsage() {
  if (Date.now() - prunedAt < 3_600_000) return;
  prunedAt = Date.now();
  await db.delete(apiUsage).where(sql`${apiUsage.provider} <> 'x' or ${apiUsage.createdAt} < now() - interval '90 days'`);
}

export async function apiUsageSummary() {
  await pruneOldUsage().catch((err) => console.error("api usage prune", err));
  const [day, week, month, operations, recent] = await Promise.all([
    windowTotal(1),
    windowTotal(7),
    windowTotal(30),
    db
      .select({
        operation: apiUsage.operation,
        source: apiUsage.source,
        calls: sql<number>`count(*)::int`,
        units: sql<number>`coalesce(sum(${apiUsage.units}), 0)::int`,
        costMicros: sql<number>`coalesce(sum(${apiUsage.costMicros}), 0)::int`,
      })
      .from(apiUsage)
      .where(and(eq(apiUsage.provider, "x"), gte(apiUsage.createdAt, since(30))))
      .groupBy(apiUsage.source, apiUsage.operation)
      .orderBy(desc(sql`coalesce(sum(${apiUsage.costMicros}), 0)`)),
    db
      .select({
        provider: apiUsage.provider,
        operation: apiUsage.operation,
        source: apiUsage.source,
        units: apiUsage.units,
        costMicros: apiUsage.costMicros,
        httpStatus: apiUsage.httpStatus,
        detail: apiUsage.detail,
        createdAt: apiUsage.createdAt,
      })
      .from(apiUsage)
      .where(and(eq(apiUsage.provider, "x"), gte(apiUsage.createdAt, since(30))))
      .orderBy(desc(apiUsage.createdAt))
      .limit(40),
  ]);

  return {
    note: "Perkiraan tarif publik X per resource atau per event. X bisa tidak menagih resource yang sama lagi dalam satu hari UTC, dan bacaan milik pemilik aplikasi lebih murah. Angka ini bukan tagihan resmi. Hitungan mulai setelah fitur ini terpasang.",
    windows: { day, week, month },
    operations: operations.map((row) => ({
      operation: row.operation,
      source: row.source || "Lama",
      label: usageLabel(row.operation),
      calls: Number(row.calls),
      units: Number(row.units),
      cost_micros: Number(row.costMicros),
    })),
    recent: recent.map((row) => ({
      provider: row.provider,
      operation: row.operation,
      source: row.source || "Lama",
      label: usageLabel(row.operation),
      units: row.units,
      cost_micros: row.costMicros,
      http_status: row.httpStatus,
      detail: row.detail,
      created_at: row.createdAt,
    })),
  };
}
