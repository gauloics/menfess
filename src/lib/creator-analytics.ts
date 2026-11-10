import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { creatorFollowerEvents, creatorMetricSnapshots, senderXCredentials, senders } from "../db/schema.js";
import { ApiError } from "./errors.js";
import { liveSenderXAccess } from "./sender-x.js";
import { recordApiUsage, X_PRICE_MICROS } from "./api-usage.js";

export type CreatorUserSummary = {
  id: string;
  username: string;
  name: string;
  avatarUrl: string | null;
  description: string | null;
  createdAt?: string | null;
};

export type CreatorMetrics = {
  followersCount: number;
  followingCount: number;
  tweetCount: number;
  listedCount: number;
  likeCount: number;
  activeFollowerCount?: number | null;
  snapshotDate: string;
};

export type CreatorDeltas = {
  followers: number;
  following: number;
  tweets: number;
};

export type TweetMetrics = {
  retweet_count: number;
  reply_count: number;
  like_count: number;
  quote_count: number;
  bookmark_count?: number;
  impression_count?: number;
};

export type CreatorTweet = {
  id: string;
  text: string;
  createdAt: string;
  metrics: TweetMetrics;
  engagementScore: number;
  engagementRate: number | null;
};

export type BestPostingTimeSlot = {
  dayName: string; // e.g. "Selasa"
  dayIndex: number; // 0-6
  hourRange: string; // e.g. "19:00 - 21:00 WIB"
  sampleCount: number;
  avgScore: number;
};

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
 * Fetches live metrics from X API, writes/updates today's snapshot, and computes deltas.
 */
export async function fetchLiveCreatorMetrics(
  senderId: string,
  customFetch?: typeof fetch,
): Promise<{
  user: CreatorUserSummary;
  current: CreatorMetrics;
  deltas: CreatorDeltas;
}> {
  const resolved = await resolveCreatorXSender(senderId);
  const token = await liveSenderXAccess(resolved.senderId);
  const fetcher = customFetch ?? fetch;

  const res = await fetcher(
    "https://api.x.com/2/users/me?user.fields=username,name,description,profile_image_url,public_metrics,created_at",
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
  await recordApiUsage({
    provider: "x", source: "Analitik",
    operation: "x.users.read",
    units: res.ok ? 1 : 0,
    unitMicros: X_PRICE_MICROS.userRead,
    httpStatus: res.status,
    detail: "profil",
  });

  if (!res.ok) {
    // If rate-limited or API denied, try fallback to latest DB snapshot
    const [latest] = await db
      .select()
      .from(creatorMetricSnapshots)
      .where(eq(creatorMetricSnapshots.senderId, resolved.senderId))
      .orderBy(desc(creatorMetricSnapshots.snapshotDate))
      .limit(1);

    if (latest) {
      return {
        user: {
          id: resolved.credentials.xUserId,
          username: resolved.credentials.xUsername || "creator",
          name: resolved.credentials.xUsername || "Creator",
          avatarUrl: null,
          description: null,
        },
        current: {
          followersCount: latest.followersCount,
          followingCount: latest.followingCount,
          tweetCount: latest.tweetCount,
          listedCount: latest.listedCount,
          likeCount: latest.likeCount,
          activeFollowerCount: latest.activeFollowerCount,
          snapshotDate: latest.snapshotDate,
        },
        deltas: { followers: 0, following: 0, tweets: 0 },
      };
    }
    throw new ApiError("AUTH_X_DENIED");
  }

  const json = (await res.json()) as {
    data?: {
      id: string;
      username?: string;
      name?: string;
      description?: string;
      profile_image_url?: string;
      created_at?: string;
      public_metrics?: {
        followers_count?: number;
        following_count?: number;
        tweet_count?: number;
        listed_count?: number;
        like_count?: number;
      };
    };
  };

  const data = json.data;
  if (!data?.id) throw new ApiError("AUTH_X_DENIED");

  const today = new Date().toISOString().slice(0, 10);
  const metrics: CreatorMetrics = {
    followersCount: data.public_metrics?.followers_count ?? 0,
    followingCount: data.public_metrics?.following_count ?? 0,
    tweetCount: data.public_metrics?.tweet_count ?? 0,
    listedCount: data.public_metrics?.listed_count ?? 0,
    likeCount: data.public_metrics?.like_count ?? 0,
    snapshotDate: today,
  };

  // Upsert snapshot for today
  const [existingToday] = await db
    .select({ id: creatorMetricSnapshots.id })
    .from(creatorMetricSnapshots)
    .where(
      and(
        eq(creatorMetricSnapshots.senderId, resolved.senderId),
        eq(creatorMetricSnapshots.snapshotDate, today),
      ),
    )
    .limit(1);

  if (existingToday) {
    await db
      .update(creatorMetricSnapshots)
      .set({
        followersCount: metrics.followersCount,
        followingCount: metrics.followingCount,
        tweetCount: metrics.tweetCount,
        listedCount: metrics.listedCount,
        likeCount: metrics.likeCount,
      })
      .where(eq(creatorMetricSnapshots.id, existingToday.id));
  } else {
    await db.insert(creatorMetricSnapshots).values({
      id: crypto.randomUUID(),
      senderId: resolved.senderId,
      xUserId: data.id,
      followersCount: metrics.followersCount,
      followingCount: metrics.followingCount,
      tweetCount: metrics.tweetCount,
      listedCount: metrics.listedCount,
      likeCount: metrics.likeCount,
      snapshotDate: today,
    });
  }

  // Find previous snapshot to calculate delta
  const [prev] = await db
    .select()
    .from(creatorMetricSnapshots)
    .where(
      and(
        eq(creatorMetricSnapshots.senderId, resolved.senderId),
        lt(creatorMetricSnapshots.snapshotDate, today),
      ),
    )
    .orderBy(desc(creatorMetricSnapshots.snapshotDate))
    .limit(1);

  const deltas: CreatorDeltas = {
    followers: prev ? metrics.followersCount - prev.followersCount : 0,
    following: prev ? metrics.followingCount - prev.followingCount : 0,
    tweets: prev ? metrics.tweetCount - prev.tweetCount : 0,
  };

  const user: CreatorUserSummary = {
    id: data.id,
    username: (data.username ?? resolved.credentials.xUsername ?? "").toLowerCase(),
    name: data.name?.trim() || data.username || "Creator",
    avatarUrl: data.profile_image_url?.replace("_normal", "_bigger") ?? null,
    description: data.description ?? null,
    createdAt: data.created_at ?? null,
  };

  return { user, current: metrics, deltas };
}

/**
 * Returns historical daily snapshots for charts and trend tracking.
 */
export async function getCreatorMetricHistory(senderId: string, days = 30) {
  const resolved = await resolveCreatorXSender(senderId);
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);

  const rows = await db
    .select()
    .from(creatorMetricSnapshots)
    .where(
      and(
        eq(creatorMetricSnapshots.senderId, resolved.senderId),
        gte(creatorMetricSnapshots.snapshotDate, cutoff),
      ),
    )
    .orderBy(creatorMetricSnapshots.snapshotDate);

  // Compute daily changes between subsequent points
  return rows.map((r, idx) => {
    const prev = idx > 0 ? rows[idx - 1] : null;
    return {
      date: r.snapshotDate,
      followers: r.followersCount,
      following: r.followingCount,
      tweets: r.tweetCount,
      likes: r.likeCount,
      deltaFollowers: prev ? r.followersCount - prev.followersCount : 0,
      deltaTweets: prev ? r.tweetCount - prev.tweetCount : 0,
    };
  });
}

/**
 * Calculates engagement score for a tweet.
 */
export type PostKind = "original" | "reply" | "quote" | "repost" | "link";

type ClassifiedPost = {
  text?: string;
  referenced_tweets?: { type?: string }[];
  entities?: { urls?: { expanded_url?: string; unwound_url?: string }[] };
};

function isExternalUrl(raw: string) {
  try {
    const host = new URL(raw).hostname.replace(/^www\./, "").toLowerCase();
    return host !== "x.com" && host !== "twitter.com" && !host.endsWith(".x.com") && !host.endsWith(".twitter.com");
  } catch {
    return false;
  }
}

export function isPremiumSubscription(subscriptionType: string | null | undefined) {
  const value = (subscriptionType ?? "").trim().toLowerCase();
  return value !== "" && value !== "none";
}

export function splitAudience(users: { id?: string; subscription_type?: string | null }[]) {
  const seen = new Set<string>();
  let premium = 0;
  let regular = 0;
  for (const user of users) {
    if (!user.id || seen.has(user.id)) continue;
    seen.add(user.id);
    if (isPremiumSubscription(user.subscription_type)) premium += 1;
    else regular += 1;
  }
  return { premium, regular };
}

export function classifyPostKind(post: ClassifiedPost): PostKind {
  const types = new Set((post.referenced_tweets ?? []).map((row) => row.type));
  if (types.has("retweeted")) return "repost";
  if (types.has("replied_to")) return "reply";
  if (types.has("quoted")) return "quote";
  const urls = post.entities?.urls ?? [];
  const hasExternal = urls.some((url) => isExternalUrl(url.unwound_url || url.expanded_url || ""));
  if (hasExternal) return "link";
  return "original";
}

export async function fetchOriginalityLedger(senderId: string, customFetch?: typeof fetch) {
  const resolved = await resolveCreatorXSender(senderId);
  const token = await liveSenderXAccess(resolved.senderId);
  const fetcher = customFetch ?? fetch;
  const start = new Date(Date.now() - 90 * 86400_000).toISOString();
  const counts: Record<PostKind, number> = { original: 0, reply: 0, quote: 0, repost: 0, link: 0 };
  let publicImpressions = 0;
  let scanned = 0;
  let nextToken: string | null = null;
  let capped = false;
  const posts: {
    id: string;
    text: string;
    kind: PostKind;
    impressions: number;
    createdAt: string;
    premium: number;
    regular: number;
  }[] = [];

  for (let page = 0; page < 3; page++) {
    const params = new URLSearchParams({
      max_results: "100",
      "tweet.fields": "created_at,public_metrics,entities,referenced_tweets",
      start_time: start,
    });
    if (nextToken) params.set("pagination_token", nextToken);
    const res = await fetcher(
      `https://api.x.com/2/users/${encodeURIComponent(resolved.credentials.xUserId)}/tweets?${params}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) {
      await recordApiUsage({
        provider: "x", source: "Analitik",
        operation: "x.posts.read",
        units: 0,
        unitMicros: X_PRICE_MICROS.postRead,
        httpStatus: res.status,
        detail: "posting 90 hari",
      });
      if (scanned === 0) throw new ApiError("AUTH_X_DENIED");
      break;
    }
    const json = (await res.json()) as {
      data?: {
        id: string;
        text?: string;
        created_at?: string;
        referenced_tweets?: { type?: string }[];
        entities?: { urls?: { expanded_url?: string; unwound_url?: string }[] };
        public_metrics?: { impression_count?: number };
      }[];
      meta?: { next_token?: string };
    };
    const rows = json.data ?? [];
    await recordApiUsage({
      provider: "x", source: "Analitik",
      operation: "x.posts.read",
      units: rows.length,
      unitMicros: X_PRICE_MICROS.postRead,
      httpStatus: res.status,
      detail: "posting 90 hari",
    });
    for (const row of rows) {
      const kind = classifyPostKind(row);
      counts[kind] += 1;
      const impressions = row.public_metrics?.impression_count ?? 0;
      scanned += 1;
      if (kind === "reply") continue;
      publicImpressions += impressions;
      if (posts.length < 12) {
        posts.push({
          id: row.id,
          text: row.text ?? "",
          kind,
          impressions,
          createdAt: row.created_at ?? "",
          premium: 0,
          regular: 0,
        });
      }
    }
    nextToken = json.meta?.next_token ?? null;
    if (!nextToken || rows.length === 0) break;
    if (page === 2) capped = true;
  }

  for (const post of posts) {
    const audience = await readPostAudience(fetcher, token, post.id);
    post.premium = audience.premium;
    post.regular = audience.regular;
  }

  return { days: 90, scanned, capped, counts, publicImpressions, posts };
}

async function readPostAudience(fetcher: typeof fetch, token: string, postId: string) {
  const [likes, reposts] = await Promise.all([
    readAudienceUsers(fetcher, token, `/2/tweets/${postId}/liking_users`),
    readAudienceUsers(fetcher, token, `/2/tweets/${postId}/retweeted_by`),
  ]);
  return splitAudience([...likes, ...reposts]);
}

async function readAudienceUsers(fetcher: typeof fetch, token: string, path: string) {
  const params = new URLSearchParams({
    max_results: "5",
    "user.fields": "subscription_type",
  });
  const res = await fetcher(`https://api.x.com${path}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    await recordApiUsage({
      provider: "x", source: "Analitik",
      operation: path.includes("liking_users") ? "x.likes.read" : "x.users.read",
      units: 0,
      unitMicros: path.includes("liking_users") ? X_PRICE_MICROS.likeRead : X_PRICE_MICROS.userRead,
      httpStatus: res.status,
      detail: path.includes("liking_users") ? "suka" : "repost",
    });
    return [];
  }
  const json = (await res.json()) as { data?: { id?: string; subscription_type?: string | null }[] };
  const rows = json.data ?? [];
  await recordApiUsage({
    provider: "x", source: "Analitik",
    operation: path.includes("liking_users") ? "x.likes.read" : "x.users.read",
    units: rows.length,
    unitMicros: path.includes("liking_users") ? X_PRICE_MICROS.likeRead : X_PRICE_MICROS.userRead,
    httpStatus: res.status,
    detail: path.includes("liking_users") ? "suka" : "repost",
  });
  return rows;
}

export function calculateTweetEngagementScore(metrics: TweetMetrics): number {
  return (
    (metrics.like_count || 0) * 1 +
    (metrics.retweet_count || 0) * 2 +
    (metrics.quote_count || 0) * 3 +
    (metrics.reply_count || 0) * 2 +
    (metrics.bookmark_count || 0) * 2
  );
}

const INDO_DAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

/**
 * Computes optimal posting times based on past tweet engagement.
 */
export function computeBestPostingTime(tweets: CreatorTweet[]): BestPostingTimeSlot[] {
  if (tweets.length === 0) return [];

  // Bucket by day and 3-hour window
  const buckets = new Map<string, { totalScore: number; count: number; dayIndex: number; hourRange: string }>();

  for (const tweet of tweets) {
    const date = new Date(tweet.createdAt);
    // Convert to WIB (UTC + 7)
    const wibHours = (date.getUTCHours() + 7) % 24;
    const day = date.getUTCDay();
    const windowStart = Math.floor(wibHours / 3) * 3;
    const windowEnd = (windowStart + 3) % 24;
    const hourRange = `${String(windowStart).padStart(2, "0")}:00 - ${String(windowEnd).padStart(2, "0")}:00 WIB`;
    const key = `${day}_${hourRange}`;

    const prev = buckets.get(key) || { totalScore: 0, count: 0, dayIndex: day, hourRange };
    prev.totalScore += tweet.engagementScore;
    prev.count += 1;
    buckets.set(key, prev);
  }

  const results: BestPostingTimeSlot[] = Array.from(buckets.values())
    .map((b) => ({
      dayName: INDO_DAYS[b.dayIndex] || "Hari",
      dayIndex: b.dayIndex,
      hourRange: b.hourRange,
      sampleCount: b.count,
      avgScore: Math.round(b.totalScore / b.count),
    }))
    .sort((a, b) => b.avgScore - a.avgScore)
    .slice(0, 3);

  return results;
}

/**
 * Fetches top performing tweets from X API, sorted by engagement score.
 */
export async function fetchCreatorTopTweets(
  senderId: string,
  limit = 15,
  customFetch?: typeof fetch,
): Promise<{ tweets: CreatorTweet[]; bestTimes: BestPostingTimeSlot[] }> {
  const resolved = await resolveCreatorXSender(senderId);
  const token = await liveSenderXAccess(resolved.senderId);
  const fetcher = customFetch ?? fetch;

  const url = `https://api.x.com/2/users/${encodeURIComponent(
    resolved.credentials.xUserId,
  )}/tweets?max_results=20&tweet.fields=public_metrics,created_at,text&exclude=retweets,replies`;

  const res = await fetcher(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    await recordApiUsage({
      provider: "x", source: "Analitik",
      operation: "x.posts.read",
      units: 0,
      unitMicros: X_PRICE_MICROS.postRead,
      httpStatus: res.status,
      detail: "posting teratas",
    });
    return { tweets: [], bestTimes: computeBestPostingTime([]) };
  }

  const json = (await res.json()) as {
    data?: Array<{
      id: string;
      text: string;
      created_at: string;
      public_metrics?: TweetMetrics;
    }>;
  };

  const rawTweets = json.data ?? [];
  await recordApiUsage({
    provider: "x", source: "Analitik",
    operation: "x.posts.read",
    units: rawTweets.length,
    unitMicros: X_PRICE_MICROS.postRead,
    httpStatus: res.status,
    detail: "posting teratas",
  });
  const tweets: CreatorTweet[] = rawTweets.map((t) => {
    const metrics: TweetMetrics = {
      retweet_count: t.public_metrics?.retweet_count ?? 0,
      reply_count: t.public_metrics?.reply_count ?? 0,
      like_count: t.public_metrics?.like_count ?? 0,
      quote_count: t.public_metrics?.quote_count ?? 0,
      bookmark_count: t.public_metrics?.bookmark_count ?? 0,
      impression_count: t.public_metrics?.impression_count ?? 0,
    };
    const score = calculateTweetEngagementScore(metrics);
    const rate =
      metrics.impression_count && metrics.impression_count > 0
        ? Number(((score / metrics.impression_count) * 100).toFixed(2))
        : null;

    return {
      id: t.id,
      text: t.text,
      createdAt: t.created_at,
      metrics,
      engagementScore: score,
      engagementRate: rate,
    };
  });

  tweets.sort((a, b) => b.engagementScore - a.engagementScore);
  const sliced = tweets.slice(0, limit);
  const bestTimes = computeBestPostingTime(tweets);

  return { tweets: sliced, bestTimes };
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
  }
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
