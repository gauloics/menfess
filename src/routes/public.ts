import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db/index.js";
import { accounts, bases, senderBaseBans, senders, submissions } from "../db/schema.js";
import { env } from "../env.js";
import { assertTelegramHasX, ensureAccount } from "../lib/accounts.js";
import { requireSender } from "../lib/auth.js";
import { submitBlocked } from "../lib/base-status.js";
import { bodyHash, normalizeBody } from "../lib/crypto.js";
import { ApiError } from "../lib/errors.js";
import { contentFilter, effectiveLength } from "../lib/filter.js";
import { assertFollowsBase } from "../lib/follows.js";
import { notifyManualPost } from "../lib/manual-post.js";
import { resolveTelegramInitData } from "../lib/telegram.js";
import { loadRules } from "./admin.js";

async function telegramOpensBase(c: { req: { header: (n: string) => string | undefined } }, slug: string) {
  const initData = c.req.header("x-telegram-init-data");
  if (!initData) return false;
  const resolved = await resolveTelegramInitData(initData, slug);
  return resolved?.base?.slug === slug;
}

const publicRoutes = new Hono();

function listedWhere() {
  return and(eq(bases.status, "active"), eq(bases.isListed, true));
}

function mapBase(b: typeof bases.$inferSelect) {
  return {
    slug: b.slug,
    name: b.name,
    tagline: b.tagline,
    handle_x: b.handleX,
    rules_text: b.rulesText,
    min_chars: b.minChars,
    max_chars: b.maxChars,
  };
}

publicRoutes.get("/bases", async (c) => {
  const rows = [...(await db.select().from(bases).where(listedWhere()))];
  const initData = c.req.header("x-telegram-init-data");
  if (initData) {
    const resolved = await resolveTelegramInitData(initData, c.req.header("x-menfess-base") || undefined);
    const opened = resolved?.base;
    if (opened && !rows.some((r) => r.id === opened.id)) {
      rows.unshift(opened);
    }
  }
  return c.json({
    ok: true,
    bases: rows.map(mapBase),
  });
});

publicRoutes.get("/bases/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!slug) throw new ApiError("BASE_NOT_FOUND");
  const [base] = await db.select().from(bases).where(eq(bases.slug, slug)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const viaBot = await telegramOpensBase(c, base.slug);
  if (!viaBot && (base.status !== "active" || !base.isListed)) {
    throw new ApiError(base.status === "active" ? "BASE_NOT_LISTED" : "BASE_NOT_FOUND");
  }
  return c.json({
    ok: true,
    base: {
      slug: base.slug,
      name: base.name,
      tagline: base.tagline,
      handle_x: base.handleX,
      rules_text: base.rulesText,
      min_chars: base.minChars,
      max_chars: base.maxChars,
      status: base.status,
    },
  });
});

publicRoutes.post("/bases/:slug/submissions", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const payload = z.object({ body: z.string().optional() }).parse(await c.req.json().catch(() => ({})));
  if (payload.body === undefined || payload.body.trim() === "") {
    throw new ApiError("BODY_REQUIRED", { field: "body" });
  }

  const slug = c.req.param("slug");
  if (!slug) throw new ApiError("BASE_NOT_FOUND");
  const [base] = await db.select().from(bases).where(eq(bases.slug, slug)).limit(1);
  if (!base) throw new ApiError("BASE_NOT_FOUND");
  const viaBot = actor.kind === "sender" && actor.telegramBaseSlug === base.slug;
  if (!viaBot && !base.isListed && base.status === "active") {
    throw new ApiError("BASE_NOT_LISTED");
  }

  const blocked = submitBlocked(base.status);
  if (blocked) throw new ApiError(blocked);

  const [sender] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");
  const { account } = await ensureAccount(sender);
  await assertTelegramHasX(sender.channel, account.id);
  const family = await db.select().from(senders).where(eq(senders.accountId, account.id));
  if (family.some((s) => s.bannedAt)) throw new ApiError("SENDER_BANNED_PLATFORM");
  const familyIds = family.map((s) => s.id);
  const [ban] = await db
    .select()
    .from(senderBaseBans)
    .where(and(inArray(senderBaseBans.senderId, familyIds), eq(senderBaseBans.baseId, base.id)))
    .limit(1);
  if (ban) throw new ApiError("SENDER_BANNED");

  const body = payload.body;
  if (body.length < base.minChars) {
    throw new ApiError("BODY_TOO_SHORT", {
      field: "body",
      message: `Menfess terlalu pendek.`,
    });
  }
  if (effectiveLength(body, base.prefix, base.suffix) > base.maxChars) {
    throw new ApiError("BODY_TOO_LONG", {
      field: "body",
      message: `Menfess terlalu panjang. Maks. ${base.maxChars} karakter termasuk prefix/suffix.`,
    });
  }

  const rules = await loadRules(base.id);
  const filterCode = contentFilter({
    body,
    rejectUrls: base.rejectUrls,
    maxMentions: base.maxMentions,
    maxHashtags: base.maxHashtags,
    rules,
  });
  if (filterCode) throw new ApiError(filterCode, { field: "body" });

  const hourAgo = new Date(Date.now() - 3600_000);
  const dayAgo = new Date(Date.now() - 86400_000);
  const recent = await db
    .select()
    .from(submissions)
    .where(
      and(
        inArray(submissions.senderId, familyIds),
        eq(submissions.baseId, base.id),
        gte(submissions.createdAt, dayAgo),
        ne(submissions.status, "rejected"),
        ne(submissions.status, "cancelled"),
      ),
    );
  const hourCount = recent.filter((s) => s.createdAt >= hourAgo).length;
  if (hourCount >= base.quotaPerSenderHour) {
    throw new ApiError("QUOTA_HOUR", { retryAfterSec: 3600 });
  }
  if (recent.length >= base.quotaPerSenderDay) {
    throw new ApiError("QUOTA_DAY", { retryAfterSec: 86400 });
  }

  const bodyNorm = normalizeBody(body, base.collapseWhitespace);
  const hash = bodyHash(bodyNorm);
  const dupSince = new Date(Date.now() - base.duplicateWindowHours * 3600_000);
  const [dup] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.baseId, base.id),
        eq(submissions.bodyHash, hash),
        gte(submissions.createdAt, dupSince),
        ne(submissions.status, "rejected"),
        ne(submissions.status, "cancelled"),
      ),
    )
    .limit(1);
  if (dup) throw new ApiError("FILTER_DUPLICATE");

  const xSender = family.find((s) => s.channel === "x" && s.platformSubject);
  if (!xSender?.platformSubject) throw new ApiError("LINK_X_REQUIRED");
  await assertFollowsBase(base.id, base.xUserId, xSender.platformSubject, base.handleX);

  const cost = env.confessCreditCost;
  const id = crypto.randomUUID();
  if (cost > 0) {
    const [debited] = await db
      .update(accounts)
      .set({ credits: sql`${accounts.credits} - ${cost}` })
      .where(and(eq(accounts.id, account.id), gte(accounts.credits, cost)))
      .returning({ id: accounts.id });
    if (!debited) throw new ApiError("INSUFFICIENT_CREDITS");
  }
  await db.insert(submissions).values({
    id,
    baseId: base.id,
    senderId: sender.id,
    body,
    bodyNorm,
    bodyHash: hash,
    status: "queued",
  });
  if (!base.autoPublish) {
    notifyManualPost(base, id, body).catch((err) => console.error("manual notify", err));
  }

  return c.json(
    {
      ok: true,
      code: "ACCEPTED",
      message: base.autoPublish
        ? "Menfess diterima dan akan diposting dari antrian."
        : "Menfess diterima. Admin akan mempostingnya.",
      submission_id: id,
      status: "queued",
    },
    201,
  );
});

publicRoutes.get("/submissions/:id", requireSender, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "sender") throw new ApiError("AUTH_REQUIRED");
  const id = c.req.param("id");
  if (!id) throw new ApiError("BASE_NOT_FOUND");
  const [row] = await db.select().from(submissions).where(eq(submissions.id, id)).limit(1);
  if (!row) throw new ApiError("BASE_NOT_FOUND");
  const [me] = await db.select().from(senders).where(eq(senders.id, actor.senderId)).limit(1);
  if (!me) throw new ApiError("AUTH_INVALID");
  const { account } = await ensureAccount(me);
  const family = await db.select({ id: senders.id }).from(senders).where(eq(senders.accountId, account.id));
  if (!family.some((s) => s.id === row.senderId)) throw new ApiError("BASE_NOT_FOUND");

  if (row.status === "queued" || row.status === "publishing") {
    const [base] = await db.select().from(bases).where(eq(bases.id, row.baseId)).limit(1);
    const waiting = base?.autoPublish ? "Diterima. Menunggu antrian." : "Diterima. Menunggu admin memposting.";
    return c.json({
      ok: true,
      status: row.status,
      code: null,
      message: row.status === "queued" ? waiting : "Sedang dikirim ke X.",
    });
  }
  if (row.status === "published") {
    return c.json({ ok: true, status: "published", code: null, message: "Sudah diposting." });
  }
  if (row.status === "failed") {
    return c.json({
      ok: true,
      status: "failed",
      code: "PUBLISH_FAILED",
      message: "Gagal diposting. Sudah kami tahan di antrian gagal.",
    });
  }
  if (row.status === "cancelled") {
    return c.json({
      ok: true,
      status: "cancelled",
      code: "PUBLISH_CANCELLED",
      message: "Menfess dibatalkan sebelum terbit.",
    });
  }
  if (row.status === "deleted") {
    return c.json({
      ok: true,
      status: "deleted",
      code: "PUBLISH_DELETED",
      message: "Postingan sudah dihapus.",
    });
  }
  return c.json({
    ok: true,
    status: row.status,
    code: row.errorCode,
    message: row.errorCode ? "Menfess tidak diposting." : null,
  });
});

export { publicRoutes };
