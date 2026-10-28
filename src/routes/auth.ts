import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { db } from "../db/index.js";
import { baseCredentials, bases, oauthStates, senderBaseBans, senders, sessions, submissions } from "../db/schema.js";
import { env } from "../env.js";
import {
  assertBootstrapToken,
  attachAdminSessionCookie,
  attachSessionCookie,
  bootstrapAdmin,
  clearAdminSessionCookie,
  clearSessionCookie,
  createSession,
  rateLimitAdminLogin,
  readAdminId,
  requireSender,
  upsertSender,
} from "../lib/auth.js";
import { isAllowlistedAdmin, saveAdminXTokens, upsertAllowlistedAdmin } from "../lib/admin-x.js";
import { saveBaseXAccount } from "../lib/base-x.js";
import { sha256 } from "../lib/crypto.js";
import { safeReturnTo } from "../lib/urls.js";
import { accountHasX, accountSenderIds, claimLinkCode, ensureAccount, issueLinkCode, linkXSenderToTelegram } from "../lib/accounts.js";
import { issuePayCode, payPublicConfig, claimForgottenTips } from "../lib/trakteer.js";
import { ApiError } from "../lib/errors.js";
import { ADMIN_SCOPES, authorizeUrl, exchangeCode, fetchXUser, newOAuthState, pkcePair } from "../lib/x-oauth.js";

const auth = new Hono();

auth.post("/admin/auth/login", async (c) => {
  rateLimitAdminLogin(c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local");
  const body = z.object({ bootstrap_token: z.string().min(1) }).parse(await c.req.json());
  assertBootstrapToken(body.bootstrap_token);
  const { token } = await bootstrapAdmin();
  attachAdminSessionCookie(c, token);
  return c.json({ ok: true, token, kind: "admin" });
});

auth.get("/auth/admin/x/start", async (c) => {
  const { verifier, challenge } = pkcePair();
  const state = newOAuthState();
  await db.insert(oauthStates).values({
    id: crypto.randomUUID(),
    purpose: "admin_login",
    state,
    codeVerifier: verifier,
    returnTo: "/admin",
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  return c.redirect(authorizeUrl({ state, challenge, scopes: ADMIN_SCOPES }), 302);
});

auth.get("/auth/x/start", async (c) => {
  const { verifier, challenge } = pkcePair();
  const state = newOAuthState();
  const returnTo = safeReturnTo(c.req.query("return_to"));
  await db.insert(oauthStates).values({
    id: crypto.randomUUID(),
    purpose: "sender_login",
    state,
    codeVerifier: verifier,
    returnTo,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  return c.redirect(authorizeUrl({ state, challenge }), 302);
});

auth.get("/auth/x/callback", async (c) => {
  if (c.req.query("error")) throw new ApiError("AUTH_X_DENIED");
  const code = c.req.query("code");
  const state = c.req.query("state");
  if (!code || !state) throw new ApiError("AUTH_X_DENIED");
  const [row] = await db
    .select()
    .from(oauthStates)
    .where(eq(oauthStates.state, state))
    .limit(1);
  if (!row || row.expiresAt <= new Date()) throw new ApiError("AUTH_X_DENIED");
  await db.delete(oauthStates).where(eq(oauthStates.id, row.id));
  const tokens = await exchangeCode(code, row.codeVerifier);
  const user = await fetchXUser(tokens.accessToken);

  if (row.purpose === "telegram_link" && row.senderId) {
    const xSender = await upsertSender("x", user.id, {
      displayName: user.name,
      handle: user.username,
      avatarUrl: user.avatarUrl,
    });
    await linkXSenderToTelegram(row.senderId, xSender.id);
    return c.redirect("/linked", 302);
  }

  if (row.purpose === "sender_login") {
    const sender = await upsertSender("x", user.id, {
      displayName: user.name,
      handle: user.username,
      avatarUrl: user.avatarUrl,
    });
    const token = await createSession({
      kind: "sender",
      senderId: sender.id,
      channel: "x",
    });
    attachSessionCookie(c, token);
    if (row.returnTo) return c.redirect(row.returnTo, 302);
    return c.json({ ok: true, token, kind: "sender" });
  }

  if (row.purpose === "admin_login") {
    if (!isAllowlistedAdmin(user.id)) {
      const q = new URLSearchParams({
        xid: user.id,
        name: user.name.slice(0, 80),
        handle: user.username,
      });
      return c.redirect(`/admin?${q}`, 302);
    }
    const admin = await upsertAllowlistedAdmin(user);
    await saveAdminXTokens({
      adminId: admin.id,
      profile: user,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    });
    const token = await createSession({ kind: "admin", adminId: admin.id });
    attachAdminSessionCookie(c, token);
    return c.redirect(row.returnTo || "/admin", 302);
  }

  const adminId = await readAdminId(c);
  if (!adminId) throw new ApiError("AUTH_ADMIN");

  if (row.purpose === "base_connect" && row.baseId) {
    await saveBaseXAccount({
      baseId: row.baseId,
      profile: user,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      fillIdentity: true,
    });
    return c.redirect(row.returnTo || "/admin", 302);
  }

  throw new ApiError("AUTH_X_DENIED");
});

auth.get("/me/submissions", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const [meRow] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(meRow!);
  const ids = await accountSenderIds(account.id);
  const baseSlug = c.req.query("base");
  const filter = baseSlug
    ? and(inArray(submissions.senderId, ids), eq(bases.slug, baseSlug))
    : inArray(submissions.senderId, ids);
  const rows = await db
    .select({
      id: submissions.id,
      body: submissions.body,
      status: submissions.status,
      errorCode: submissions.errorCode,
      createdAt: submissions.createdAt,
      xPostId: submissions.xPostId,
      slug: bases.slug,
      baseName: bases.name,
    })
    .from(submissions)
    .innerJoin(bases, eq(bases.id, submissions.baseId))
    .where(filter)
    .orderBy(desc(submissions.createdAt))
    .limit(30);
  return c.json({
    ok: true,
    submissions: rows.map((s) => ({
      id: s.id,
      body: s.body,
      status: s.status,
      code: s.errorCode,
      created_at: s.createdAt,
      x_post_id: s.xPostId,
      base: s.slug,
      base_name: s.baseName,
    })),
  });
});

auth.get("/me", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");
  const { account } = await ensureAccount(sender);
  const identities = await db.select().from(senders).where(eq(senders.accountId, account.id));
  const ids = identities.map((s) => s.id);
  const bans = await db
    .select({ slug: bases.slug })
    .from(senderBaseBans)
    .innerJoin(bases, eq(bases.id, senderBaseBans.baseId))
    .where(inArray(senderBaseBans.senderId, ids));
  return c.json({
    ok: true,
    channel: sender.channel,
    banned_at_platform: identities.some((s) => s.bannedAt),
    bases_banned: [...new Set(bans.map((b) => b.slug))],
    credits: account.credits,
    credit_cost: env.confessCreditCost,
    has_x: identities.some((s) => s.channel === "x"),
    needs_x_link: sender.channel === "telegram" && !identities.some((s) => s.channel === "x"),
    identities: identities.map((s) => ({
      channel: s.channel,
      handle: s.handle,
      name: s.displayName,
    })),
    profile: {
      name: sender.displayName,
      handle: sender.handle,
      avatar_url: sender.avatarUrl,
      id: sender.platformSubject,
    },
    pay: payPublicConfig(),
  });
});

auth.post("/me/pay-code", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(sender!);
  const code = await issuePayCode(account.id);
  const pay = payPublicConfig();
  return c.json({
    ok: true,
    code,
    expires_in_sec: 86400,
    page_url: pay.page_url,
    credits_per_unit: pay.credits_per_unit,
  });
});

const FORGOT_MSG =
  "Kredit yang tidak masuk karena lupa mengisi pesan dengan kode bukan tanggung jawab kami.";

auth.post("/me/pay-claim", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const body = z.object({ email: z.string().email().max(120) }).parse(await c.req.json());
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(sender!);
  const result = await claimForgottenTips(account.id, body.email);
  return c.json({
    ok: true,
    credited: result.credited,
    matched: result.matched,
    message:
      result.matched > 0
        ? `Kredit +${result.credited}.`
        : `Tidak ada donasi sukses tanpa kode untuk email itu (7 hari terakhir). Hanya transaksi login Trakteer yang mencentang email yang diproses. Klaim tanpa bukti kuat diabaikan. ${FORGOT_MSG}`,
  });
});

auth.post("/me/x-link/start", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  if (actor.channel !== "telegram") throw new ApiError("LINK_SAME");
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(sender!);
  if (await accountHasX(account.id)) return c.json({ ok: true, already: true });
  const { verifier, challenge } = pkcePair();
  const state = newOAuthState();
  await db.insert(oauthStates).values({
    id: crypto.randomUUID(),
    purpose: "telegram_link",
    state,
    codeVerifier: verifier,
    returnTo: "/linked",
    senderId: sender!.id,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  return c.json({ ok: true, authorize_url: authorizeUrl({ state, challenge }) });
});

auth.post("/me/link-code", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(sender!);
  const code = await issueLinkCode(account.id);
  return c.json({ ok: true, code, expires_in_sec: 600 });
});

auth.post("/me/link-claim", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const body = z.object({ code: z.string().min(4).max(12) }).parse(await c.req.json());
  await claimLinkCode(actor.senderId, body.code);
  return c.json({ ok: true });
});

auth.post("/auth/dev", async (c) => {
  if (!env.allowDevAuth) throw new ApiError("DEV_AUTH_DISABLED");
  const body = z
    .object({
      channel: z.enum(["x", "telegram"]),
      subject: z.string().min(1).max(64),
    })
    .parse(await c.req.json());
  const sender = await upsertSender(body.channel, body.subject);
  const token = await createSession({
    kind: "sender",
    senderId: sender.id,
    channel: sender.channel,
  });
  attachSessionCookie(c, token);
  return c.json({ ok: true, token, kind: "sender" });
});

auth.post("/auth/logout", async (c) => {
  const header = c.req.header("authorization");
  const fromHeader = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
  const token = fromHeader ?? getCookie(c, env.sessionCookie) ?? null;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

auth.post("/admin/auth/logout", async (c) => {
  const token = getCookie(c, env.adminSessionCookie) ?? null;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }
  clearAdminSessionCookie(c);
  return c.json({ ok: true });
});

export { auth };
