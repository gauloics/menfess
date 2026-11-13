import { and, eq, gt } from "drizzle-orm";
import type { Context, Next } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { db } from "../db/index.js";
import { admins, senders, sessions } from "../db/schema.js";
import { ensureAccount } from "./accounts.js";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import { newToken, safeEqual, senderHash, sha256 } from "./crypto.js";
import { globalBotUsername, rememberProfileChat } from "./global-bot.js";
import { resolveTelegramInitData } from "./telegram.js";

const SESSION_DAYS = 14;

type AdminActor = { kind: "admin"; adminId: string };
type SenderActor = {
  kind: "sender";
  senderId: string;
  channel: "x" | "telegram";
  telegramBaseSlug?: string;
  telegramBotUsername?: string;
};
export type Actor = AdminActor | SenderActor;

function bearerToken(c: Context): string | null {
  const header = c.req.header("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    return header.slice(7).trim();
  }
  return null;
}

function senderSessionToken(c: Context): string | null {
  return bearerToken(c) ?? getCookie(c, env.sessionCookie) ?? null;
}

function adminSessionToken(c: Context): string | null {
  return bearerToken(c) ?? getCookie(c, env.adminSessionCookie) ?? null;
}

function cookieOpts() {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: env.cookieSecure,
    maxAge: SESSION_DAYS * 86400,
  };
}

export function attachSessionCookie(c: Context, token: string) {
  setCookie(c, env.sessionCookie, token, cookieOpts());
}

export function attachAdminSessionCookie(c: Context, token: string) {
  setCookie(c, env.adminSessionCookie, token, cookieOpts());
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, env.sessionCookie, { path: "/" });
}

export function clearAdminSessionCookie(c: Context) {
  deleteCookie(c, env.adminSessionCookie, { path: "/" });
}

export async function createSession(actor: Actor): Promise<string> {
  const token = newToken();
  await db.insert(sessions).values({
    id: crypto.randomUUID(),
    kind: actor.kind,
    tokenHash: sha256(token),
    adminId: actor.kind === "admin" ? actor.adminId : null,
    senderId: actor.kind === "sender" ? actor.senderId : null,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000),
  });
  return token;
}

async function loadSession(token: string) {
  const tokenHash = sha256(token);
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

export async function readAdminId(c: Context): Promise<string | null> {
  const token = adminSessionToken(c);
  if (!token) return null;
  const session = await loadSession(token);
  if (!session || session.kind !== "admin" || !session.adminId) return null;
  return session.adminId;
}

export async function requireAdmin(c: Context, next: Next) {
  const token = adminSessionToken(c);
  if (!token) throw new ApiError("AUTH_ADMIN");
  const session = await loadSession(token);
  if (!session || session.kind !== "admin" || !session.adminId) {
    throw new ApiError("AUTH_ADMIN");
  }
  c.set("actor", { kind: "admin", adminId: session.adminId } satisfies AdminActor);
  await next();
}

export async function requireSender(c: Context, next: Next) {
  const initData = c.req.header("x-telegram-init-data");
  if (initData) {
    const slugHint = c.req.header("x-menfess-base") || c.req.param("slug");
    const resolved = await resolveTelegramInitData(initData, slugHint);
    if (!resolved) throw new ApiError("AUTH_TELEGRAM_INVALID");
    const sender = await upsertSender("telegram", String(resolved.user.id), {
      displayName: resolved.user.firstName,
      handle: resolved.user.username,
      avatarUrl: resolved.user.photoUrl,
    });
    const { account } = await ensureAccount(sender);
    await rememberProfileChat(account.id, BigInt(resolved.user.id));
    c.set("actor", {
      kind: "sender",
      senderId: sender.id,
      channel: "telegram",
      telegramBaseSlug: resolved.base?.slug,
      telegramBotUsername: (await globalBotUsername()) ?? undefined,
    } satisfies SenderActor);
    await next();
    return;
  }
  const token = senderSessionToken(c);
  if (!token) throw new ApiError("AUTH_REQUIRED");
  const session = await loadSession(token);
  if (!session || session.kind !== "sender" || !session.senderId) {
    throw new ApiError("AUTH_INVALID");
  }
  const [sender] = await db.select().from(senders).where(eq(senders.id, session.senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");
  c.set("actor", {
    kind: "sender",
    senderId: sender.id,
    channel: sender.channel,
  } satisfies SenderActor);
  await next();
}

export async function bootstrapAdmin(): Promise<{ token: string; adminId: string }> {
  let [admin] = await db.select().from(admins).limit(1);
  if (!admin) {
    const id = crypto.randomUUID();
    const [created] = await db
      .insert(admins)
      .values({
        id,
        displayName: "Platform admin",
        xUserId: "bootstrap",
      })
      .returning();
    admin = created;
  }
  const token = await createSession({ kind: "admin", adminId: admin.id });
  return { token, adminId: admin.id };
}

export function assertBootstrapToken(token: string) {
  if (!safeEqual(token, env.adminBootstrapToken)) throw new ApiError("AUTH_ADMIN");
}

const loginHits = new Map<string, number[]>();

export function rateLimitAdminLogin(ip: string) {
  const now = Date.now();
  const windowMs = 15 * 60_000;
  const prev = (loginHits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (prev.length >= 8) throw new ApiError("RATE_LIMITED");
  prev.push(now);
  loginHits.set(ip, prev);
}

export async function upsertSender(
  channel: "x" | "telegram",
  subject: string,
  profile?: { displayName?: string; handle?: string; avatarUrl?: string | null; bio?: string | null },
) {
  const hash = senderHash(channel, subject);
  const [existing] = await db
    .select()
    .from(senders)
    .where(and(eq(senders.channel, channel), eq(senders.subjectHash, hash)))
    .limit(1);
  const patch = {
    platformSubject: subject,
    ...(profile
      ? {
          displayName: profile.displayName ?? null,
          handle: profile.handle ?? null,
          avatarUrl: profile.avatarUrl ?? null,
          bio: profile.bio ?? null,
        }
      : {}),
  };
  if (existing) {
    let row = existing;
    if (profile || !existing.platformSubject) {
      const [updated] = await db.update(senders).set(patch).where(eq(senders.id, existing.id)).returning();
      row = updated ?? existing;
    }
    const { sender } = await ensureAccount(row);
    return sender;
  }
  const id = crypto.randomUUID();
  const [created] = await db
    .insert(senders)
    .values({ id, channel, subjectHash: hash, ...patch })
    .returning();
  const { sender } = await ensureAccount(created);
  return sender;
}

declare module "hono" {
  interface ContextVariableMap {
    actor: Actor;
  }
}
