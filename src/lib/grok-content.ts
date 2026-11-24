import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { creatorAiGenerations, creatorAiPersonas, senders, senderXCredentials } from "../db/schema.js";
import { env } from "../env.js";
import { getAiContentPricing } from "./ai-content-pricing.js";
import { chargeAiContentPoints, refundAiContentPoints } from "./currency.js";
import { ApiError } from "./errors.js";
import { liveSenderXAccess } from "./sender-x.js";

export type ContentAngleType = "humor" | "discussion" | "hot_take";

export interface ContentAngle {
  angle: ContentAngleType;
  title: string;
  tweetText: string;
  trendContext: string;
}

export interface PersonaSummary {
  tone: string;
  vocabulary: string[];
  topics: string[];
  stylePattern: string;
}

/**
 * Returns UTC Date range matching 00:00:00 - 23:59:59 in Asia/Jakarta (WIB = UTC+7)
 */
export function getWibDayRange(now = new Date()): { start: Date; end: Date } {
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibTime = new Date(now.getTime() + wibOffsetMs);
  const y = wibTime.getUTCFullYear();
  const m = wibTime.getUTCMonth();
  const d = wibTime.getUTCDate();

  const start = new Date(Date.UTC(y, m, d) - wibOffsetMs);
  const end = new Date(Date.UTC(y, m, d + 1) - wibOffsetMs);
  return { start, end };
}

/**
 * Fetches recent original tweets from X API v2, filtering out retweets and short noise.
 */
export async function fetchUserOriginalTweets(accessToken: string, xUserId: string): Promise<string[]> {
  const url = `https://api.x.com/2/users/${encodeURIComponent(xUserId)}/tweets?max_results=10&exclude=retweets,replies&tweet.fields=created_at,text`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "menfess-bot/0.1.0",
      },
    });

    if (!res.ok) {
      console.warn(`[X API] Failed to fetch user tweets for ${xUserId}: status ${res.status}`);
      return [];
    }

    const data = (await res.json()) as { data?: Array<{ id: string; text: string }> };
    if (!data.data || !Array.isArray(data.data)) return [];

    return data.data
      .map((t) => t.text.trim())
      .filter((text) => text.length >= 20 && !/^https?:\/\/\S+$/.test(text));
  } catch (err) {
    console.error(`[X API] Error fetching tweets for ${xUserId}:`, err);
    return [];
  }
}

/**
 * Extracts persona summary from sample tweets, bio, and location.
 */
export function extractPersonaSummaryLocally(tweets: string[], bio?: string | null): PersonaSummary {
  if (tweets.length === 0) {
    return {
      tone: "santai & netral (cold start)",
      vocabulary: ["wkwk", "menfess", "guys"],
      topics: [bio || "keseharian & tren"],
      stylePattern: "singkat & relatable",
    };
  }

  const sampleCombined = tweets.join(" ").toLowerCase();
  const usesSlang = /(wkwk|bjir|anjir|nder|sender|plis|gaes|fomo|capek|curhat)/.test(sampleCombined);
  const isQuestioning = tweets.some((t) => t.includes("?"));
  const avgLength = Math.round(tweets.reduce((acc, t) => acc + t.length, 0) / tweets.length);

  return {
    tone: usesSlang ? "santai, kasual, sedikit jenaka khas warga X" : "relatable, ekspresif, hangat",
    vocabulary: usesSlang ? ["wkwk", "bjir", "curhat", "sender"] : ["teman-teman", "hari ini", "rasanya"],
    topics: bio ? [bio.slice(0, 50)] : ["kehidupan sehari-hari", "obrolan santai"],
    stylePattern: isQuestioning
      ? `interaktif (rata-rata ${avgLength} karakter, gemar bertanya)`
      : `one-liner reflektif (rata-rata ${avgLength} karakter)`,
  };
}

/**
 * Ensures creator persona is cached in database with 7-day TTL.
 */
export async function ensureCreatorPersona(senderId: string, forceRefresh = false) {
  const [existing] = await db
    .select()
    .from(creatorAiPersonas)
    .where(eq(creatorAiPersonas.senderId, senderId))
    .limit(1);

  const now = new Date();
  if (existing && !forceRefresh && existing.expiresAt > now) {
    return existing;
  }

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const [cred] = await db.select().from(senderXCredentials).where(eq(senderXCredentials.senderId, senderId)).limit(1);

  if (!cred?.xUserId) {
    throw new ApiError("AUTH_X_DENIED", { message: "Akun X belum terhubung." });
  }

  let tweets: string[] = [];
  try {
    const accessToken = await liveSenderXAccess(senderId);
    tweets = await fetchUserOriginalTweets(accessToken, cred.xUserId);
  } catch (err) {
    console.warn(`[Persona] Could not fetch live tweets for ${senderId}, using fallback:`, err);
  }

  const status = tweets.length === 0 ? "cold_start" : "ready";
  const personaSummary = extractPersonaSummaryLocally(tweets, sender?.bio);
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // TTL 7 Hari

  const [saved] = await db
    .insert(creatorAiPersonas)
    .values({
      senderId,
      xUserId: cred.xUserId,
      bio: sender?.bio ?? null,
      locationHint: null,
      personaSummary,
      sampleTweets: tweets.slice(0, 8),
      status,
      fetchedAt: now,
      expiresAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: creatorAiPersonas.senderId,
      set: {
        bio: sender?.bio ?? null,
        personaSummary,
        sampleTweets: tweets.slice(0, 8),
        status,
        fetchedAt: now,
        expiresAt,
        updatedAt: now,
      },
    })
    .returning();

  return saved;
}

/**
 * Call xAI Grok API to generate 3 tailored content ideas.
 */
export async function callGrokForIdeas(
  persona: typeof creatorAiPersonas.$inferSelect,
): Promise<ContentAngle[]> {
  const apiKey = env.xaiApiKey;

  // Fallback high-quality template generator if no API key is provided (for dev/offline)
  if (!apiKey) {
    console.warn("[Grok] XAI_API_KEY is not set. Generating fallback beta ideas.");
    return [
      {
        angle: "humor",
        title: "Humor & Relatable",
        tweetText: "pagi-pagi niat mau produktif, eh malah overthinking scroll tl sejam wkwk. emang kasur punya gravitasi sendiri 😭",
        trendContext: "Tren obrolan pagi seputar realitas produktivitas warga X Indonesia.",
      },
      {
        angle: "discussion",
        title: "Pancingan Diskusi",
        tweetText: "kalian kalau lagi capek mental biasanya pelariannya ke mana deh? jajan kopi kekinian, motoran random malam-malam, atau tidur 12 jam?",
        trendContext: "Memicu reply rate tinggi tentang self-reward & gaya hidup santai.",
      },
      {
        angle: "hot_take",
        title: "Hot Take / Opini",
        tweetText: "ga semua hal yang lagi viral harus dikomentarin. kadang diem sambil makan mie kuah hangat jauh lebih menyehatkan jiwa dan raga.",
        trendContext: "Menanggapi dinamika cepatnya tren dan drama di linimasa X.",
      },
    ];
  }

  const summary = (persona.personaSummary as PersonaSummary) || {};
  const sampleTweetsSnippet = Array.isArray(persona.sampleTweets) && persona.sampleTweets.length > 0
    ? `Contoh gaya tweet pengguna sebelumnya:\n${persona.sampleTweets.map((t, i) => `${i + 1}. "${t}"`).join("\n")}`
    : `(Pengguna belum memiliki tweet lama / cold-start. Gunakan bio: "${persona.bio || "Warga X yang suka obrolan santai"}")`;

  const systemPrompt = `Anda adalah Grok 4.7 (xAI), konsultan konten dan creative strategist untuk kreator di platform X (Twitter) Indonesia.
Tugas Anda: Analisis gaya penulisan dan DNA persona pengguna, lalu hubungkan dengan topik hangat / percakapan terkini di linimasa X Indonesia hari ini.
Hasilkan TEPAT 3 draf ide tweet dengan sudut pandang berbeda:
1. "humor": Santai, lucu, relatable, tidak kaku, bahasa gaul wajar.
2. "discussion": Pancingan pertanyaan santai untuk mendongkrak reply & engagement.
3. "hot_take": Opini singkat atau sudut pandang unik yang mengalir alami.

Format output WAJIB HANYA berupa JSON murni (array 3 objek) tanpa markdown wrapper apapun:
[
  {
    "angle": "humor",
    "title": "Humor & Relatable",
    "tweetText": "teks tweet maks 260 karakter",
    "trendContext": "alasan singkat kaitan dengan tren/topik X saat ini"
  },
  {
    "angle": "discussion",
    "title": "Pancingan Diskusi",
    "tweetText": "teks tweet pancingan obrolan",
    "trendContext": "alasan singkat"
  },
  {
    "angle": "hot_take",
    "title": "Hot Take / Opini",
    "tweetText": "teks tweet opini santai",
    "trendContext": "alasan singkat"
  }
]`;

  const userPrompt = `Profil Persona Pengguna:
- Nada/Tone: ${summary.tone || "santai, relatable"}
- Pola Gaya: ${summary.stylePattern || "singkat, ekspresif"}
${sampleTweetsSnippet}

Buatkan 3 ide konten tweet terbaik yang segar untuk diposting hari ini!`;

  let rawContent = "";
  try {
    const res = await fetch(`${env.xaiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: env.xaiModel || "grok-2",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.8,
      }),
    });

    if (res.ok) {
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawContent = json.choices?.[0]?.message?.content?.trim() || "";
    } else {
      console.warn(`[xAI API Warning] HTTP ${res.status}`);
    }
  } catch (netErr) {
    console.warn("[xAI Network Warning] Failed to reach xAI API endpoint, falling back to local generator:", netErr);
  }

  // Parse JSON response safely
  try {
    const cleaned = rawContent.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(cleaned) as ContentAngle[];
    if (Array.isArray(parsed) && parsed.length >= 3) {
      return parsed.slice(0, 3);
    }
  } catch (err) {
    console.warn("[Grok Parser] Failed to parse strict JSON from Grok, returning formatted fallback:", rawContent);
  }

  // Graceful fallback if JSON parsing has issues
  return [
    {
      angle: "humor",
      title: "Humor & Relatable",
      tweetText: rawContent.slice(0, 240) || "hari ini rasanya pengen cepet-cepet weekend wkwk 😴",
      trendContext: "Konteks santai keseharian warga X.",
    },
    {
      angle: "discussion",
      title: "Pancingan Diskusi",
      tweetText: "kalian tipe orang yang kalau ada masalah cerita ke temen atau mendem sendiri sampai lupa?",
      trendContext: "Engagement interaktif.",
    },
    {
      angle: "hot_take",
      title: "Hot Take / Opini",
      tweetText: "ga semua chat harus dibales detik itu juga. menjaga ketenangan pikiran itu hak asasi.",
      trendContext: "Opini seputar batasan digital.",
    },
  ];
}

/**
 * Main function to generate daily content ideas with points reservation & idempotency.
 */
export async function generateDailyContentIdeas(senderId: string, idempotencyKey: string) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  // Check idempotency: if already generated, return existing record
  const [existingGen] = await db
    .select()
    .from(creatorAiGenerations)
    .where(and(eq(creatorAiGenerations.senderId, senderId), eq(creatorAiGenerations.idempotencyKey, idempotencyKey)))
    .limit(1);

  if (existingGen && existingGen.status === "succeeded" && existingGen.angles) {
    return {
      ok: true,
      cached: true,
      billing: existingGen.billing,
      pointsCost: existingGen.pointsCost,
      angles: existingGen.angles as ContentAngle[],
    };
  }

  const pricing = await getAiContentPricing();
  const dayBounds = getWibDayRange();

  // Check daily generation cap
  const todayGens = await db
    .select({ id: creatorAiGenerations.id, billing: creatorAiGenerations.billing, status: creatorAiGenerations.status })
    .from(creatorAiGenerations)
    .where(
      and(
        eq(creatorAiGenerations.senderId, senderId),
        gte(creatorAiGenerations.createdAt, dayBounds.start),
        lt(creatorAiGenerations.createdAt, dayBounds.end),
        inArray(creatorAiGenerations.status, ["pending", "succeeded"]),
      ),
    );

  if (todayGens.length >= pricing.dailyCap) {
    throw new ApiError("RATE_LIMITED", {
      message: `Batas kuota harian tercapai (${pricing.dailyCap}x per hari). Silakan kembali besok untuk ide baru!`,
    });
  }

  // Determine if this run is eligible for free daily quota
  const alreadyUsedFreeToday = todayGens.some((g) => g.billing === "free_daily" && g.status === "succeeded");
  const isFreeDaily = !alreadyUsedFreeToday;
  const pointsCost = isFreeDaily ? 0 : pricing.repeatCost;
  const billing = isFreeDaily ? "free_daily" : "points";

  // Step 1: Ensure persona is loaded/cached
  const persona = await ensureCreatorPersona(senderId);

  // Step 2: Atomic Reserve Points (if needed)
  if (pointsCost > 0 && sender.accountId) {
    await chargeAiContentPoints(sender.accountId, pointsCost, "ai_content_generate", idempotencyKey);
  }

  // Step 3: Insert generation record with status 'pending'
  const [genRecord] = await db
    .insert(creatorAiGenerations)
    .values({
      senderId,
      idempotencyKey,
      kind: "generate",
      billing,
      pointsCost,
      status: "pending",
      personaSnapshot: persona.personaSummary,
      createdAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [creatorAiGenerations.senderId, creatorAiGenerations.idempotencyKey],
      set: { status: "pending", billing, pointsCost },
    })
    .returning();

  // Step 4: Call Grok AI
  try {
    const angles = await callGrokForIdeas(persona);

    // Step 5: Settle success
    await db
      .update(creatorAiGenerations)
      .set({
        status: "succeeded",
        angles,
        completedAt: new Date(),
      })
      .where(eq(creatorAiGenerations.id, genRecord.id));

    return {
      ok: true,
      billing,
      pointsCost,
      angles,
      personaStatus: persona.status,
      cachedUntil: persona.expiresAt,
    };
  } catch (err: any) {
    // Step 6: Atomic Refund if failed
    if (pointsCost > 0 && sender.accountId) {
      await refundAiContentPoints(
        sender.accountId,
        pointsCost,
        "ai_content_generate",
        idempotencyKey,
        err?.message || "Generation error",
      );
    }

    await db
      .update(creatorAiGenerations)
      .set({
        status: "failed",
        errorCode: err?.message || "UNKNOWN_ERROR",
        completedAt: new Date(),
      })
      .where(eq(creatorAiGenerations.id, genRecord.id));

    throw err;
  }
}

/**
 * Force refreshes creator persona by fetching recent tweets from X API (cost: 11 points).
 */
export async function forceRefreshCreatorPersona(senderId: string) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  const pricing = await getAiContentPricing();
  const cost = pricing.refreshCost;

  if (cost > 0 && sender.accountId) {
    await chargeAiContentPoints(sender.accountId, cost, "ai_content_refresh_persona");
  }

  try {
    const updated = await ensureCreatorPersona(senderId, true);
    return { ok: true, persona: updated, cost };
  } catch (err: any) {
    if (cost > 0 && sender.accountId) {
      await refundAiContentPoints(sender.accountId, cost, "ai_content_refresh_persona", undefined, err?.message);
    }
    throw err;
  }
}

/**
 * Gets user's overview data for the AI Content tool.
 */
export async function getAiContentOverview(senderId: string) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  const pricing = await getAiContentPricing();
  const dayBounds = getWibDayRange();

  const [persona] = await db
    .select()
    .from(creatorAiPersonas)
    .where(eq(creatorAiPersonas.senderId, senderId))
    .limit(1);

  const todayGens = await db
    .select({
      id: creatorAiGenerations.id,
      billing: creatorAiGenerations.billing,
      status: creatorAiGenerations.status,
      angles: creatorAiGenerations.angles,
      createdAt: creatorAiGenerations.createdAt,
    })
    .from(creatorAiGenerations)
    .where(
      and(
        eq(creatorAiGenerations.senderId, senderId),
        gte(creatorAiGenerations.createdAt, dayBounds.start),
        lt(creatorAiGenerations.createdAt, dayBounds.end),
        eq(creatorAiGenerations.status, "succeeded"),
      ),
    )
    .orderBy(sql`${creatorAiGenerations.createdAt} DESC`);

  const hasUsedFreeToday = todayGens.some((g) => g.billing === "free_daily");
  const remainingGenerations = Math.max(0, pricing.dailyCap - todayGens.length);
  const lastSuccessfulGen = todayGens[0] || null;

  return {
    ok: true,
    pricing,
    freeEligibleToday: !hasUsedFreeToday,
    remainingToday: remainingGenerations,
    dailyCap: pricing.dailyCap,
    persona: persona
      ? {
          status: persona.status,
          fetchedAt: persona.fetchedAt,
          expiresAt: persona.expiresAt,
          sampleCount: Array.isArray(persona.sampleTweets) ? persona.sampleTweets.length : 0,
          summary: persona.personaSummary,
        }
      : null,
    latestIdeas: (lastSuccessfulGen?.angles as ContentAngle[]) || null,
  };
}