import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, creatorFollowerEvents, creatorNotificationSettings, senderXCredentials, senders } from "../db/schema.js";
import { accountSenderIds, ensureAccount } from "./accounts.js";
import { dispatchUnfollowNotification } from "./bot-notification.js";
import { chargeUnfollowPoint } from "./currency.js";
import { ApiError } from "./errors.js";
import { sendGlobalText } from "./global-bot.js";
import { getUnfollowCosts } from "./unfollow-pricing.js";
import { unsubscribeUnfollow } from "./x-activity.js";

/**
 * Resolves the sender or linked sender that holds X OAuth credentials.
 */
export async function resolveCreatorXSender(senderId: string) {
  // Direct check
  const [direct] = await db
    .select()
    .from(senderXCredentials)
    .where(eq(senderXCredentials.senderId, senderId))
    .limit(1);
  if (direct) {
    return { senderId, credentials: direct };
  }

  // Linked account check
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender || !sender.accountId) {
    throw new ApiError("LINK_X_REQUIRED");
  }

  const [xSender] = await db
    .select()
    .from(senders)
    .where(and(eq(senders.accountId, sender.accountId), eq(senders.channel, "x")))
    .limit(1);
  if (!xSender) {
    throw new ApiError("LINK_X_REQUIRED");
  }

  const [linkedCred] = await db
    .select()
    .from(senderXCredentials)
    .where(eq(senderXCredentials.senderId, xSender.id))
    .limit(1);
  if (!linkedCred) {
    throw new ApiError("LINK_X_REQUIRED");
  }

  return { senderId: xSender.id, credentials: linkedCred };
}

async function chargeUnfollowCredit(senderId: string): Promise<"charged" | "empty" | "failed"> {
  const { eventCost } = await getUnfollowCosts();
  return chargeUnfollowPoint(senderId, eventCost);
}

/**
 * Records a follower event (e.g. from webhook or audit detection).
 */
type UnfollowUser = {
  id?: string;
  username?: string;
  name?: string;
  profile_image_url?: string;
};

export async function recordInboundUnfollow(event: {
  data?: {
    event_type?: string;
    filter?: { direction?: string };
    payload?: { source?: { data?: UnfollowUser }; target?: { data?: UnfollowUser } };
  };
}) {
  if (event.data?.event_type !== "follow.unfollow") return;
  if (event.data.filter?.direction === "outbound") return;
  const source = event.data.payload?.source?.data;
  const target = event.data.payload?.target?.data;
  if (!source?.id || !target?.id || source.id === target.id) return;
  const creds = await db.select().from(senderXCredentials).where(eq(senderXCredentials.xUserId, target.id));
  const since = new Date(Date.now() - 7 * 86400_000);
  for (const cred of creds) {
    const [dup] = await db
      .select({ id: creatorFollowerEvents.id })
      .from(creatorFollowerEvents)
      .where(
        and(
          eq(creatorFollowerEvents.senderId, cred.senderId),
          eq(creatorFollowerEvents.targetUserId, source.id),
          eq(creatorFollowerEvents.eventType, "unfollow"),
          gte(creatorFollowerEvents.createdAt, since),
        ),
      )
      .limit(1);
    if (dup) continue;
    const billing = await chargeUnfollowCredit(cred.senderId);
    await recordFollowerEvent({
      senderId: cred.senderId,
      xUserId: target.id,
      eventType: "unfollow",
      targetUserId: source.id,
      targetUsername: source.username,
      targetDisplayName: source.name,
      targetAvatarUrl: source.profile_image_url,
    });
    if (billing === "failed") {
      try {
        await unsubscribeUnfollow(target.id);
      } catch (err) {
        console.error("unsubscribe unfollow error:", err);
      }
    }
    try {
      await dispatchUnfollowNotification({
        senderId: cred.senderId,
        xUserId: target.id,
        billing: billing === "failed" ? "stopped" : billing === "empty" ? "empty" : undefined,
        unfollowUser: {
          id: source.id,
          username: source.username,
          name: source.name,
        },
      });
    } catch (err) {
      console.error("dispatch unfollow notification error:", err);
    }
  }
}

/**
 * Gets or initializes creator notification settings.
 */
export async function getCreatorNotificationSettings(senderId: string) {
  const [row] = await db
    .select()
    .from(creatorNotificationSettings)
    .where(eq(creatorNotificationSettings.senderId, senderId))
    .limit(1);

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  let linkedVerified = false;
  let linkedOptinAt: Date | null = null;
  let resolvedChannel = row?.channel ?? "none";

  if (sender?.accountId) {
    const siblingIds = await accountSenderIds(sender.accountId);
    if (siblingIds.length > 0) {
      const siblings = await db
        .select()
        .from(creatorNotificationSettings)
        .where(inArray(creatorNotificationSettings.senderId, siblingIds));
      for (const sib of siblings) {
        if (sib.xDmVerified) {
          linkedVerified = true;
          linkedOptinAt = sib.xDmOptinAt;
        }
        if (sib.channel && sib.channel !== "none" && resolvedChannel === "none") {
          resolvedChannel = sib.channel;
        }
      }
    }
  }

  if (!row) {
    return {
      channel: resolvedChannel,
      xDmOptinAt: linkedOptinAt,
      xDmVerified: linkedVerified,
    };
  }

  return {
    channel: resolvedChannel,
    xDmOptinAt: row.xDmOptinAt || linkedOptinAt,
    xDmVerified: row.xDmVerified || linkedVerified,
  };
}

/**
 * Updates creator notification channel choice ('none', 'telegram', 'x_dm', 'both').
 */
export async function updateCreatorNotificationSettings(senderId: string, channel: string) {
  const validChannels = ["none", "telegram", "x_dm", "both"];
  const sanitized = validChannels.includes(channel) ? channel : "none";

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const targetSenderIds = sender?.accountId ? await accountSenderIds(sender.accountId) : [senderId];

  for (const sId of targetSenderIds) {
    const [existing] = await db
      .select({ senderId: creatorNotificationSettings.senderId })
      .from(creatorNotificationSettings)
      .where(eq(creatorNotificationSettings.senderId, sId))
      .limit(1);

    if (existing) {
      await db
        .update(creatorNotificationSettings)
        .set({
          channel: sanitized,
          updatedAt: new Date(),
        })
        .where(eq(creatorNotificationSettings.senderId, sId));
    } else {
      await db.insert(creatorNotificationSettings).values({
        senderId: sId,
        channel: sanitized,
        xDmVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  }

  return getCreatorNotificationSettings(senderId);
}

/**
 * Marks X DM opt-in as verified once user confirms they initiated a conversation with the bot.
 */
export async function verifyBotOptin(senderId: string) {
  const now = new Date();
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const targetSenderIds = sender?.accountId ? await accountSenderIds(sender.accountId) : [senderId];

  for (const sId of targetSenderIds) {
    const [existing] = await db
      .select({ senderId: creatorNotificationSettings.senderId, channel: creatorNotificationSettings.channel })
      .from(creatorNotificationSettings)
      .where(eq(creatorNotificationSettings.senderId, sId))
      .limit(1);

    if (existing) {
      await db
        .update(creatorNotificationSettings)
        .set({
          xDmVerified: true,
          xDmOptinAt: now,
          updatedAt: now,
        })
        .where(eq(creatorNotificationSettings.senderId, sId));
    } else {
      await db.insert(creatorNotificationSettings).values({
        senderId: sId,
        channel: "none",
        xDmVerified: true,
        xDmOptinAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  return getCreatorNotificationSettings(senderId);
}

/**
 * Automatically verifies a creator's bot opt-in when an inbound DM is detected from their X user ID.
 */
export async function autoVerifyBotOptinByXUserId(xUserId: string): Promise<boolean> {
  // 1. Direct check senderXCredentials
  const [cred] = await db
    .select({ senderId: senderXCredentials.senderId })
    .from(senderXCredentials)
    .where(eq(senderXCredentials.xUserId, xUserId))
    .limit(1);

  if (cred?.senderId) {
    await verifyBotOptin(cred.senderId);
    return true;
  }

  // 2. Fallback check senders platformSubject
  const [sender] = await db
    .select({ id: senders.id })
    .from(senders)
    .where(and(eq(senders.channel, "x"), eq(senders.platformSubject, xUserId)))
    .limit(1);

  if (sender?.id) {
    await verifyBotOptin(sender.id);
    return true;
  }

  return false;
}

export async function recordFollowerEvent(input: {
  senderId: string;
  xUserId: string;
  eventType: "unfollow" | "follow";
  targetUserId: string;
  targetUsername?: string | null;
  targetDisplayName?: string | null;
  targetAvatarUrl?: string | null;
  isMutual?: boolean;
}) {
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(creatorFollowerEvents)
    .values({
      id,
      senderId: input.senderId,
      xUserId: input.xUserId,
      eventType: input.eventType,
      targetUserId: input.targetUserId,
      targetUsername: input.targetUsername ? input.targetUsername.toLowerCase() : null,
      targetDisplayName: input.targetDisplayName ?? null,
      targetAvatarUrl: input.targetAvatarUrl ?? null,
      isMutual: input.isMutual ?? false,
      createdAt: new Date(),
    })
    .returning();
  return row;
}

/**
 * Retrieves recent follower events for a creator.
 */
export async function getCreatorFollowerEvents(senderId: string, limit = 50) {
  const resolved = await resolveCreatorXSender(senderId);

  const events = await db
    .select()
    .from(creatorFollowerEvents)
    .where(eq(creatorFollowerEvents.senderId, resolved.senderId))
    .orderBy(desc(creatorFollowerEvents.createdAt))
    .limit(limit);

  const unfollowCount = events.filter((e) => e.eventType === "unfollow").length;
  const followCount = events.filter((e) => e.eventType === "follow").length;

  return {
    events: events.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      targetUserId: e.targetUserId,
      targetUsername: e.targetUsername,
      targetDisplayName: e.targetDisplayName,
      targetAvatarUrl: e.targetAvatarUrl,
      isMutual: e.isMutual,
      createdAt: e.createdAt,
    })),
    totalUnfollows: unfollowCount,
    totalFollows: followCount,
  };
}
