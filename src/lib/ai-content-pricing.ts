import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { platformSettings } from "../db/schema.js";

export type AiContentPricingTier = "free_beta" | "discount" | "full";

export const AI_CONTENT_TIER_KEY = "pricing:ai_content_tier";
export const AI_CONTENT_REPEAT_COST_KEY = "pricing:ai_content_repeat_cost";
export const AI_CONTENT_REFRESH_COST_KEY = "pricing:ai_content_refresh_cost";
export const AI_CONTENT_DAILY_CAP_KEY = "pricing:ai_content_daily_cap";

const DEFAULT_REPEAT_COST = 11;
const DEFAULT_REFRESH_COST = 11;
const DEFAULT_DAILY_CAP = 5;

function parseIntegerSetting(value: string | null | undefined, fallback: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1000) return fallback;
  return parsed;
}

export async function getAiContentPricing() {
  const [tierRow] = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, AI_CONTENT_TIER_KEY))
    .limit(1);

  const [repeatRow] = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, AI_CONTENT_REPEAT_COST_KEY))
    .limit(1);

  const [refreshRow] = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, AI_CONTENT_REFRESH_COST_KEY))
    .limit(1);

  const [capRow] = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, AI_CONTENT_DAILY_CAP_KEY))
    .limit(1);

  const tier: AiContentPricingTier =
    tierRow?.value === "full" || tierRow?.value === "discount" ? tierRow.value : "free_beta";

  return {
    tier,
    repeatCost: parseIntegerSetting(repeatRow?.value, DEFAULT_REPEAT_COST),
    refreshCost: parseIntegerSetting(refreshRow?.value, DEFAULT_REFRESH_COST),
    dailyCap: parseIntegerSetting(capRow?.value, DEFAULT_DAILY_CAP),
    dailyFreeEligible: true,
  };
}

export async function setAiContentPricing(input: {
  tier?: AiContentPricingTier;
  repeatCost?: number;
  refreshCost?: number;
  dailyCap?: number;
}) {
  if (input.tier) {
    await db
      .insert(platformSettings)
      .values({ key: AI_CONTENT_TIER_KEY, value: input.tier })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: input.tier } });
  }
  if (input.repeatCost != null) {
    const val = String(parseIntegerSetting(String(input.repeatCost), DEFAULT_REPEAT_COST));
    await db
      .insert(platformSettings)
      .values({ key: AI_CONTENT_REPEAT_COST_KEY, value: val })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: val } });
  }
  if (input.refreshCost != null) {
    const val = String(parseIntegerSetting(String(input.refreshCost), DEFAULT_REFRESH_COST));
    await db
      .insert(platformSettings)
      .values({ key: AI_CONTENT_REFRESH_COST_KEY, value: val })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: val } });
  }
  if (input.dailyCap != null) {
    const val = String(parseIntegerSetting(String(input.dailyCap), DEFAULT_DAILY_CAP));
    await db
      .insert(platformSettings)
      .values({ key: AI_CONTENT_DAILY_CAP_KEY, value: val })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: val } });
  }
  return getAiContentPricing();
}