import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { db } from "../db/index.js";
import { bases, oauthStates, senderBaseBans, senders, sessions, submissions } from "../db/schema.js";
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
import { saveSenderXTokens } from "../lib/sender-x.js";
import { sha256 } from "../lib/crypto.js";
import { safeReturnTo } from "../lib/urls.js";
import { accountAlreadyLinked, accountHasX, accountSenderIds, claimLinkCode, ensureAccount, issueLinkCode, linkXSenderToTelegram } from "../lib/accounts.js";
import { issuePayCode, payPublicConfig, claimForgottenTips } from "../lib/trakteer.js";
import { ApiError } from "../lib/errors.js";
import {
  cancelDetach,
  pendingDetach,
  scheduleDetach,
  assertLinkOpen,
  unlinkGraceHours,
  requestInstantDetach,
  approveInstantDetach,
  cancelInstantDetach,
  pendingInstantDetach,
} from "../lib/detach.js";
import { finishXLoginMessage, sendXLoginButton } from "../lib/telegram.js";
import { globalBotLink, globalBotUsername } from "../lib/global-bot.js";
import { ADMIN_SCOPES, authorizeUrl, exchangeCode, fetchXUser, newOAuthState, pkcePair } from "../lib/x-oauth.js";

const auth = new Hono();
async function notifyTelegramLink(
  _baseId: string | null,
  platformSubject: string | null | undefined,
  messageId: number | null,
  already: boolean,
) {
  const chatId = Number(platformSubject);
  if (!env.globalBotToken || !Number.isFinite(chatId) || chatId <= 0) return;
  const text = already
    ? "Akun X sudah tertaut. Tidak perlu menautkan lagi. Kirim menfess lewat form."
    : "Akun X berhasil ditautkan. Kirim menfess lewat form.";
  try {
    await finishXLoginMessage(env.globalBotToken, chatId, messageId, text);
  } catch (err) {
    console.error("x link notify", err);
  }
}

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

function authDeniedHtml(opts: {
  title?: string;
  message?: string;
  returnUrl?: string;
  retryUrl?: string | null;
}) {
  const title = opts.title || "Login X Dibatalkan";
  const message = opts.message || "Otorisasi akun X dibatalkan atau ditolak. Akun Anda belum terhubung.";
  const returnUrl = opts.returnUrl || "/";
  const retryUrl = opts.retryUrl || null;
  const esc = (s: string) =>
    String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

  return `<!doctype html>
<html lang="id">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)} · Menfess</title>
    <link rel="stylesheet" href="/app.css" />
  </head>
  <body>
    <main class="wrap">
      <div class="card" style="margin-top: 2rem; padding: 2.2rem 1.5rem; text-align: center;">
        <div style="font-size: 2.4rem; margin-bottom: 0.6rem;">🔒</div>
        <h1 style="font-size: 1.5rem; margin-bottom: 0.5rem;">${esc(title)}</h1>
        <p class="sub" style="margin-bottom: 1.5rem; line-height: 1.5;">
          ${esc(message)}
        </p>
        <div class="row" style="justify-content: center; gap: 0.75rem;">
          ${retryUrl ? `<a class="btn" href="${esc(retryUrl)}">Coba Masuk Lagi</a>` : ""}
          <a class="ghost btn" href="${esc(returnUrl)}">Kembali</a>
        </div>
        <p class="meta" style="margin-top: 1.5rem; font-size: 0.8rem;">
          Jika Anda membuka otorisasi ini dari aplikasi Telegram, Anda dapat menutup halaman ini dan kembali ke Telegram.
        </p>
      </div>
    </main>
  </body>
</html>`;
}

auth.get("/auth/x/callback", async (c) => {
  const errorParam = c.req.query("error");
  const code = c.req.query("code");
  const state = c.req.query("state");

  let row: typeof oauthStates.$inferSelect | undefined;
  if (state) {
    const [found] = await db
      .select()
      .from(oauthStates)
      .where(eq(oauthStates.state, state))
      .limit(1);
    if (found) {
      row = found;
      await db.delete(oauthStates).where(eq(oauthStates.id, found.id));
    }
  }

  const returnUrl = row?.returnTo || (row?.purpose === "admin_login" || row?.purpose === "base_connect" ? "/admin" : "/dashboard");
  let retryUrl: string | null = null;
  if (row?.purpose === "sender_login") {
    retryUrl = `/v1/auth/x/start?return_to=${encodeURIComponent(returnUrl)}`;
  } else if (row?.purpose === "admin_login") {
    retryUrl = `/v1/auth/admin/x/start?return_to=${encodeURIComponent(returnUrl)}`;
  } else if (row?.purpose === "base_connect" && row.baseId) {
    retryUrl = `/v1/admin/bases/${row.baseId}/x/connect/start`;
  } else if (row?.purpose === "telegram_link") {
    retryUrl = null;
  } else {
    retryUrl = `/v1/auth/x/start?return_to=${encodeURIComponent(returnUrl)}`;
  }

  if (errorParam) {
    return c.html(
      authDeniedHtml({
        title: "Login X Dibatalkan",
        message: "Otorisasi akun X dibatalkan atau ditolak. Akun Anda belum terhubung.",
        returnUrl,
        retryUrl,
      }),
      403,
    );
  }

  if (!code || !state) {
    return c.html(
      authDeniedHtml({
        title: "Otorisasi Tidak Lengkap",
        message: "Parameter otorisasi dari X tidak lengkap. Silakan coba masuk kembali.",
        returnUrl,
        retryUrl,
      }),
      400,
    );
  }

  if (!row || row.expiresAt <= new Date()) {
    return c.html(
      authDeniedHtml({
        title: "Sesi Kedaluwarsa",
        message: "Sesi login telah kedaluwarsa atau sudah digunakan. Silakan coba masuk kembali.",
        returnUrl: "/",
        retryUrl: "/v1/auth/x/start",
      }),
      400,
    );
  }

  let tokens;
  let user;
  try {
    tokens = await exchangeCode(code, row.codeVerifier);
    user = await fetchXUser(tokens.accessToken);
  } catch (err) {
    console.error("X OAuth exchange error:", err);
    return c.html(
      authDeniedHtml({
        title: "Gagal Menghubungkan X",
        message: "Terjadi kesalahan saat memvalidasi token dari X. Silakan coba beberapa saat lagi.",
        returnUrl,
        retryUrl,
      }),
      403,
    );
  }

  if (row.purpose === "telegram_link" && row.senderId) {
    const [telegramSender] = await db.select().from(senders).where(eq(senders.id, row.senderId)).limit(1);
    const tgAccount = telegramSender ? await ensureAccount(telegramSender) : null;
    const already = tgAccount ? await accountHasX(tgAccount.account.id) : false;
    let targetXSenderId: string | null = null;
    if (!already) {
      const xSender = await upsertSender("x", user.id, {
        displayName: user.name,
        handle: user.username,
        avatarUrl: user.avatarUrl,
        bio: user.description,
      });
      await linkXSenderToTelegram(row.senderId, xSender.id);
      targetXSenderId = xSender.id;
    } else if (tgAccount) {
      const [existingX] = await db
        .select({ id: senders.id })
        .from(senders)
        .where(and(eq(senders.accountId, tgAccount.account.id), eq(senders.channel, "x")))
        .limit(1);
      if (existingX) targetXSenderId = existingX.id;
    }
    if (targetXSenderId) {
      await saveSenderXTokens({
        senderId: targetXSenderId,
        xUserId: user.id,
        xUsername: user.username,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
      });
    }
    await notifyTelegramLink(row.baseId, telegramSender?.platformSubject, row.telegramMessageId, already);
    return c.redirect(row.returnTo || "/linked", 302);
  }

  if (row.purpose === "detach_confirm" && row.senderId) {
    const [telegramSender] = await db.select().from(senders).where(eq(senders.id, row.senderId)).limit(1);
    if (!telegramSender?.accountId) {
      return c.html(
        authDeniedHtml({
          title: "Gagal Melepaskan Akun",
          message: "Akun pengirim tidak valid.",
          returnUrl,
          retryUrl,
        }),
        400,
      );
    }
    const [linkedX] = await db
      .select()
      .from(senders)
      .where(and(eq(senders.accountId, telegramSender.accountId), eq(senders.channel, "x")))
      .limit(1);

    if (!linkedX || linkedX.platformSubject !== user.id) {
      return c.html(
        authDeniedHtml({
          title: "Verifikasi Gagal",
          message: `Akun X yang login (@${user.username}) tidak cocok dengan akun X yang sedang tertaut (@${linkedX?.handle || "akun tertaut"}). Konfirmasi harus dari akun yang bersangkutan.`,
          returnUrl,
          retryUrl,
        }),
        403,
      );
    }

    const pendingReq = await pendingInstantDetach(telegramSender.accountId);
    if (pendingReq) {
      await approveInstantDetach(pendingReq.id);
    }

    return c.redirect(row.returnTo || "/profil", 302);
  }

  if (row.purpose === "sender_login") {
    const sender = await upsertSender("x", user.id, {
      displayName: user.name,
      handle: user.username,
      avatarUrl: user.avatarUrl,
      bio: user.description,
    });
    await saveSenderXTokens({
      senderId: sender.id,
      xUserId: user.id,
      xUsername: user.username,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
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

  return c.html(
    authDeniedHtml({
      title: "Login Gagal",
      message: "Tujuan autentikasi tidak valid.",
      returnUrl: "/",
      retryUrl: "/v1/auth/x/start",
    }),
    400,
  );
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
      autoPublish: bases.autoPublish,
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
      auto_publish: s.autoPublish,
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
  const detach = await detachView(account.id);
  const xSender = identities.find((s) => s.channel === "x");
  const xIsTruth = Boolean(xSender) && detach?.channel !== "x";
  return c.json({
    ok: true,
    channel: sender.channel,
    banned_at_platform: identities.some((s) => s.bannedAt),
    bases_banned: [...new Set(bans.map((b) => b.slug))],
    credits: account.credits,
    points: account.points ?? 0,
    credit_cost: env.confessCreditCost,
    has_x: identities.some((s) => s.channel === "x"),
    needs_x_link: sender.channel === "telegram" && !identities.some((s) => s.channel === "x"),
    identities: identities.map((s) => ({
      channel: s.channel,
      handle: s.handle,
      name: s.displayName,
      avatar_url: s.avatarUrl,
      bio: s.bio,
    })),
    profile: {
      name: sender.displayName,
      handle: sender.handle,
      avatar_url: xIsTruth && xSender?.avatarUrl ? xSender.avatarUrl : sender.avatarUrl,
      bio: xIsTruth && xSender ? xSender.bio : sender.bio,
      id: sender.platformSubject,
    },
    pay: payPublicConfig(),
    unlink_grace_hours: await unlinkGraceHours(),
    detach,
    instant_detach: await instantDetachView(account.id),
    // [TEMPORARY_ADMIN_GATE] Expose is_admin flag for gated Studio tools
    is_admin: identities.some((s) => s.channel === "x" && Boolean(s.platformSubject) && isAllowlistedAdmin(s.platformSubject!)),
    telegram_linked: Boolean(account.profileTelegramChatId),
    telegram_bot_url: globalBotLink(),
  });
});

async function instantDetachView(accountId: string) {
  const row = await pendingInstantDetach(accountId);
  if (!row) return null;
  return {
    id: row.id,
    target_channel: row.targetChannel,
    expires_at: row.expiresAt,
  };
}

async function detachView(accountId: string) {
  const row = await pendingDetach(accountId);
  if (!row) return null;
  return {
    channel: row.channel,
    execute_at: row.executeAt,
    grace_hours: await unlinkGraceHours(),
  };
}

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
  await assertLinkOpen(account.id);
  if (await accountHasX(account.id)) return c.json({ ok: true, already: true });

  const body = (await c.req.json().catch(() => ({}))) as { base?: string };
  const baseSlug = body.base || actor.telegramBaseSlug;
  let baseId: string | null = null;
  if (baseSlug) {
    const [found] = await db.select({ id: bases.id }).from(bases).where(eq(bases.slug, baseSlug)).limit(1);
    baseId = found?.id ?? null;
  }

  const { verifier, challenge } = pkcePair();
  const state = newOAuthState();
  const stateId = crypto.randomUUID();
  const botUsername = await globalBotUsername();
  const returnTo = botUsername ? `/linked?bot=${encodeURIComponent(botUsername)}` : "/linked";
  await db.insert(oauthStates).values({
    id: stateId,
    purpose: "telegram_link",
    state,
    codeVerifier: verifier,
    returnTo,
    baseId,
    senderId: sender!.id,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  const authorize = authorizeUrl({ state, challenge });
  let sentToChat = false;
  const chatId = Number(sender!.platformSubject);
  if (env.globalBotToken && Number.isFinite(chatId) && chatId > 0) {
    try {
      const messageId = await sendXLoginButton(env.globalBotToken, chatId, authorize);
      await db.update(oauthStates).set({ telegramMessageId: messageId }).where(eq(oauthStates.id, stateId));
      sentToChat = true;
    } catch (err) {
      console.error("x link bot button", err);
    }
  }
  return c.json({ ok: true, authorize_url: authorize, sent_to_chat: sentToChat });
});

auth.post("/me/link-code", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  const { account } = await ensureAccount(sender!);
  await assertLinkOpen(account.id);
  if (await accountAlreadyLinked(account.id)) throw new ApiError("LINK_SAME");
  const code = await issueLinkCode(account.id);
  return c.json({ ok: true, code, expires_in_sec: 600 });
});

auth.post("/me/detach", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const result = await scheduleDetach(actor.senderId);
  return c.json({ ok: true, ...result });
});

auth.post("/me/detach/cancel", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  await cancelDetach(actor.senderId);
  return c.json({ ok: true });
});

auth.post("/me/detach/instant", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const result = await requestInstantDetach(actor.senderId);

  if (result.target_channel === "x") {
    const pkce = pkcePair();
    const state = newOAuthState();
    await db.insert(oauthStates).values({
      id: crypto.randomUUID(),
      purpose: "detach_confirm",
      state,
      codeVerifier: pkce.verifier,
      returnTo: "/profil",
      senderId: actor.senderId,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    });
    const url = authorizeUrl({
      state,
      challenge: pkce.challenge,
      scopes: ADMIN_SCOPES,
      forceLogin: true,
    });
    return c.json({ ok: true, ...result, authorize_url: url });
  }

  return c.json({ ok: true, ...result });
});

auth.post("/me/detach/instant/cancel", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  await cancelInstantDetach(actor.senderId);
  return c.json({ ok: true });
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
