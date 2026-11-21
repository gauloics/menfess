import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { platformSettings } from "../db/schema.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret } from "./crypto.js";

export const BOT_TOKEN_SETTING_KEY = "x_bot_bearer_token";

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
