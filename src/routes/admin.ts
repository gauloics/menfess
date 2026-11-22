import { and, count, desc, eq, gte, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import {
  accounts,
  adminAuditLog,
  admins,
  baseCredentials,
  bases,
  creatorNotificationSettings,
  filterRules,
  oauthStates,
  payCodes,
  senderBaseBans,
  senders,
  senderXCredentials,
  submissions,
  trakteerOrders,
} from "../db/schema.js";
import { lookupBaseProfile } from "../lib/admin-x.js";
import { accountSenderIds, ensureAccount } from "../lib/accounts.js";
import { requireAdmin } from "../lib/auth.js";
import { assertXAccountFree, uniqueSlug } from "../lib/base-x.js";
import { canTransition, readyForActive } from "../lib/base-status.js";
import { ApiError } from "../lib/errors.js";
import { listWebhookEvents, getWebhookEventPayload, pruneOldWebhookEvents } from "../lib/webhook-events.js";
import { apiUsageSummary } from "../lib/api-usage.js";
import { env } from "../env.js";
import { composePostText, intentPostUrl } from "../lib/compose.js";
import { contentFilter } from "../lib/filter.js";
import { globalBotView } from "../lib/global-bot.js";
import { issueAdminChatCode, notifyManualPost } from "../lib/manual-post.js";
import { setUnlinkGraceHours, unlinkGraceHours } from "../lib/detach.js";
import { followCacheDays, setFollowCacheDays } from "../lib/follows.js";
import { getUnfollowCosts, getUnfollowPricingTier, setUnfollowCosts, setUnfollowPricingTier } from "../lib/unfollow-pricing.js";
import { listTrakteerHistory } from "../lib/trakteer.js";
import { calculatePagination, formatUserCrmItem } from "../lib/admin-crm.js";
import { getActiveBotToken, setActiveBotToken } from "../lib/bot-notification.js";
import { ensureBotActivitySubscriptions } from "../lib/x-activity.js";
import { ensureBotChatKeys } from "../lib/x-chat.js";
import { liveAccess } from "../worker.js";
import { authorizeUrl, BASE_SCOPES, deleteTweet, newOAuthState, pkcePair } from "../lib/x-oauth.js";

const admin = new Hono();
admin.use("*", requireAdmin);

admin.get("/me", async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const [row] = await db.select().from(admins).where(eq(admins.id, actor.adminId)).limit(1);
  return c.json({
    ok: true,
    display_name: row?.displayName ?? "Platform admin",
    x_username: row?.xUsername ?? null,
    x_user_id: row?.xUserId ?? null,
    telegram_linked: Boolean(row?.telegramUserId),
  });
});

const handleRe = /^[a-z0-9_]{1,15}$/;
const slugRe = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const createBaseSchema = z.object({
  handle_x: z.string().min(1).max(20),
  rules_text: z.string().max(4000).optional(),
});

const patchBaseSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  slug: z.string().regex(slugRe).optional(),
  handle_x: z.string().regex(handleRe).optional(),
  tagline: z.string().max(160).nullable().optional(),
  rules_text: z.string().min(1).max(4000).optional(),
  is_listed: z.boolean().optional(),
  min_interval_sec: z.number().int().min(10).max(3600).optional(),
  max_per_hour: z.number().int().min(1).max(1000).optional(),
  max_per_day: z.number().int().min(1).max(5000).optional(),
  quota_per_sender_hour: z.number().int().min(1).max(100).optional(),
  quota_per_sender_day: z.number().int().min(1).max(500).optional(),
  reject_urls: z.boolean().optional(),
  min_chars: z.number().int().min(1).max(280).optional(),
  max_chars: z.number().int().min(1).max(280).optional(),
  prefix: z.string().max(40).optional(),
  suffix: z.string().max(40).optional(),
  max_mentions: z.number().int().min(0).max(10).optional(),
  max_hashtags: z.number().int().min(0).max(20).optional(),
  duplicate_window_hours: z.number().int().min(1).max(168).optional(),
  collapse_whitespace: z.boolean().optional(),
  auto_publish: z.boolean().optional(),
});

async function audit(adminId: string, baseId: string | null, action: string, payload: unknown) {
  await db.insert(adminAuditLog).values({
    id: crypto.randomUUID(),
    adminId,
    baseId,
    action,
    payload: payload as Record<string, unknown>,
  });
}

function publicish(base: typeof bases.$inferSelect, cred?: typeof baseCredentials.$inferSelect) {
  return {
    id: base.id,
    slug: base.slug,
    name: base.name,
    tagline: base.tagline,
    handle_x: base.handleX,
    rules_text: base.rulesText,
    status: base.status,
    is_listed: base.isListed,
    kill_switch: base.killSwitch,
    min_interval_sec: base.minIntervalSec,
    max_per_hour: base.maxPerHour,
    max_per_day: base.maxPerDay,
    quota_per_sender_hour: base.quotaPerSenderHour,
    quota_per_sender_day: base.quotaPerSenderDay,
    reject_urls: base.rejectUrls,
    min_chars: base.minChars,
    max_chars: base.maxChars,
    prefix: base.prefix,
    suffix: base.suffix,
    max_mentions: base.maxMentions,
    max_hashtags: base.maxHashtags,
    duplicate_window_hours: base.duplicateWindowHours,
    collapse_whitespace: base.collapseWhitespace,
    x_token_status: cred?.xTokenStatus ?? "missing",
    x_username: base.xUsername,
    telegram_status: globalBotView().ok ? "ok" : "missing",
    telegram_bot_username: globalBotView().username,
    telegram_managed: "global",
  };
}

admin.get("/bases/:id/x/connect/start", async (c) => {
  const id = c.req.param("id");
  if (!id) throw new ApiError("BASE_NOT_FOUND");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const { verifier, challenge } = pkcePair();
  const state = newOAuthState();
  await db.insert(oauthStates).values({
    id: crypto.randomUUID(),
    purpose: "base_connect",
    state,
    codeVerifier: verifier,
    returnTo: "/admin",
    baseId: id,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  return c.redirect(authorizeUrl({ state, challenge, scopes: BASE_SCOPES }), 302);
});

admin.get("/bases", async (c) => {
  const rows = await db.select().from(bases).orderBy(desc(bases.createdAt));
  const creds = await db.select().from(baseCredentials);
  const credMap = new Map(creds.map((x) => [x.baseId, x]));
  const counts = await db
    .select({
      baseId: submissions.baseId,
      n: count(),
    })
    .from(submissions)
    .where(inArray(submissions.status, ["queued", "received"]))
    .groupBy(submissions.baseId);
  const countMap = new Map(counts.map((x) => [x.baseId, Number(x.n)]));
  return c.json({
    ok: true,
    bases: rows.map((b) => ({
      ...publicish(b, credMap.get(b.id)),
      queued_count: countMap.get(b.id) ?? 0,
    })),
  });
});

admin.post("/bases", async (c) => {
  const body = createBaseSchema.parse(await c.req.json());
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const handle = body.handle_x.replace(/^@/, "").toLowerCase();
  if (!handleRe.test(handle)) throw new ApiError("BASE_X_UNKNOWN", { field: "handle_x" });
  const profile = await lookupBaseProfile(actor.adminId, handle);
  await assertXAccountFree(profile.id);
  const id = crypto.randomUUID();
  const slug = await uniqueSlug(profile.username);
  const [created] = await db
    .insert(bases)
    .values({
      id,
      name: profile.name.slice(0, 80),
      slug,
      handleX: (profile.username.replace(/[^a-z0-9_]/g, "") || handle).slice(0, 15),
      tagline: profile.description || null,
      rulesText: body.rules_text?.trim() || "Dilarang spam, tautan, dan data pribadi.",
      isListed: false,
      xUserId: profile.id,
      xUsername: profile.username,
    })
    .returning();
  await db.insert(baseCredentials).values({ baseId: id });
  await audit(actor.adminId, id, "base.create", { slug, handle: profile.username });
  return c.json({ ok: true, base: publicish(created, undefined) }, 201);
});

admin.get("/bases/:id", async (c) => {
  const id = c.req.param("id");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(base, cred) });
});

admin.patch("/bases/:id", async (c) => {
  const id = c.req.param("id");
  const body = patchBaseSchema.parse(await c.req.json());
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  if (body.slug && body.slug !== base.slug && base.slugLockedAt) {
    throw new ApiError("SLUG_LOCKED");
  }
  const [updated] = await db
    .update(bases)
    .set({
      name: body.name ?? base.name,
      slug: body.slug ?? base.slug,
      handleX: body.handle_x ?? base.handleX,
      tagline: body.tagline === undefined ? base.tagline : body.tagline,
      rulesText: body.rules_text ?? base.rulesText,
      isListed: body.is_listed ?? base.isListed,
      minIntervalSec: body.min_interval_sec ?? base.minIntervalSec,
      maxPerHour: body.max_per_hour ?? base.maxPerHour,
      maxPerDay: body.max_per_day ?? base.maxPerDay,
      quotaPerSenderHour: body.quota_per_sender_hour ?? base.quotaPerSenderHour,
      quotaPerSenderDay: body.quota_per_sender_day ?? base.quotaPerSenderDay,
      rejectUrls: body.reject_urls ?? base.rejectUrls,
      minChars: body.min_chars ?? base.minChars,
      maxChars: body.max_chars ?? base.maxChars,
      prefix: body.prefix ?? base.prefix,
      suffix: body.suffix ?? base.suffix,
      maxMentions: body.max_mentions ?? base.maxMentions,
      maxHashtags: body.max_hashtags ?? base.maxHashtags,
      duplicateWindowHours: body.duplicate_window_hours ?? base.duplicateWindowHours,
      collapseWhitespace: body.collapse_whitespace ?? base.collapseWhitespace,
      autoPublish: body.auto_publish ?? base.autoPublish,
      updatedAt: new Date(),
    })
    .where(eq(bases.id, id))
    .returning();
  await audit(actor.adminId, id, "base.patch", body);
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(updated, cred) });
});

admin.post("/bases/:id/status", async (c) => {
  const id = c.req.param("id");
  const body = z
    .object({ status: z.enum(["draft", "active", "paused", "disabled"]) })
    .parse(await c.req.json());
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  if (!canTransition(base.status, body.status)) throw new ApiError("INVALID_STATUS");
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  if (body.status === "active") {
    const ready = readyForActive(cred?.xTokenStatus ?? "missing");
    if (ready) throw new ApiError(ready);
  }
  const slugLockedAt =
    body.status === "active" && !base.slugLockedAt ? new Date() : base.slugLockedAt;
  const [updated] = await db
    .update(bases)
    .set({
      status: body.status,
      slugLockedAt,
      ...(body.status === "active" ? { isListed: true } : {}),
      updatedAt: new Date(),
    })
    .where(eq(bases.id, id))
    .returning();
  await audit(actor.adminId, id, "base.status", { from: base.status, to: body.status });
  return c.json({ ok: true, base: publicish(updated, cred) });
});

admin.post("/bases/:id/kill-switch", async (c) => {
  const id = c.req.param("id");
  const body = z.object({ enabled: z.boolean() }).parse(await c.req.json());
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const [updated] = await db
    .update(bases)
    .set({ killSwitch: body.enabled, updatedAt: new Date() })
    .where(eq(bases.id, id))
    .returning();
  await audit(actor.adminId, id, "base.kill_switch", body);
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(updated, cred) });
});

admin.post("/telegram-chat/code", async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "admin") throw new ApiError("AUTH_ADMIN");
  const code = await issueAdminChatCode(actor.adminId);
  return c.json({ ok: true, code });
});

admin.post("/submissions/:id/notify", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(submissions).where(eq(submissions.id, id)).limit(1);
  if (!row || row.status !== "queued") throw new ApiError("BASE_NOT_FOUND");
  const [base] = await db.select().from(bases).where(eq(bases.id, row.baseId)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const result = await notifyManualPost(base, row.id, row.body);
  if (result === "sent") return c.json({ ok: true });
  const message =
    result === "no_admin"
      ? "Chat Telegram admin belum tertaut. Buat kode chat, lalu kirim /chat KODE ke bot."
      : result === "no_bot"
        ? "Bot Telegram global belum dipasang."
        : result === "auto"
          ? "Base ini masih posting otomatis."
          : "Telegram menolak pengiriman. Buka bot itu sekali lagi, lalu kirim ulang.";
  throw new ApiError("UNAVAILABLE", { message });
});

admin.put("/bases/:id/telegram", async (c) => {
  const id = c.req.param("id");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(base, cred) });
});

admin.post("/submissions/:id/delete-post", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(submissions).where(eq(submissions.id, id)).limit(1);
  if (!row?.xPostId) throw new ApiError("BASE_NOT_FOUND");
  const access = await liveAccess(row.baseId);
  if (access) await deleteTweet(access, row.xPostId);
  await db
    .update(submissions)
    .set({ status: "deleted", deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(submissions.id, id));
  return c.json({ ok: true });
});

admin.post("/bases/:id/dev/mark-x-ready", async (c) => {
  if (!env.allowDevAuth) throw new ApiError("DEV_AUTH_DISABLED");
  const id = c.req.param("id");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  await db
    .update(bases)
    .set({
      xUserId: base.xUserId ?? "dev-x-user",
      xUsername: base.handleX,
      updatedAt: new Date(),
    })
    .where(eq(bases.id, id));
  await db
    .update(baseCredentials)
    .set({ xTokenStatus: "valid", xConnectedAt: new Date(), updatedAt: new Date() })
    .where(eq(baseCredentials.baseId, id));
  const [updated] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(updated!, cred) });
});

admin.get("/filter-rules", async (c) => {
  const baseId = c.req.query("base_id");
  const rows = baseId
    ? await db
      .select()
      .from(filterRules)
      .where(and(eq(filterRules.baseId, baseId)))
    : await db.select().from(filterRules);
  const global = await db.select().from(filterRules).where(eq(filterRules.scope, "global"));
  const combined = baseId ? [...global, ...rows.filter((r) => r.scope === "base")] : rows;
  return c.json({
    ok: true,
    rules: combined.map((r) => ({
      id: r.id,
      scope: r.scope,
      base_id: r.baseId,
      kind: r.kind,
      value: r.value,
      enabled: r.enabled,
    })),
  });
});

admin.post("/filter-rules", async (c) => {
  const body = z
    .object({
      scope: z.enum(["global", "base"]),
      base_id: z.string().uuid().optional(),
      kind: z.enum(["word", "pattern"]),
      value: z.string().min(1).max(200),
    })
    .parse(await c.req.json());
  if (body.scope === "base" && !body.base_id) throw new ApiError("BASE_REQUIRED");
  const [row] = await db
    .insert(filterRules)
    .values({
      id: crypto.randomUUID(),
      scope: body.scope,
      baseId: body.scope === "base" ? body.base_id : null,
      kind: body.kind,
      value: body.value,
    })
    .returning();
  return c.json({ ok: true, rule: row }, 201);
});

admin.patch("/filter-rules/:id", async (c) => {
  const id = c.req.param("id");
  const body = z
    .object({ enabled: z.boolean().optional(), value: z.string().min(1).max(200).optional() })
    .parse(await c.req.json());
  const patch: { enabled?: boolean; value?: string } = {};
  if (body.enabled !== undefined) patch.enabled = body.enabled;
  if (body.value !== undefined) patch.value = body.value;
  const [row] = await db.update(filterRules).set(patch).where(eq(filterRules.id, id)).returning();
  if (!row) throw new ApiError("BASE_NOT_FOUND");
  return c.json({ ok: true, rule: row });
});

admin.delete("/filter-rules/:id", async (c) => {
  const id = c.req.param("id");
  await db.delete(filterRules).where(eq(filterRules.id, id));
  return c.json({ ok: true });
});

admin.post("/bases/:id/filter-test", async (c) => {
  const id = c.req.param("id");
  const body = z.object({ body: z.string() }).parse(await c.req.json());
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const rules = await loadRules(id);
  const code = contentFilter({
    body: body.body,
    rejectUrls: base.rejectUrls,
    maxMentions: base.maxMentions,
    maxHashtags: base.maxHashtags,
    rules,
  });
  if (!code) return c.json({ ok: true, code: "ACCEPTED", message: "Lolos filter." });
  throw new ApiError(code, { field: "body" });
});

admin.get("/bases/:id/submissions", async (c) => {
  const id = c.req.param("id");
  const status = c.req.query("status");
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const rows = status
    ? await db
      .select()
      .from(submissions)
      .where(and(eq(submissions.baseId, id), eq(submissions.status, status as never)))
      .orderBy(desc(submissions.createdAt))
      .limit(100)
    : await db
      .select()
      .from(submissions)
      .where(eq(submissions.baseId, id))
      .orderBy(desc(submissions.createdAt))
      .limit(100);
  return c.json({
    ok: true,
    submissions: rows.map((s) => ({
      id: s.id,
      body: s.body,
      status: s.status,
      error_code: s.errorCode,
      created_at: s.createdAt,
      x_post_id: s.xPostId,
      sender_id: s.senderId,
      post_url:
        s.status === "queued" && !base.autoPublish
          ? intentPostUrl(composePostText(base.prefix, s.body, base.suffix))
          : null,
    })),
  });
});

admin.post("/bases/:id/queue/cancel", async (c) => {
  const id = c.req.param("id");
  await db
    .update(submissions)
    .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
    .where(and(eq(submissions.baseId, id), inArray(submissions.status, ["received", "queued"])));
  return c.json({ ok: true });
});

admin.post("/submissions/:id/cancel", async (c) => {
  const id = c.req.param("id");
  const [row] = await db.select().from(submissions).where(eq(submissions.id, id)).limit(1);
  if (!row) throw new ApiError("BASE_NOT_FOUND");
  if (!["received", "queued"].includes(row.status)) throw new ApiError("INVALID_STATUS");
  await db
    .update(submissions)
    .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
    .where(eq(submissions.id, id));
  return c.json({ ok: true });
});

admin.post("/bases/:id/bans", async (c) => {
  const baseId = c.req.param("id");
  const body = z
    .object({
      sender_id: z.string().uuid().optional(),
      submission_id: z.string().uuid().optional(),
    })
    .parse(await c.req.json());
  let senderId = body.sender_id;
  if (!senderId && body.submission_id) {
    const [sub] = await db.select().from(submissions).where(eq(submissions.id, body.submission_id)).limit(1);
    senderId = sub?.senderId;
  }
  if (!senderId) throw new ApiError("AUTH_REQUIRED");
  const [target] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const ids = target ? await accountSenderIds((await ensureAccount(target)).account.id) : [senderId];
  await db
    .insert(senderBaseBans)
    .values(ids.map((id) => ({ senderId: id, baseId })))
    .onConflictDoNothing();
  return c.json({ ok: true });
});

admin.delete("/bases/:id/bans/:senderId", async (c) => {
  await db
    .delete(senderBaseBans)
    .where(
      and(
        eq(senderBaseBans.baseId, c.req.param("id")),
        eq(senderBaseBans.senderId, c.req.param("senderId")),
      ),
    );
  return c.json({ ok: true });
});

admin.post("/bans/platform", async (c) => {
  const body = z
    .object({
      sender_id: z.string().uuid().optional(),
      account_id: z.string().uuid().optional(),
      reason: z.string().optional(),
    })
    .parse(await c.req.json());

  let ids: string[] = [];
  if (body.account_id) {
    ids = await accountSenderIds(body.account_id);
  } else if (body.sender_id) {
    const [target] = await db.select().from(senders).where(eq(senders.id, body.sender_id)).limit(1);
    ids = target ? await accountSenderIds((await ensureAccount(target)).account.id) : [body.sender_id];
  } else {
    throw new ApiError("BODY_REQUIRED", { message: "Harus menyertakan sender_id atau account_id." });
  }

  if (ids.length > 0) {
    await db
      .update(senders)
      .set({ bannedAt: new Date(), banReason: body.reason ?? null })
      .where(inArray(senders.id, ids));
  }
  return c.json({ ok: true });
});

admin.post("/bans/platform/unban", async (c) => {
  const body = z
    .object({
      sender_id: z.string().uuid().optional(),
      account_id: z.string().uuid().optional(),
    })
    .parse(await c.req.json().catch(() => ({})));

  let ids: string[] = [];
  if (body.account_id) {
    ids = await accountSenderIds(body.account_id);
  } else if (body.sender_id) {
    const [target] = await db.select().from(senders).where(eq(senders.id, body.sender_id)).limit(1);
    ids = target ? await accountSenderIds((await ensureAccount(target)).account.id) : [body.sender_id];
  } else {
    throw new ApiError("BODY_REQUIRED", { message: "Harus menyertakan sender_id atau account_id." });
  }

  if (ids.length > 0) {
    await db
      .update(senders)
      .set({ bannedAt: null, banReason: null })
      .where(inArray(senders.id, ids));
  }
  return c.json({ ok: true });
});

admin.delete("/bans/platform/:senderId", async (c) => {
  const senderId = c.req.param("senderId");
  const [target] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const ids = target ? await accountSenderIds((await ensureAccount(target)).account.id) : [senderId];
  if (ids.length > 0) {
    await db
      .update(senders)
      .set({ bannedAt: null, banReason: null })
      .where(inArray(senders.id, ids));
  }
  return c.json({ ok: true });
});

admin.get("/settings", async (c) => {
  return c.json({
    ok: true,
    unlink_grace_hours: await unlinkGraceHours(),
    follow_cache_days: await followCacheDays(),
    unfollow_pricing_tier: await getUnfollowPricingTier(),
    has_x_bot_token: Boolean(await getActiveBotToken()),
    ...(await getUnfollowCosts()),
  });
});

admin.put("/settings", async (c) => {
  const body = z
    .object({
      unlink_grace_hours: z.number().int().min(1).max(720).optional(),
      follow_cache_days: z.number().int().min(1).max(365).optional(),
      unfollow_pricing_tier: z.enum(["free", "discount", "full"]).optional(),
      unfollow_signup_cost: z.number().int().min(0).max(1000).optional(),
      unfollow_event_cost: z.number().int().min(0).max(1000).optional(),
      x_bot_bearer_token: z.string().min(5).optional(),
    })
    .parse(await c.req.json());
    if (
      body.unlink_grace_hours == null &&
      body.follow_cache_days == null &&
      body.unfollow_pricing_tier == null &&
      body.unfollow_signup_cost == null &&
      body.unfollow_event_cost == null &&
      body.x_bot_bearer_token == null
    ) {
      throw new ApiError("BODY_REQUIRED", { message: "Tidak ada pengaturan yang diubah." });
    }
    const hours = body.unlink_grace_hours == null ? await unlinkGraceHours() : await setUnlinkGraceHours(body.unlink_grace_hours);
    const days = body.follow_cache_days == null ? await followCacheDays() : await setFollowCacheDays(body.follow_cache_days);
    const unfollowTier =
      body.unfollow_pricing_tier == null
        ? await getUnfollowPricingTier()
        : await setUnfollowPricingTier(body.unfollow_pricing_tier);
    const currentCosts = await getUnfollowCosts();
    const unfollowCosts =
      body.unfollow_signup_cost == null && body.unfollow_event_cost == null
        ? currentCosts
        : await setUnfollowCosts(body.unfollow_signup_cost ?? currentCosts.signupCost, body.unfollow_event_cost ?? currentCosts.eventCost);
    if (body.x_bot_bearer_token != null) {
      await setActiveBotToken(body.x_bot_bearer_token.trim());
    }
    return c.json({
      ok: true,
      unlink_grace_hours: hours,
      follow_cache_days: days,
      unfollow_pricing_tier: unfollowTier,
      signupCost: unfollowCosts.signupCost,
      eventCost: unfollowCosts.eventCost,
      has_x_bot_token: Boolean(await getActiveBotToken()),
    });
});

admin.post("/bot-token", async (c) => {
  const body = z.object({ token: z.string().min(10) }).parse(await c.req.json());
  await setActiveBotToken(body.token.trim());
  return c.json({ ok: true, message: "Token bot X berhasil diperbarui." });
});

admin.post("/x/sync-subscriptions", async (c) => {
  const result = await ensureBotActivitySubscriptions();
  return c.json(result);
});

admin.post("/x/sync-chat-keys", async (c) => {
  const result = await ensureBotChatKeys();
  return c.json(result);
});

admin.get("/trakteer/history", async (c) => {
  const rows = await listTrakteerHistory(25);
  return c.json({ ok: true, tips: rows });
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveTargetAccountId(input: {
  senderId?: string;
  accountId?: string;
}): Promise<string | null> {
  const accountQuery = input.accountId?.trim();
  if (accountQuery && UUID_REGEX.test(accountQuery)) {
    const [acc] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountQuery)).limit(1);
    if (acc) return acc.id;
  }

  const query = input.senderId?.trim();
  if (!query) return null;

  // 1. UUID: cek senders.id, accounts.id, atau submissions.id
  if (UUID_REGEX.test(query)) {
    const [s] = await db.select().from(senders).where(eq(senders.id, query)).limit(1);
    if (s) return (await ensureAccount(s)).account.id;

    const [acc] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, query)).limit(1);
    if (acc) return acc.id;

    const [sub] = await db.select({ senderId: submissions.senderId }).from(submissions).where(eq(submissions.id, query)).limit(1);
    if (sub) {
      const [subSender] = await db.select().from(senders).where(eq(senders.id, sub.senderId)).limit(1);
      if (subSender) return (await ensureAccount(subSender)).account.id;
    }
  }

  // 2. Kode bayar Trakteer (contoh: MF-XXXXXX)
  if (/^MF-[A-Z0-9]+$/i.test(query)) {
    const [pc] = await db
      .select({ accountId: payCodes.accountId })
      .from(payCodes)
      .where(eq(payCodes.code, query.toUpperCase()))
      .limit(1);
    if (pc) return pc.accountId;
  }

  // 3. Platform User ID (angka Twitter/Telegram di profil user: platformSubject)
  const [bySubject] = await db
    .select()
    .from(senders)
    .where(eq(senders.platformSubject, query))
    .limit(1);
  if (bySubject) return (await ensureAccount(bySubject)).account.id;

  // 4. Handle X / Telegram (@username atau username)
  const cleanHandle = query.replace(/^@/, "").toLowerCase();
  if (cleanHandle) {
    const [byHandle] = await db
      .select()
      .from(senders)
      .where(sql`lower(${senders.handle}) = ${cleanHandle}`)
      .limit(1);
    if (byHandle) return (await ensureAccount(byHandle)).account.id;
  }

  return null;
}

admin.post("/accounts/credit", async (c) => {
  const body = z
    .object({
      sender_id: z.string().trim().optional(),
      account_id: z.string().trim().optional(),
      delta: z.coerce.number().int({ message: "Delta harus berupa bilangan bulat." }),
    })
    .parse(await c.req.json().catch(() => ({})));

  const rawSender = body.sender_id?.trim();
  const rawAccount = body.account_id?.trim();
  if (!rawSender && !rawAccount) {
    throw new ApiError("BODY_REQUIRED", {
      field: "sender_id",
      message: "Isi identitas pengguna (User ID profil, handle @, atau UUID).",
    });
  }

  const accountId = await resolveTargetAccountId({
    senderId: rawSender,
    accountId: rawAccount,
  });

  if (!accountId) {
    throw new ApiError("AUTH_INVALID", {
      field: "sender_id",
      message: "Pengguna tidak ditemukan. Periksa User ID profil, handle @, atau UUID.",
    });
  }

  const [updated] = await db
    .update(accounts)
    .set({ credits: sql`GREATEST(0, ${accounts.credits} + ${body.delta})` })
    .where(eq(accounts.id, accountId))
    .returning();

  if (!updated) {
    throw new ApiError("AUTH_INVALID", {
      field: "sender_id",
      message: "Gagal memperbarui saldo kredit.",
    });
  }

  return c.json({ ok: true, account_id: updated.id, credits: updated.credits });
});

admin.get("/users/stats", async (c) => {
  const [totalAccountsRes] = await db.select({ val: count() }).from(accounts);
  const [totalSendersRes] = await db.select({ val: count() }).from(senders);
  const [totalCreditsRes] = await db
    .select({ val: sql<number>`coalesce(sum(${accounts.credits}), 0)` })
    .from(accounts);
  const [totalSubmissionsRes] = await db.select({ val: count() }).from(submissions);

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [activeUsersRes] = await db
    .select({
      val: sql<number>`count(distinct coalesce(${senders.accountId}, ${senders.id}))`,
    })
    .from(senders)
    .where(
      or(
        gte(senders.createdAt, sevenDaysAgo),
        inArray(
          senders.id,
          db
            .select({ senderId: submissions.senderId })
            .from(submissions)
            .where(gte(submissions.createdAt, sevenDaysAgo)),
        ),
      ),
    );

  const [unfollowSubsRes] = await db
    .select({
      val: sql<number>`count(distinct coalesce(${senders.accountId}, ${senders.id}))`,
    })
    .from(creatorNotificationSettings)
    .innerJoin(senders, eq(senders.id, creatorNotificationSettings.senderId))
    .where(ne(creatorNotificationSettings.channel, "none"));

  return c.json({
    ok: true,
    stats: {
      total_accounts: Number(totalAccountsRes?.val ?? 0),
      total_senders: Number(totalSendersRes?.val ?? 0),
      active_users_7d: Number(activeUsersRes?.val ?? 0),
      unfollow_subscribers: Number(unfollowSubsRes?.val ?? 0),
      circulating_credits: Number(totalCreditsRes?.val ?? 0),
      total_submissions: Number(totalSubmissionsRes?.val ?? 0),
    },
  });
});

admin.get("/users", async (c) => {
  const q = c.req.query("q")?.trim();
  const channel = c.req.query("channel")?.trim().toLowerCase();
  const unfollow = c.req.query("unfollow")?.trim().toLowerCase();
  const pagination = calculatePagination(
    0, // updated after total query
    Number(c.req.query("page") || 1),
    Number(c.req.query("limit") || 25),
  );
  const { page, limit, offset } = pagination;

  const conditions = [];

  if (q) {
    const isUuid = UUID_REGEX.test(q);
    const searchPattern = `%${q.replace(/^@/, "")}%`;

    const matchingSendersSubquery = db
      .select({ accountId: senders.accountId })
      .from(senders)
      .where(
        or(
          ilike(senders.handle, searchPattern),
          ilike(senders.displayName, searchPattern),
          eq(senders.platformSubject, q),
          isUuid ? eq(senders.id, q) : undefined,
        ),
      );

    if (isUuid) {
      conditions.push(or(eq(accounts.id, q), inArray(accounts.id, matchingSendersSubquery)));
    } else {
      conditions.push(inArray(accounts.id, matchingSendersSubquery));
    }
  }

  if (channel === "x") {
    const xSenders = db
      .select({ accountId: senders.accountId })
      .from(senders)
      .where(eq(senders.channel, "x"));
    conditions.push(inArray(accounts.id, xSenders));
  } else if (channel === "telegram") {
    const tgSenders = db
      .select({ accountId: senders.accountId })
      .from(senders)
      .where(eq(senders.channel, "telegram"));
    conditions.push(or(inArray(accounts.id, tgSenders), sql`${accounts.profileTelegramChatId} IS NOT NULL`));
  }

  if (unfollow === "subscribed") {
    const subscribedSenders = db
      .select({ accountId: senders.accountId })
      .from(senders)
      .innerJoin(creatorNotificationSettings, eq(creatorNotificationSettings.senderId, senders.id))
      .where(ne(creatorNotificationSettings.channel, "none"));
    conditions.push(inArray(accounts.id, subscribedSenders));
  } else if (unfollow === "unsubscribed") {
    const subscribedSenders = db
      .select({ accountId: senders.accountId })
      .from(senders)
      .innerJoin(creatorNotificationSettings, eq(creatorNotificationSettings.senderId, senders.id))
      .where(ne(creatorNotificationSettings.channel, "none"));
    conditions.push(sql`${accounts.id} NOT IN (${subscribedSenders})`);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRes] = await db
    .select({ val: count() })
    .from(accounts)
    .where(whereClause);
  const total = Number(totalRes?.val ?? 0);

  const accountRows = await db
    .select()
    .from(accounts)
    .where(whereClause)
    .orderBy(desc(accounts.createdAt))
    .limit(limit)
    .offset(offset);

  const accountIds = accountRows.map((a) => a.id);

  if (accountIds.length === 0) {
    return c.json({
      ok: true,
      users: [],
      total,
      page,
      limit,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    });
  }

  const senderRows = await db
    .select()
    .from(senders)
    .where(inArray(senders.accountId, accountIds))
    .orderBy(desc(senders.createdAt));

  const senderIds = senderRows.map((s) => s.id);

  const notifRows =
    senderIds.length > 0
      ? await db
          .select()
          .from(creatorNotificationSettings)
          .where(inArray(creatorNotificationSettings.senderId, senderIds))
      : [];
  const notifMap = new Map(notifRows.map((n) => [n.senderId, n]));

  const credRows =
    senderIds.length > 0
      ? await db
          .select({ senderId: senderXCredentials.senderId, xUsername: senderXCredentials.xUsername })
          .from(senderXCredentials)
          .where(inArray(senderXCredentials.senderId, senderIds))
      : [];
  const credMap = new Map(credRows.map((cr) => [cr.senderId, cr]));

  const subStats =
    senderIds.length > 0
      ? await db
          .select({
            senderId: submissions.senderId,
            count: count(),
            lastSubmission: sql<Date | null>`max(${submissions.createdAt})`,
          })
          .from(submissions)
          .where(inArray(submissions.senderId, senderIds))
          .groupBy(submissions.senderId)
      : [];
  const subMap = new Map(subStats.map((s) => [s.senderId, s]));

  const tipStats = await db
    .select({
      accountId: trakteerOrders.accountId,
      count: count(),
      totalCredits: sql<number>`coalesce(sum(${trakteerOrders.credits}), 0)`,
    })
    .from(trakteerOrders)
    .where(inArray(trakteerOrders.accountId, accountIds))
    .groupBy(trakteerOrders.accountId);
  const tipMap = new Map(tipStats.map((t) => [t.accountId, t]));

  const sendersByAccount = new Map<string, typeof senderRows>();
  for (const s of senderRows) {
    if (!s.accountId) continue;
    const list = sendersByAccount.get(s.accountId) || [];
    list.push(s);
    sendersByAccount.set(s.accountId, list);
  }

  const users = accountRows.map((acc) => {
    const userSenders = sendersByAccount.get(acc.id) || [];
    return formatUserCrmItem(
      acc,
      userSenders,
      notifMap,
      credMap,
      subMap,
      tipMap.get(acc.id),
    );
  });

  const finalPagination = calculatePagination(total, page, limit);

  return c.json({
    ok: true,
    users,
    total,
    page: finalPagination.page,
    limit: finalPagination.limit,
    total_pages: finalPagination.totalPages,
  });
});


admin.get("/events", async (c) => {
  const source = c.req.query("source");
  const status = c.req.query("status");
  const search = c.req.query("search");
  const limit = Number(c.req.query("limit") ?? 50);
  const offset = Number(c.req.query("offset") ?? 0);

  const res = await listWebhookEvents({ source, status, search, limit, offset });
  return c.json({ ok: true, ...res });
});

admin.get("/events/:id", async (c) => {
  const event = await getWebhookEventPayload(c.req.param("id"));
  if (!event) return c.json({ ok: false, message: "Event tidak ditemukan." }, 404);
  return c.json({ ok: true, event });
});

admin.post("/events/prune", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { days?: number };
  const days = Math.max(1, Math.min(365, Number(body.days ?? 30)));
  await pruneOldWebhookEvents(days);
  return c.json({ ok: true, message: `Event lebih lama dari ${days} hari berhasil dibersihkan.` });
});

admin.get("/api-usage", async (c) => {
  return c.json({ ok: true, ...(await apiUsageSummary()) });
});

export async function loadRules(baseId: string) {
  const rows = await db.select().from(filterRules).where(eq(filterRules.enabled, true));
  return rows
    .filter((r) => r.scope === "global" || r.baseId === baseId)
    .map((r) => ({ kind: r.kind, value: r.value }));
}

export { admin };
