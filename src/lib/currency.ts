import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, currencyTransactions, senders } from "../db/schema.js";
import { ApiError } from "./errors.js";

export const MIN_CREDITS_TO_CONVERT = 2;
export const POINTS_PER_CREDIT_RATE = 10;
export const DEFAULT_MENFESS_REWARD_POINTS = 11;
export const UNFOLLOW_POINT_COST = 1;

/**
 * Converts user credits to points directly.
 * Rate: 1 credit = 10 points. Minimum credits to convert: 2 (gets 20 points).
 */
export async function convertCreditsToPoints(accountId: string, creditsToConvert: number) {
  if (!Number.isInteger(creditsToConvert) || creditsToConvert < MIN_CREDITS_TO_CONVERT) {
    throw new ApiError("VALIDATION_ERROR", {
      field: "credits",
      message: `Minimal penukaran langsung adalah ${MIN_CREDITS_TO_CONVERT} kredit (${MIN_CREDITS_TO_CONVERT * POINTS_PER_CREDIT_RATE} poin).`,
    });
  }

  const pointsToAdd = creditsToConvert * POINTS_PER_CREDIT_RATE;

  // Atomic update: only succeeds if account has enough credits
  const [updated] = await db
    .update(accounts)
    .set({
      credits: sql`${accounts.credits} - ${creditsToConvert}`,
      points: sql`${accounts.points} + ${pointsToAdd}`,
    })
    .where(and(eq(accounts.id, accountId), gte(accounts.credits, creditsToConvert)))
    .returning({
      id: accounts.id,
      credits: accounts.credits,
      points: accounts.points,
    });

  if (!updated) {
    throw new ApiError("INSUFFICIENT_CREDITS", {
      message: "Saldo kredit Anda tidak mencukupi untuk melakukan penukaran.",
    });
  }

  // Record audit transaction
  await db.insert(currencyTransactions).values([
    {
      id: crypto.randomUUID(),
      accountId,
      currency: "credit",
      amount: -creditsToConvert,
      action: "convert_exchange",
      metadata: { pointsGained: pointsToAdd, rate: POINTS_PER_CREDIT_RATE },
    },
    {
      id: crypto.randomUUID(),
      accountId,
      currency: "point",
      amount: pointsToAdd,
      action: "convert_exchange",
      metadata: { creditsDebited: creditsToConvert, rate: POINTS_PER_CREDIT_RATE },
    },
  ]);

  return {
    ok: true as const,
    credits: updated.credits,
    points: updated.points,
    convertedCredits: creditsToConvert,
    pointsAdded: pointsToAdd,
  };
}

/**
 * Rewards user with bonus points when a menfess is successfully published.
 * Default: +11 Points (10 points + 1 bonus promotional point).
 * Idempotent: will not reward twice for the same submissionId.
 */
export async function rewardSubmissionPoints(
  submissionId: string,
  senderId: string,
  pointsAmount: number = DEFAULT_MENFESS_REWARD_POINTS,
) {
  if (pointsAmount <= 0) return null;

  // Check if reward already given for this submission
  const [existing] = await db
    .select({ id: currencyTransactions.id })
    .from(currencyTransactions)
    .where(
      and(
        eq(currencyTransactions.referenceId, submissionId),
        eq(currencyTransactions.action, "menfess_reward"),
      ),
    )
    .limit(1);

  if (existing) {
    return null; // Already rewarded
  }

  // Resolve account for this sender
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender?.accountId) return null;

  // Add points to account
  const [updated] = await db
    .update(accounts)
    .set({
      points: sql`${accounts.points} + ${pointsAmount}`,
    })
    .where(eq(accounts.id, sender.accountId))
    .returning({
      id: accounts.id,
      credits: accounts.credits,
      points: accounts.points,
    });

  if (!updated) return null;

  // Record audit transaction
  await db.insert(currencyTransactions).values({
    id: crypto.randomUUID(),
    accountId: sender.accountId,
    currency: "point",
    amount: pointsAmount,
    action: "menfess_reward",
    referenceId: submissionId,
    metadata: { senderId, pointsAmount },
  });

  return updated;
}

/**
 * Deducts points for unfollow notification.
 * Returns 'charged' if points deducted, 'empty' if points dropped to 0, or 'failed' if not enough points.
 */
export async function chargeUnfollowPoint(
  senderId: string,
  cost: number = UNFOLLOW_POINT_COST,
): Promise<"charged" | "empty" | "failed"> {
  if (cost <= 0) return "charged";

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender?.accountId) return "failed";

  const [updated] = await db
    .update(accounts)
    .set({ points: sql`${accounts.points} - ${cost}` })
    .where(and(eq(accounts.id, sender.accountId), gte(accounts.points, cost)))
    .returning({ points: accounts.points });

  if (!updated) return "failed";

  // Record audit transaction
  await db.insert(currencyTransactions).values({
    id: crypto.randomUUID(),
    accountId: sender.accountId,
    currency: "point",
    amount: -cost,
    action: "unfollow_charge",
    metadata: { senderId, cost },
  });

  return updated.points <= 0 ? "empty" : "charged";
}
