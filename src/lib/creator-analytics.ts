import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, creatorFollowerEvents, senderXCredentials, senders } from "../db/schema.js";
import { ApiError } from "./errors.js";
import { sendGlobalText } from "./global-bot.js";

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
    await recordFollowerEvent({
      senderId: cred.senderId,
      xUserId: target.id,
      eventType: "unfollow",
      targetUserId: source.id,
      targetUsername: source.username,
      targetDisplayName: source.name,
      targetAvatarUrl: source.profile_image_url,
    });
    try {
      await notifyUnfollow(cred.senderId, source);
    } catch (err) {
      console.error("unfollow telegram", err);
    }
  }
}

async function notifyUnfollow(senderId: string, source: UnfollowUser) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender?.accountId) return;
  const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
  if (!account?.profileTelegramChatId) return;
  const handle = source.username?.replace(/^@/, "");
  const who = source.name || (handle ? `@${handle}` : "Seseorang");
  const link = handle ? `\nhttps://x.com/${handle}` : "";
  await sendGlobalText(account.profileTelegramChatId, `${who} berhenti mengikuti.${link}`);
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
