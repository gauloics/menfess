import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { platformSettings } from "../db/schema.js";

export type UnfollowPricingTier = "free" | "discount" | "full";

export const UNFOLLOW_TIER_KEY = "pricing:unfollow_tier";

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
