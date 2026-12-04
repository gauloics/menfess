import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env"),
});

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
}

const onRailway = Boolean(process.env.RAILWAY_ENVIRONMENT);
const publicBaseUrl = (
  process.env.PUBLIC_BASE_URL ??
  (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "http://localhost:3000")
).replace(/\/+$/, "");
const xActivityWebhookUrl = (
  process.env.X_ACTIVITY_WEBHOOK_URL ?? `${publicBaseUrl}/x/activity`
).replace(/\/+$/, "");

export const env = {
  databaseUrl: required("DATABASE_URL"),
  appSecret: required("APP_SECRET"),
  senderPepper: required("SENDER_PEPPER"),
  adminBootstrapToken: required("ADMIN_BOOTSTRAP_TOKEN"),
  allowDevAuth: process.env.ALLOW_DEV_AUTH === "true",
  port: Number(process.env.PORT ?? 3000),
  xClientId: process.env.X_CLIENT_ID ?? "",
  xClientSecret: process.env.X_CLIENT_SECRET ?? "",
  xAppBearer: process.env.X_APP_BEARER ?? "",
  xRedirectUri: process.env.X_REDIRECT_URI ?? `${publicBaseUrl}/v1/auth/x/callback`,
  cookieSecure: process.env.COOKIE_SECURE === "true" || (onRailway && process.env.COOKIE_SECURE !== "false"),
  sessionCookie: process.env.SESSION_COOKIE ?? "menfess_session",
  adminSessionCookie: process.env.ADMIN_SESSION_COOKIE ?? "menfess_admin_session",
  adminXUserIds: (process.env.ADMIN_X_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  publicBaseUrl,
  xActivityWebhookUrl,
  confessCreditCost: Number(process.env.CONFESS_CREDIT_COST ?? 0),
  trakteerApiKey: process.env.TRAKTEER_API_KEY ?? "",
  trakteerWebhookSecret: process.env.TRAKTEER_WEBHOOK_SECRET ?? "",
  trakteerPageUrl: process.env.TRAKTEER_PAGE_URL ?? "",
  trakteerCreditsPerUnit: Math.max(1, Number(process.env.TRAKTEER_CREDITS_PER_UNIT ?? 1)),
  globalBotToken: process.env.GLOBAL_BOT_TOKEN ?? "",
  xBotToken: process.env.X_BOT_BEARER_TOKEN ?? "",
  xBotUserId: process.env.X_BOT_USER_ID ?? "",
  xBotUsername: (process.env.X_BOT_USERNAME ?? "").replace(/^@/, ""),
  xChatKeysB64: process.env.X_CHAT_KEYS_B64 ?? "",
  xChatKeyVersion: process.env.X_CHAT_KEY_VERSION ?? "",
  xaiApiKey: process.env.XAI_API_KEY ?? "",
  xaiModel: process.env.XAI_MODEL ?? "grok-2",
  xaiCoachModel: process.env.XAI_COACH_MODEL ?? "grok-4-fast-non-reasoning",
  xaiContentModel: process.env.XAI_CONTENT_MODEL ?? process.env.XAI_COACH_MODEL ?? "grok-4-fast-non-reasoning",
  xObserverAuthToken: process.env.X_OBSERVER_AUTH_TOKEN ?? process.env.X_OBSERVER_COOKIE ?? "",
  xObserverCt0: process.env.X_OBSERVER_CT0 ?? "",
  xaiBaseUrl: (process.env.XAI_BASE_URL ?? "https://api.x.ai/v1").replace(/\/+$/, ""),
};
