import { createHash, randomBytes } from "node:crypto";
import { env } from "../env.js";
import { postCreateMicros, recordApiUsage, X_PRICE_MICROS } from "./api-usage.js";
import { ApiError } from "./errors.js";

const AUTHORIZE = "https://x.com/i/oauth2/authorize";
const TOKEN = "https://api.x.com/2/oauth2/token";
const ME = "https://api.x.com/2/users/me";

/** follows.read is required so GET /2/users/:id returns connection_status for the Studio sender. */
export const SENDER_SCOPES = "users.read tweet.read follows.read offline.access";
export const ADMIN_SCOPES = "users.read tweet.read offline.access";
export const BASE_SCOPES = "tweet.read tweet.write users.read offline.access";

export type XProfile = {
  id: string;
  username: string;
  name: string;
  description: string;
  avatarUrl: string | null;
};

export function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function newOAuthState() {
  return randomBytes(24).toString("base64url");
}

export function authorizeUrl(input: {
  state: string;
  challenge: string;
  scopes?: string;
  forceLogin?: boolean;
}) {
  if (!env.xClientId) throw new ApiError("X_OAUTH_NOT_CONFIGURED");
  const url = new URL(AUTHORIZE);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.xClientId);
  url.searchParams.set("redirect_uri", env.xRedirectUri);
  url.searchParams.set("scope", input.scopes ?? SENDER_SCOPES);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (input.forceLogin) url.searchParams.set("force_login", "true");
  return url.toString();
}

export async function exchangeCode(code: string, verifier: string) {
  if (!env.xClientId || !env.xClientSecret) throw new ApiError("X_OAUTH_NOT_CONFIGURED");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: env.xRedirectUri,
    code_verifier: verifier,
    client_id: env.xClientId,
  });
  const basic = Buffer.from(`${env.xClientId}:${env.xClientSecret}`).toString("base64");
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  await recordApiUsage({ provider: "x", operation: "x.oauth.token", source: "Login", units: 1, httpStatus: res.status, detail: "authorization_code" });
  if (!res.ok) throw new ApiError("AUTH_X_DENIED");
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!json.access_token) throw new ApiError("AUTH_X_DENIED");
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? null,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 7200) * 1000),
  };
}

export async function fetchXUser(accessToken: string): Promise<XProfile> {
  const res = await fetch(`${ME}?user.fields=username,name,description,profile_image_url`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await recordApiUsage({
    provider: "x",
    operation: "x.users.read",
    source: "Login",
    units: res.ok ? 1 : 0,
    unitMicros: X_PRICE_MICROS.userRead,
    httpStatus: res.status,
    detail: "users/me",
  });
  if (!res.ok) throw new ApiError("AUTH_X_DENIED");
  const json = (await res.json()) as {
    data?: {
      id: string;
      username?: string;
      name?: string;
      description?: string;
      profile_image_url?: string;
    };
  };
  if (!json.data?.id) throw new ApiError("AUTH_X_DENIED");
  return {
    id: json.data.id,
    username: (json.data.username ?? "").toLowerCase(),
    name: json.data.name?.trim() || json.data.username || "Base",
    description: (json.data.description ?? "").slice(0, 160),
    avatarUrl: json.data.profile_image_url?.replace("_normal", "_bigger") ?? null,
  };
}

export async function fetchXUserByUsername(accessToken: string, username: string): Promise<XProfile> {
  const handle = username.replace(/^@/, "").trim();
  const res = await fetch(
    `https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}?user.fields=username,name,description,profile_image_url`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  await recordApiUsage({
    provider: "x",
    operation: "x.users.read",
    source: "Buat base",
    units: res.ok ? 1 : 0,
    unitMicros: X_PRICE_MICROS.userRead,
    httpStatus: res.status,
    detail: "users/by/username",
  });
  if (res.status === 404) throw new ApiError("BASE_X_UNKNOWN");
  if (!res.ok) throw new ApiError("UNAVAILABLE");
  const json = (await res.json()) as {
    data?: {
      id: string;
      username?: string;
      name?: string;
      description?: string;
      profile_image_url?: string;
    };
  };
  if (!json.data?.id) throw new ApiError("BASE_X_UNKNOWN");
  return {
    id: json.data.id,
    username: (json.data.username ?? handle).toLowerCase(),
    name: json.data.name?.trim() || json.data.username || handle,
    description: (json.data.description ?? "").slice(0, 160),
    avatarUrl: json.data.profile_image_url?.replace("_normal", "_bigger") ?? null,
  };
}

export function slugFromUsername(username: string) {
  const slug = username.toLowerCase().replace(/_/g, "-").replace(/[^a-z0-9-]/g, "");
  return slug || `base-${crypto.randomUUID().slice(0, 8)}`;
}

function basicAuth() {
  return `Basic ${Buffer.from(`${env.xClientId}:${env.xClientSecret}`).toString("base64")}`;
}

export async function refreshAccessToken(refreshToken: string, source = "Refresh token") {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: env.xClientId,
  });
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  await recordApiUsage({ provider: "x", operation: "x.oauth.token", source, units: 1, httpStatus: res.status, detail: "refresh_token" });
  if (!res.ok) throw new ApiError("AUTH_X_DENIED");
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!json.access_token) throw new ApiError("AUTH_X_DENIED");
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? refreshToken,
    expiresAt: new Date(Date.now() + (json.expires_in ?? 7200) * 1000),
  };
}

export async function deleteTweet(accessToken: string, postId: string) {
  const res = await fetch(`https://api.x.com/2/tweets/${postId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await recordApiUsage({ provider: "x", operation: "x.posts.delete", source: "Admin", units: 1, httpStatus: res.status, detail: "tweets/delete" });
  return res.ok || res.status === 404;
}

export async function postTweet(accessToken: string, text: string) {
  const res = await fetch("https://api.x.com/2/tweets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: { id?: string };
    title?: string;
    detail?: string;
    status?: number;
  };
  await recordApiUsage({
    provider: "x",
    operation: "x.posts.create",
    source: "Posting base",
    units: res.ok ? 1 : 0,
    unitMicros: postCreateMicros(text),
    httpStatus: res.status,
    detail: /https?:\/\//i.test(text) ? "posting berisi tautan" : "posting",
  });
  return { ok: res.ok, status: res.status, id: json.data?.id ?? null, error: json.detail || json.title || null };
}
