import { and, asc, count, eq, gte, lt } from "drizzle-orm";
import { db } from "./db/index.js";
import { baseCredentials, bases, submissions } from "./db/schema.js";
import { decryptSecret, encryptSecret } from "./lib/crypto.js";
import { executeDueDetaches } from "./lib/detach.js";
import { pruneOldWebhookEvents } from "./lib/webhook-events.js";
import { env } from "./env.js";
import { rewardSubmissionPoints } from "./lib/currency.js";
import { ingestTrakteerHistory } from "./lib/trakteer.js";
import { postTweet, refreshAccessToken } from "./lib/x-oauth.js";

export let workerAlive = false;
const TICK_MS = 4000;

export async function liveAccess(baseId: string) {
  const [cred] = await db.select().from(baseCredentials).where(eq(baseCredentials.baseId, baseId)).limit(1);
  if (!cred || cred.xTokenStatus !== "valid" || !cred.xAccessTokenEnc) return null;
  let access = decryptSecret(cred.xAccessTokenEnc);
  const exp = cred.xTokenExpiresAt?.getTime() ?? 0;
  if (exp - Date.now() < 120_000 && cred.xRefreshTokenEnc) {
    try {
      const next = await refreshAccessToken(decryptSecret(cred.xRefreshTokenEnc), "Base");
      access = next.accessToken;
      await db
        .update(baseCredentials)
        .set({
          xAccessTokenEnc: encryptSecret(next.accessToken),
          xRefreshTokenEnc: encryptSecret(next.refreshToken),
          xTokenExpiresAt: next.expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(baseCredentials.baseId, baseId));
    } catch (err) {
      console.error("x refresh failed", baseId, err);
      await db
        .update(baseCredentials)
        .set({ xTokenStatus: "expired", updatedAt: new Date() })
        .where(eq(baseCredentials.baseId, baseId));
      return null;
    }
  }
  return access;
}

async function dueCount(baseId: string, since: Date) {
  const [row] = await db
    .select({ n: count() })
    .from(submissions)
    .where(
      and(
        eq(submissions.baseId, baseId),
        eq(submissions.status, "published"),
        gte(submissions.publishedAt, since),
      ),
    );
  return Number(row?.n ?? 0);
}

async function recoverStale() {
  await db
    .update(submissions)
    .set({ status: "queued", publishingAt: null, updatedAt: new Date() })
    .where(
      and(eq(submissions.status, "publishing"), lt(submissions.publishingAt, new Date(Date.now() - 120_000))),
    );
}

async function tick() {
  await recoverStale();
  const active = await db.select().from(bases).where(eq(bases.status, "active"));
  for (const base of active) {
    if (!base.autoPublish) {
      try {
        const { ensurePostSubscription } = await import("./lib/x-activity.js");
        await ensurePostSubscription(base);
      } catch (err) {
        console.error("xaa subscribe", base.id, err);
      }
      continue;
    }
    if (base.killSwitch) continue;
    const waitMs = base.minIntervalSec * 1000;
    if (base.lastPublishedAt && Date.now() - base.lastPublishedAt.getTime() < waitMs) continue;
    const hour = await dueCount(base.id, new Date(Date.now() - 3600_000));
    const day = await dueCount(base.id, new Date(Date.now() - 86400_000));
    if (hour >= base.maxPerHour || day >= base.maxPerDay) continue;

    const [next] = await db
      .select()
      .from(submissions)
      .where(and(eq(submissions.baseId, base.id), eq(submissions.status, "queued")))
      .orderBy(asc(submissions.createdAt))
      .limit(1);
    if (!next) continue;

    const [claimed] = await db
      .update(submissions)
      .set({ status: "publishing", publishingAt: new Date(), updatedAt: new Date() })
      .where(and(eq(submissions.id, next.id), eq(submissions.status, "queued")))
      .returning();
    if (!claimed) continue;

    const access = await liveAccess(base.id);
    if (!access) {
      await db
        .update(submissions)
        .set({
          status: "queued",
          publishingAt: null,
          errorCode: "BASE_NOT_READY",
          errorDetail: "token missing",
          updatedAt: new Date(),
        })
        .where(eq(submissions.id, claimed.id));
      continue;
    }

    const text = `${base.prefix}${claimed.body}${base.suffix}`;
    const posted = await postTweet(access, text);
    if (posted.ok && posted.id) {
      await db
        .update(submissions)
        .set({
          status: "published",
          xPostId: posted.id,
          publishedAt: new Date(),
          errorCode: null,
          errorDetail: null,
          updatedAt: new Date(),
        })
        .where(eq(submissions.id, claimed.id));
      await db
        .update(bases)
        .set({ lastPublishedAt: new Date(), updatedAt: new Date() })
        .where(eq(bases.id, base.id));
      rewardSubmissionPoints(claimed.id, claimed.senderId).catch((err) =>
        console.error("failed to reward menfess points", claimed.id, err),
      );
      continue;
    }

    if (posted.status === 429) {
      await db
        .update(submissions)
        .set({ status: "queued", publishingAt: null, updatedAt: new Date() })
        .where(eq(submissions.id, claimed.id));
      continue;
    }

    const retries = claimed.retryCount + 1;
    const failAuth = posted.status === 401 || posted.status === 403;
    if (failAuth) {
      await db
        .update(baseCredentials)
        .set({ xTokenStatus: "expired", updatedAt: new Date() })
        .where(eq(baseCredentials.baseId, base.id));
    }
    await db
      .update(submissions)
      .set({
        status: retries >= 3 || failAuth ? "failed" : "queued",
        retryCount: retries,
        publishingAt: null,
        failedAt: retries >= 3 || failAuth ? new Date() : null,
        errorCode: "PUBLISH_FAILED",
        errorDetail: posted.error,
        updatedAt: new Date(),
      })
      .where(eq(submissions.id, claimed.id));
  }
}

export function startWorker() {
  workerAlive = true;
  let n = 0;
  const loop = async () => {
    try {
      await tick();
      n += 1;
      if (env.trakteerApiKey && n % 8 === 0) await ingestTrakteerHistory();
      if (n % 900 === 0) await pruneOldWebhookEvents(30);
      await executeDueDetaches();
    } catch (err) {
      console.error("worker tick", err);
    } finally {
      setTimeout(loop, TICK_MS);
    }
  };
  void loop();
}
