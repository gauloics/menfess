import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { platformSettings } from "../db/schema.js";

export type UnfollowPricingTier = "free" | "discount" | "full";

export const UNFOLLOW_TIER_KEY = "pricing:unfollow_tier";
/** Key in platformSettings for unfollow tracker signup cost in Points (default: 1 Poin) */
export const UNFOLLOW_SIGNUP_COST_KEY = "pricing:unfollow_signup_cost";
/** Key in platformSettings for unfollow event notification cost in Points (default: 1 Poin) */
export const UNFOLLOW_EVENT_COST_KEY = "pricing:unfollow_event_cost";

const DEFAULT_UNFOLLOW_COST = 1;

function storedCost(value: string | null | undefined) {
  if (value == null || value === "") return DEFAULT_UNFOLLOW_COST;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1000) return DEFAULT_UNFOLLOW_COST;
  return parsed;
}

export async function getUnfollowCosts() {
  const rows = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, UNFOLLOW_SIGNUP_COST_KEY));
  const eventRows = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.key, UNFOLLOW_EVENT_COST_KEY));
  return {
    signupCost: storedCost(rows[0]?.value),
    eventCost: storedCost(eventRows[0]?.value),
  };
}

export async function setUnfollowCosts(signupCost: number, eventCost: number) {
  const signup = storedCost(String(signupCost));
  const event = storedCost(String(eventCost));
  await db
    .insert(platformSettings)
    .values({ key: UNFOLLOW_SIGNUP_COST_KEY, value: String(signup) })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: String(signup) } });
  await db
    .insert(platformSettings)
    .values({ key: UNFOLLOW_EVENT_COST_KEY, value: String(event) })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: String(event) } });
  return { signupCost: signup, eventCost: event };
}

export interface UnfollowPricingDetails {
  tier: UnfollowPricingTier;
  cost: number;
  strikeCost: number;
  label: string;
}

/**
 * Get current unfollow pricing tier from database (default: 'discount')
 */
export async function getUnfollowPricingTier(): Promise<UnfollowPricingTier> {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, UNFOLLOW_TIER_KEY)).limit(1);
  if (row?.value === "free" || row?.value === "discount" || row?.value === "full") {
    return row.value;
  }
  return "discount";
}

/**
 * Set and persist unfollow pricing tier in database
 */
export async function setUnfollowPricingTier(tier: UnfollowPricingTier): Promise<UnfollowPricingTier> {
  await db
    .insert(platformSettings)
    .values({ key: UNFOLLOW_TIER_KEY, value: tier })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: tier } });
  return tier;
}

/**
 * Resolve cost details and display labels for a given tier
 */
export function getUnfollowPricingDetails(tier: UnfollowPricingTier): UnfollowPricingDetails {
  switch (tier) {
    case "free":
      return {
        tier: "free",
        cost: 0,
        strikeCost: 0,
        label: "Gratis (Terbatas)",
      };
    case "full":
      return {
        tier: "full",
        cost: 24,
        strikeCost: 0,
        label: "24 Kredit",
      };
    case "discount":
    default:
      return {
        tier: "discount",
        cost: 10,
        strikeCost: 24,
        label: "Diskon 10 Kredit (Coret 24)",
      };
  }
}
