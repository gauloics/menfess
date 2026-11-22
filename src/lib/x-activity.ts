import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { bases, platformSettings } from "../db/schema.js";
import { env } from "../env.js";
import { recordApiUsage } from "./api-usage.js";

const WEBHOOK_KEY = "x_activity_webhook_id";
const triedAt = new Map<string, number>();
let bearerCache: { token: string; exp: number } | null = null;

type BaseRow = typeof bases.$inferSelect;

async function appBearer() {
  if (env.xAppBearer) return env.xAppBearer;
  if (bearerCache && bearerCache.exp > Date.now() + 60_000) return bearerCache.token;
  if (!env.xClientId || !env.xClientSecret) return null;
  const basic = Buffer.from(`${env.xClientId}:${env.xClientSecret}`).toString("base64");
  const res = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  await recordApiUsage({
    provider: "x",
    operation: "x.oauth.token",
    source: "Token aplikasi",
    units: 1,
    httpStatus: res.status,
    detail: "client_credentials",
  });
  if (!res.ok || !json.access_token) {
    console.error("x app bearer", res.status);
    return null;
  }
  bearerCache = { token: json.access_token, exp: Date.now() + (json.expires_in ?? 7200) * 1000 };
  return json.access_token;
}

function webhookUrl() {
  if (!env.publicBaseUrl.startsWith("https://")) return null;
  return `${env.publicBaseUrl.replace(/\/$/, "")}/v1/x/activity`;
}

async function savedWebhookId() {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, WEBHOOK_KEY)).limit(1);
  return row?.value ?? null;
}

async function rememberWebhook(id: string) {
  await db
    .insert(platformSettings)
    .values({ key: WEBHOOK_KEY, value: id })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: id } });
}

async function xFetch(token: string, path: string, init?: RequestInit) {
  const res = await fetch(`https://api.x.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const method = (init?.method ?? "GET").toUpperCase();
  const bare = path.split("?")[0] ?? path;
  const operation = bare.startsWith("/2/webhooks")
    ? "x.webhooks"
    : bare.includes("/activity/subscriptions")
      ? "x.activity.manage"
      : "x.other";
  const source = operation === "x.webhooks" ? "Kelola webhook" : operation === "x.activity.manage" ? "Langganan aktivitas" : "API X";
  await recordApiUsage({
    provider: "x",
    operation,
    source,
    units: 1,
    httpStatus: res.status,
    detail: `${method} ${bare}`,
  });
  return res;
}

async function ensureWebhook(token: string) {
  const url = webhookUrl();
  if (!url) return null;
  const saved = await savedWebhookId();
  if (saved) return saved;
  const listed = await xFetch(token, "/2/webhooks");
  const listJson = (await listed.json().catch(() => ({}))) as { data?: { id?: string; url?: string }[] };
  const existing = Array.isArray(listJson.data) ? listJson.data.find((row) => row.url === url) : undefined;
  if (existing?.id) {
    await rememberWebhook(existing.id);
    return existing.id;
  }
  const created = await xFetch(token, "/2/webhooks", { method: "POST", body: JSON.stringify({ url }) });
  const createdJson = (await created.json().catch(() => ({}))) as { data?: { id?: string } };
  if (!created.ok || !createdJson.data?.id) {
    console.error("x webhook", created.status);
    return null;
  }
  await rememberWebhook(createdJson.data.id);
  return createdJson.data.id;
}

type Subscription = { subscription_id?: string; event_type?: string; filter?: { user_id?: string } };

function subscriptionRows(json: unknown): Subscription[] {
  if (!json || typeof json !== "object") return [];
  const data = (json as { data?: unknown }).data;
  if (Array.isArray(data)) return data as Subscription[];
  if (data && typeof data === "object" && Array.isArray((data as { subscriptions?: unknown }).subscriptions)) {
    return (data as { subscriptions: Subscription[] }).subscriptions;
  }
  return [];
}

async function findSubscription(token: string, userId: string, eventType = "post.create") {
  const res = await xFetch(token, `/2/activity/subscriptions?user_id=${encodeURIComponent(userId)}&max_results=100`);
  const json = await res.json().catch(() => ({}));
  return (
    subscriptionRows(json).find((row) => row.event_type === eventType && row.filter?.user_id === userId)
      ?.subscription_id ?? null
  );
}

async function createSubscription(token: string, userId: string, webhookId: string) {
  const res = await xFetch(token, "/2/activity/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      event_type: "post.create",
      filter: { user_id: userId },
      webhook_id: webhookId,
      tag: "manual-post",
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: { subscription?: { subscription_id?: string } } };
  if (res.ok && json.data?.subscription?.subscription_id) return json.data.subscription.subscription_id;
  if (res.status === 409 || res.status === 400) return findSubscription(token, userId);
  console.error("xaa subscribe", res.status);
  return null;
}

export async function ensurePostSubscription(base: BaseRow) {
  if (!base.xUserId || base.activitySubscriptionId) return;
  const last = triedAt.get(base.id) ?? 0;
  if (Date.now() - last < 300_000) return;
  triedAt.set(base.id, Date.now());
  const bearer = await appBearer();
  if (!bearer) return;
  const webhookId = await ensureWebhook(bearer);
  if (!webhookId) return;
  let subscriptionId = await createSubscription(bearer, base.xUserId, webhookId);
  if (!subscriptionId) {
    const { liveAccess } = await import("../worker.js");
    const userToken = await liveAccess(base.id);
    if (userToken) subscriptionId = await createSubscription(userToken, base.xUserId, webhookId);
  }
  if (!subscriptionId) return;
  await db.update(bases).set({ activitySubscriptionId: subscriptionId, updatedAt: new Date() }).where(eq(bases.id, base.id));
}

function unfollowKey(xUserId: string) {
  return `unfollow_sub:${xUserId}`;
}

export async function unfollowSubscriptionId(xUserId: string) {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, unfollowKey(xUserId))).limit(1);
  return row?.value ?? null;
}

async function createUnfollowSubscription(token: string, userId: string, webhookId: string) {
  const res = await xFetch(token, "/2/activity/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      event_type: "follow.unfollow",
      filter: { user_id: userId, direction: "inbound" },
      webhook_id: webhookId,
      tag: "analytics-unfollow",
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: { subscription?: { subscription_id?: string } };
    title?: string;
    detail?: string;
  };
  if (res.ok && json.data?.subscription?.subscription_id) return { id: json.data.subscription.subscription_id, error: null };
  if (res.status === 409 || res.status === 400) {
    const existing = await findSubscription(token, userId, "follow.unfollow");
    if (existing) return { id: existing, error: null };
  }
  console.error("xaa unfollow", res.status);
  return { id: null, error: json.detail || json.title || `X menolak langganan (${res.status}).` };
}

export async function subscribeUnfollow(input: { xUserId: string; userToken: string | null }) {
  const saved = await unfollowSubscriptionId(input.xUserId);
  if (saved) return { ok: true as const, subscriptionId: saved, already: true };
  const bearer = await appBearer();
  if (!bearer) {
    return { ok: false as const, message: "Bearer aplikasi belum ada. Isi X_APP_BEARER atau periksa client id dan secret." };
  }
  const webhookId = await ensureWebhook(bearer);
  if (!webhookId) {
    return { ok: false as const, message: "Webhook X belum terdaftar. Pastikan URL publik https bisa menjawab CRC." };
  }
  let created = input.userToken ? await createUnfollowSubscription(input.userToken, input.xUserId, webhookId) : { id: null, error: null };
  if (!created.id) created = await createUnfollowSubscription(bearer, input.xUserId, webhookId);
  if (!created.id) return { ok: false as const, message: created.error || "Langganan unfollow gagal." };
  await db
    .insert(platformSettings)
    .values({ key: unfollowKey(input.xUserId), value: created.id })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: created.id } });
  return { ok: true as const, subscriptionId: created.id, already: false };
}

export async function unsubscribeUnfollow(xUserId: string) {
  const subscriptionId = await unfollowSubscriptionId(xUserId);
  if (!subscriptionId) return { ok: true as const };
  const bearer = await appBearer();
  if (bearer) {
    const res = await xFetch(bearer, `/2/activity/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      console.error("xaa unfollow delete", res.status);
    }
  }
  await db.delete(platformSettings).where(eq(platformSettings.key, unfollowKey(xUserId)));
  return { ok: true as const };
}

function botChatKey(xBotUserId: string) {
  return `bot_chat_sub:${xBotUserId}`;
}

function botDmKey(xBotUserId: string) {
  return `bot_dm_sub:${xBotUserId}`;
}

export async function botChatSubscriptionId(xBotUserId: string) {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, botChatKey(xBotUserId))).limit(1);
  return row?.value ?? null;
}

export async function botDmSubscriptionId(xBotUserId: string) {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, botDmKey(xBotUserId))).limit(1);
  return row?.value ?? null;
}

export async function createBotChatSubscription(token: string, botUserId: string, webhookId: string) {
  const res = await xFetch(token, "/2/activity/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      event_type: "chat.received",
      filter: {
        user_id: botUserId,
        qualifiers: { conversation_type: "direct" },
      },
      webhook_id: webhookId,
      tag: "bot-chat-received",
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: { subscription?: { subscription_id?: string } };
    title?: string;
    detail?: string;
  };
  if (res.ok && json.data?.subscription?.subscription_id) return { id: json.data.subscription.subscription_id, error: null };
  if (res.status === 409 || res.status === 400) {
    const existing = await findSubscription(token, botUserId, "chat.received");
    if (existing) return { id: existing, error: null };
  }
  console.error("xaa bot chat subscribe error:", res.status, json);
  return { id: null, error: json.detail || json.title || `X menolak langganan chat (${res.status}).` };
}

export async function createBotDmSubscription(token: string, botUserId: string, webhookId: string) {
  const res = await xFetch(token, "/2/activity/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      event_type: "dm.received",
      filter: { user_id: botUserId },
      webhook_id: webhookId,
      tag: "bot-dm-received",
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: { subscription?: { subscription_id?: string } };
    title?: string;
    detail?: string;
  };
  if (res.ok && json.data?.subscription?.subscription_id) return { id: json.data.subscription.subscription_id, error: null };
  if (res.status === 409 || res.status === 400) {
    const existing = await findSubscription(token, botUserId, "dm.received");
    if (existing) return { id: existing, error: null };
  }
  console.error("xaa bot dm subscribe error:", res.status, json);
  return { id: null, error: json.detail || json.title || `X menolak langganan dm (${res.status}).` };
}

export async function ensureBotActivitySubscriptions() {
  const botUserId = env.xBotUserId;
  if (!botUserId) {
    console.warn("[x-activity] X_BOT_USER_ID belum disetel; skip ensureBotActivitySubscriptions.");
    return { ok: false, message: "X_BOT_USER_ID belum disetel." };
  }

  const bearer = await appBearer();
  if (!bearer) {
    console.warn("[x-activity] App Bearer belum tersedia; skip ensureBotActivitySubscriptions.");
    return { ok: false, message: "Bearer token belum siap." };
  }

  const webhookId = await ensureWebhook(bearer);
  if (!webhookId) {
    console.warn("[x-activity] Webhook belum siap; skip ensureBotActivitySubscriptions.");
    return { ok: false, message: "Webhook ID belum siap." };
  }

  // 1. Subscribe chat.received
  let chatSub = await createBotChatSubscription(bearer, botUserId, webhookId);
  if (!chatSub.id) {
    const { getActiveBotToken } = await import("./bot-token.js");
    const botToken = await getActiveBotToken();
    if (botToken) {
      chatSub = await createBotChatSubscription(botToken, botUserId, webhookId);
    }
  }

  if (chatSub.id) {
    await db
      .insert(platformSettings)
      .values({ key: botChatKey(botUserId), value: chatSub.id })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: chatSub.id } });
  }

  // 2. Subscribe dm.received
  let dmSub = await createBotDmSubscription(bearer, botUserId, webhookId);
  if (!dmSub.id) {
    const { getActiveBotToken } = await import("./bot-token.js");
    const botToken = await getActiveBotToken();
    if (botToken) {
      dmSub = await createBotDmSubscription(botToken, botUserId, webhookId);
    }
  }

  if (dmSub.id) {
    await db
      .insert(platformSettings)
      .values({ key: botDmKey(botUserId), value: dmSub.id })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: dmSub.id } });
  }

  return {
    ok: Boolean(chatSub.id || dmSub.id),
    chatSubscriptionId: chatSub.id,
    dmSubscriptionId: dmSub.id,
    chatError: chatSub.error,
    dmError: dmSub.error,
  };
}
