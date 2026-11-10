import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { followChecks, platformSettings } from "../db/schema.js";
import { ApiError } from "./errors.js";
import { recordApiUsage, X_PRICE_MICROS } from "./api-usage.js";
import { liveAccess } from "../worker.js";

const CACHE_KEY = "follow_cache_days";

export async function followCacheDays() {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, CACHE_KEY)).limit(1);
  const n = Number(row?.value ?? 30);
  if (!Number.isFinite(n)) return 30;
  return Math.min(365, Math.max(1, Math.floor(n)));
}

export async function setFollowCacheDays(days: number) {
  const value = String(Math.min(365, Math.max(1, Math.floor(days))));
  await db
    .insert(platformSettings)
    .values({ key: CACHE_KEY, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value } });
  return Number(value);
}

function notFollower(handle: string, days: number) {
  const name = handle.replace(/^@/, "");
  return new ApiError("MUST_FOLLOW", {
    message: `Ikuti @${name} di X dulu. Hasil pemeriksaan ini berlaku ${days} hari sejak tadi, dan kiriman dalam jangka itu tidak diperiksa ulang.`,
  });
}

export async function assertFollowsBase(
  baseId: string,
  baseXUserId: string | null,
  senderXUserId: string,
  handle: string,
) {
  if (baseXUserId && senderXUserId === baseXUserId) return;
  const days = await followCacheDays();
  const [saved] = await db
    .select()
    .from(followChecks)
    .where(and(eq(followChecks.baseId, baseId), eq(followChecks.xUserId, senderXUserId)))
    .limit(1);
  if (saved && saved.checkedAt.getTime() + days * 86_400_000 > Date.now()) {
    if (!saved.follows) throw notFollower(handle, days);
    return;
  }
  const token = await liveAccess(baseId);
  if (!token) {
    throw new ApiError("BASE_NOT_READY", { message: "Base belum terhubung ke X, jadi follow belum bisa diperiksa." });
  }
  const res = await fetch(
    `https://api.x.com/2/users/${encodeURIComponent(senderXUserId)}?user.fields=connection_status`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (res.status === 429) {
    await recordApiUsage({
      provider: "x",
      operation: "x.users.read",
      source: "Cek follow",
      units: 0,
      unitMicros: X_PRICE_MICROS.userRead,
      httpStatus: res.status,
      detail: "follow check",
    });
    throw new ApiError("RATE_LIMITED", { retryAfterSec: 60 });
  }
  const json = (await res.json().catch(() => ({}))) as {
    data?: { connection_status?: string[] };
    errors?: unknown[];
  };
  await recordApiUsage({
    provider: "x",
    operation: "x.users.read",
    source: "Cek follow",
    units: res.ok && json.data?.connection_status ? 1 : 0,
    unitMicros: X_PRICE_MICROS.userRead,
    httpStatus: res.status,
    detail: "follow check",
  });
  if (!res.ok || !json.data?.connection_status) {
    console.error("follow check", res.status, json.errors ?? "");
    throw new ApiError("UNAVAILABLE", { message: "Pemeriksaan follow gagal. Coba lagi sebentar." });
  }
  const follows = json.data.connection_status.includes("followed_by");
  const checkedAt = new Date();
  await db
    .insert(followChecks)
    .values({ baseId, xUserId: senderXUserId, follows, checkedAt })
    .onConflictDoUpdate({
      target: [followChecks.baseId, followChecks.xUserId],
      set: { follows, checkedAt },
    });
  if (!follows) throw notFollower(handle, days);
}
