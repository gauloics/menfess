import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import {
  accounts,
  adminAuditLog,
  admins,
  baseCredentials,
  bases,
  filterRules,
  oauthStates,
  senderBaseBans,
  senders,
  submissions,
} from "../db/schema.js";
import { lookupBaseProfile } from "../lib/admin-x.js";
import { accountSenderIds, ensureAccount } from "../lib/accounts.js";
import { requireAdmin } from "../lib/auth.js";
import { assertXAccountFree, uniqueSlug } from "../lib/base-x.js";
import { canTransition, readyForActive } from "../lib/base-status.js";
import { ApiError } from "../lib/errors.js";
import { env } from "../env.js";
import { encryptSecret } from "../lib/crypto.js";
import { contentFilter } from "../lib/filter.js";
import { installBaseBot } from "../lib/telegram.js";
import { listTrakteerHistory } from "../lib/trakteer.js";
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
    telegram_status: cred?.telegramStatus ?? "missing",
    telegram_bot_username: base.telegramBotUsername,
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

admin.put("/bases/:id/telegram", async (c) => {
  const id = c.req.param("id");
  const body = z.object({ bot_token: z.string().min(20) }).parse(await c.req.json());
  const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const { me, secret } = await installBaseBot(base.slug, body.bot_token);
  await db
    .update(bases)
    .set({
      telegramBotUsername: me.username ?? null,
      telegramBotUserId: BigInt(me.id),
      updatedAt: new Date(),
    })
    .where(eq(bases.id, id));
  await db
    .update(baseCredentials)
    .set({
      telegramStatus: env.publicBaseUrl.startsWith("https://") ? "ok" : "ok",
      telegramBotTokenEnc: encryptSecret(body.bot_token),
      telegramWebhookSecret: secret,
      telegramConnectedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(baseCredentials.baseId, id));
  const [updated] = await db.select().from(bases).where(eq(bases.id, id)).limit(1);
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, id)).limit(1);
  return c.json({ ok: true, base: publicish(updated!, cred) });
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
  const body = z.object({ sender_id: z.string().uuid(), reason: z.string().optional() }).parse(await c.req.json());
  const [target] = await db.select().from(senders).where(eq(senders.id, body.sender_id)).limit(1);
  const ids = target ? await accountSenderIds((await ensureAccount(target)).account.id) : [body.sender_id];
  await db
    .update(senders)
    .set({ bannedAt: new Date(), banReason: body.reason })
    .where(inArray(senders.id, ids));
  return c.json({ ok: true });
});

admin.get("/trakteer/history", async (c) => {
  const rows = await listTrakteerHistory(30);
  return c.json({ ok: true, tips: rows });
});

admin.post("/accounts/credit", async (c) => {
  const body = z
    .object({
      sender_id: z.string().uuid().optional(),
      account_id: z.string().uuid().optional(),
      delta: z.number().int(),
    })
    .parse(await c.req.json());
  let accountId = body.account_id;
  if (!accountId && body.sender_id) {
    const [s] = await db.select().from(senders).where(eq(senders.id, body.sender_id)).limit(1);
    if (!s) throw new ApiError("AUTH_INVALID");
    accountId = (await ensureAccount(s)).account.id;
  }
  if (!accountId) throw new ApiError("AUTH_REQUIRED");
  const [updated] = await db
    .update(accounts)
    .set({ credits: sql`GREATEST(0, ${accounts.credits} + ${body.delta})` })
    .where(eq(accounts.id, accountId))
    .returning();
  if (!updated) throw new ApiError("AUTH_INVALID");
  return c.json({ ok: true, account_id: updated.id, credits: updated.credits });
});

export async function loadRules(baseId: string) {
  const rows = await db.select().from(filterRules).where(eq(filterRules.enabled, true));
  return rows
    .filter((r) => r.scope === "global" || r.baseId === baseId)
    .map((r) => ({ kind: r.kind, value: r.value }));
}

export { admin };
