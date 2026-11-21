import { eq, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { platformSettings } from "../db/schema.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret } from "./crypto.js";

export const BOT_TOKEN_SETTING_KEY = "x_bot_bearer_token";
export const CHAT_KEYS_B64_SETTING_KEY = "x_chat_keys_b64";
export const CHAT_KEY_VERSION_SETTING_KEY = "x_chat_key_version";

export async function getActiveBotToken(): Promise<string> {
  try {
    const [row] = await db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.key, BOT_TOKEN_SETTING_KEY))
      .limit(1);
    if (row?.value) {
      return decryptSecret(Buffer.from(row.value, "base64"));
    }
  } catch {
    // DB not available or table not migrated yet, fallback to env
  }
  return env.xBotToken;
}

export async function setActiveBotToken(token: string): Promise<void> {
  const enc = encryptSecret(token).toString("base64");
  await db
    .insert(platformSettings)
    .values({ key: BOT_TOKEN_SETTING_KEY, value: enc })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: enc } });
}

export async function getActiveChatKeys(): Promise<{ keysB64: string; version: string }> {
  try {
    const rows = await db
      .select()
      .from(platformSettings)
      .where(
        or(
          eq(platformSettings.key, CHAT_KEYS_B64_SETTING_KEY),
          eq(platformSettings.key, CHAT_KEY_VERSION_SETTING_KEY),
        ),
      );
    const keysRow = rows.find((r) => r.key === CHAT_KEYS_B64_SETTING_KEY);
    const verRow = rows.find((r) => r.key === CHAT_KEY_VERSION_SETTING_KEY);
    const keysB64 = keysRow?.value ? decryptSecret(Buffer.from(keysRow.value, "base64")) : env.xChatKeysB64;
    const version = verRow?.value ?? env.xChatKeyVersion;
    return { keysB64, version };
  } catch {
    return { keysB64: env.xChatKeysB64, version: env.xChatKeyVersion };
  }
}

export async function setActiveChatKeys(keysB64: string, version: string): Promise<void> {
  const enc = encryptSecret(keysB64).toString("base64");
  await Promise.all([
    db
      .insert(platformSettings)
      .values({ key: CHAT_KEYS_B64_SETTING_KEY, value: enc })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: enc } }),
    db
      .insert(platformSettings)
      .values({ key: CHAT_KEY_VERSION_SETTING_KEY, value: version })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: version } }),
  ]);
}
