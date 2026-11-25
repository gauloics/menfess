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

export interface StyleCard {
  version: 1;
  niche: string;
  theses: string[];
  register: {
    address: string;
    formality: "casual" | "neutral";
  };
  case_mode: "lower" | "sentence";
  punctuation: {
    emoji: "rare" | "none" | "normal";
    exclamation_max: number;
    ellipsis: "rare" | "normal";
    hashtag: "never";
  };
  particles: {
    prefer: string[];
    avoid: string[];
  };
  hooks: {
    allowed_patterns: string[];
    banned_openers: string[];
  };
  negative_space: string[];
}

export interface TrendGateResult {
  decision: "connect" | "on_niche";
  trendTitle?: string;
  reason: string;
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
 * Extracts a deterministic Style Card from sample tweets and bio.
 */
export function extractStyleCardLocally(tweets: string[], bio?: string | null): StyleCard {
  const isColdStart = tweets.length === 0;
  const sampleCombined = tweets.join(" ");

  // 1. Detect Case Mode: if > 60% tweets don't start with uppercase or are lowercase
  const lowercaseCount = tweets.filter((t) => t === t.toLowerCase() || !/^[A-Z]/.test(t)).length;
  const isLowercaseAesthetic = !isColdStart && lowercaseCount / tweets.length >= 0.5;

  // 2. Detect Register & Address
  const usesGue = /\b(gue|gw|lu|elo)\b/i.test(sampleCombined);
  const usesAku = /\b(aku|kamu)\b/i.test(sampleCombined);
  const address = usesGue ? "lu/lo" : usesAku ? "kamu" : "kalian";

  // 3. Detect Preferred Particles
  const preferParticles: string[] = [];
  if (/\bwkwk\b/i.test(sampleCombined)) preferParticles.push("wkwk");
  if (/\b(bjir|anjir)\b/i.test(sampleCombined)) preferParticles.push("bjir");
  if (/\b(sih|deh|kok)\b/i.test(sampleCombined)) preferParticles.push("sih", "deh");
  if (preferParticles.length === 0) preferParticles.push("sih", "wkwk");

  // 4. Formulate Theses & Niche
  const niche = bio ? bio.slice(0, 40) : "keseharian & obrolan santai";
  const theses: string[] = [];
  if (tweets.length > 0) {
    theses.push(`Gaya observasi personal seputar ${niche}`);
    if (tweets.some((t) => t.includes("?"))) theses.push("Suka melempar pertanyaan santai ke audiens");
  } else {
    theses.push("Curhat & pandangan santai warga X");
  }

  return {
    version: 1,
    niche,
    theses,
    register: {
      address,
      formality: "casual",
    },
    case_mode: isLowercaseAesthetic ? "lower" : "sentence",
    punctuation: {
      emoji: "rare",
      exclamation_max: 1,
      ellipsis: "normal",
      hashtag: "never",
    },
    particles: {
      prefer: preferParticles,
      avoid: ["bestie", "literally", "no cap", "guys sekalian"],
    },
    hooks: {
      allowed_patterns: ["observasi singkat", "pertanyaan santai", "cerita kejadian hari ini"],
      banned_openers: [
        "Dalam dunia yang serba cepat",
        "Pernahkah kalian merasa",
        "Sebagai manusia biasa",
        "Tahukah kamu bahwa",
        "Thread ini akan membahas",
      ],
    },
    negative_space: [
      "Dilarang menutup dengan CTA klise 'setuju ga?' atau 'komen di bawah'",
      "Dilarang membuat kalimat motivasi/inspiratif ala motivator",
      "Dilarang memakai hashtag (#)",
      "Dilarang memakai pembuka klise 'Pernahkah kalian'",
    ],
  };
}

/**
 * Trend Gate: Fail-closed logic.
 * Only connects if trend meaningfully matches user niche/theses.
 */
export function evaluateTrendGate(styleCard: StyleCard): TrendGateResult {
  const nicheLower = styleCard.niche.toLowerCase();

  // Curated active pulse angles in X Indonesia
  const candidateTrends = [
    { tag: "Dinamika Kerja & Lembur", keywords: ["kerja", "kantor", "karir", "gaji", "bos", "scbd", "hustle", "budak"] },
    { tag: "Cuaca & Realitas Kosan", keywords: ["hujan", "kos", "kuliah", "mahasiswa", "kampus", "tugas", "tidur"] },
    { tag: "Gaya Hidup & Self Reward", keywords: ["jajan", "kopi", "liburan", "healing", "belanja", "dompet", "makan"] },
  ];

  for (const c of candidateTrends) {
    if (c.keywords.some((kw) => nicheLower.includes(kw))) {
      return {
        decision: "connect",
        trendTitle: c.tag,
        reason: `Topik tren '${c.tag}' cocok dengan niche '${styleCard.niche}'.`,
      };
    }
  }

  // Fail-closed fallback: purely on-niche without forcing a trend
  return {
    decision: "on_niche",
    reason: "Tidak ada tren hari ini yang nyambung murni dengan niche pengguna. Menulis draf on-niche asli.",
  };
}

/**
 * Deterministic post-validator: enforces StyleCard rules on raw LLM output.
 */
export function sanitizeTweetWithStyleCard(rawTweet: string, styleCard: StyleCard): string {
  let cleaned = rawTweet.trim();

  // 1. Strip unwanted quotes
  cleaned = cleaned.replace(/^["']|["']$/g, "").trim();

  // 2. Strip hashtags if hashtag === "never"
  if (styleCard.punctuation.hashtag === "never") {
    cleaned = cleaned.replace(/#[a-zA-Z0-9_]+/g, "").trim();
  }

  // 3. Strip banned openers
  for (const banned of styleCard.hooks.banned_openers) {
    if (cleaned.toLowerCase().startsWith(banned.toLowerCase())) {
      cleaned = cleaned.slice(banned.length).replace(/^[,:\s]+/, "").trim();
    }
  }

  // 4. Strip robotic CTA endings
  cleaned = cleaned.replace(/[,.?!~]*\s*(setuju\s*ga\??|gimana\s*menurut\s*kalian\??|komen\s*di\s*bawah\??)\s*$/i, "").trim();

  // 5. Apply Lowercase Aesthetic if enabled
  if (styleCard.case_mode === "lower") {
    cleaned = cleaned.toLowerCase();
  }

  return cleaned;
}

/**
 * Ensures creator persona & StyleCard is cached in database with 7-day TTL.
 */
export async function ensureCreatorPersona(senderId: string, forceRefresh = false) {
  const [existing] = await db
    .select()
    .from(creatorAiPersonas)
    .where(eq(creatorAiPersonas.senderId, senderId))
    .limit(1);

  const now = new Date();
  if (existing && !forceRefresh && existing.expiresAt > now && existing.styleCard) {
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
  const styleCard = extractStyleCardLocally(tweets, sender?.bio);
  const personaSummary = {
    tone: styleCard.case_mode === "lower" ? "santai, lowercase aesthetic" : "relatable, ekspresif",
    vocabulary: styleCard.particles.prefer,
    topics: styleCard.theses,
    stylePattern: `register: ${styleCard.register.address}, case: ${styleCard.case_mode}`,
  };
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // TTL 7 Hari

  const [saved] = await db
    .insert(creatorAiPersonas)
    .values({
      senderId,
      xUserId: cred.xUserId,
      bio: sender?.bio ?? null,
      locationHint: null,
      personaSummary,
      styleCard,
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
        styleCard,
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
 * Call xAI Grok API with StyleCard, Trend Gate, and REJECT_VOICE injection.
 */
export async function callGrokForIdeas(
  persona: typeof creatorAiPersonas.$inferSelect,
): Promise<{ angles: ContentAngle[]; trendGate: TrendGateResult }> {
  const apiKey = env.xaiApiKey;
  const styleCard: StyleCard = (persona.styleCard as StyleCard) || extractStyleCardLocally(
    (persona.sampleTweets as string[]) || [],
    persona.bio,
  );

  const trendGate = evaluateTrendGate(styleCard);

  // Fallback high-quality template generator if no API key is provided (for dev/offline)
  if (!apiKey) {
    console.warn("[Grok] XAI_API_KEY is not set. Generating fallback StyleCard ideas.");
    const rawAngles: ContentAngle[] = [
      {
        angle: "humor",
        title: "Humor & Relatable",
        tweetText: "pagi-pagi niat mau produktif, eh malah overthinking scroll tl sejam wkwk. emang kasur punya gravitasi sendiri ðŸ˜­",
        trendContext: trendGate.decision === "connect" ? `Terkait tren ${trendGate.trendTitle}` : "On-niche keseharian warga X.",
      },
      {
        angle: "discussion",
        title: "Pancingan Diskusi",
        tweetText: "kalian kalau lagi capek mental biasanya pelariannya ke mana deh? jajan kopi kekinian, motoran random malam-malam, atau tidur 12 jam?",
        trendContext: "Memicu obrolan santai antar sesama pengguna.",
      },
      {
        angle: "hot_take",
        title: "Hot Take / Opini",
        tweetText: "ga semua hal yang lagi viral harus dikomentarin. kadang diem sambil makan mie kuah hangat jauh lebih menyehatkan jiwa dan raga.",
        trendContext: "Opini orisinal tentang menjaga ketenangan pikiran.",
      },
    ];
    const sanitized = rawAngles.map((a) => ({
      ...a,
      tweetText: sanitizeTweetWithStyleCard(a.tweetText, styleCard),
    }));
    return { angles: sanitized, trendGate };
  }

  const sampleTweetsSnippet = Array.isArray(persona.sampleTweets) && persona.sampleTweets.length > 0
    ? `Contoh tweet asli pengguna sebelumnya (TIRU RITME DAN GAYA, JANGAN COPY TOPINYA):\n${persona.sampleTweets.map((t, i) => `${i + 1}. "${t}"`).join("\n")}`
    : `(Pengguna cold-start. Tulis dengan gaya santai kasual sesuai Style Card.)`;

  const trendInstruction = trendGate.decision === "connect"
    ? `KENDARAAN TREN HARI INI: '${trendGate.trendTitle}'. Gunakan tren ini HANYA sebagai jembatan untuk membicarakan tesis pengguna. Jangan mengomentari tren seperti akun portal berita!`
    : `KEPUTUSAN TREN: ON-NICHE (Tidak ada tren yang cocok hari ini). Tulis draf murni dari niche & tesis pengguna tanpa menyebut atau memaksakan nama tren!`;

  const systemPrompt = `Anda adalah peniru gaya penulisan akun X (Twitter) Indonesia. Anda BUKAN bot motivator dan BUKAN akun berita viral.
Tugas Anda: Hasilkan 3 ide draf tweet yang 100% TERDENGAR SEPERTI DITULIS SENDIRI OLEH PENGGUNA ini.

KONTRAK STYLE CARD WAJIB:
- Format Huruf (case_mode): ${styleCard.case_mode} (jika 'lower', tulis huruf kecil semua!).
- Sapaan Pengguna (register.address): '${styleCard.register.address}'.
- Partikel yang disukai: ${styleCard.particles.prefer.join(", ")}.
- Partikel yang DILARANG: ${styleCard.particles.avoid.join(", ")}.
- Larangan Keras (Negative Space):
${styleCard.negative_space.map((n) => `- ${n}`).join("\n")}

[CONTOH REJECT_VOICE - CONTOH INI GAGAL DAN DILARANG DITIRU]:
"Pernahkah kalian merasa capek tapi harus tetap semangat? Sebagai pejuang kehidupan, kita harus ingat pentingnya self-love. Setuju ga bestie? âœ¨ #Semangat"
Alasan DITOLAK: Pembuka klise 'Pernahkah kalian', gaya motivator palsu, sapaan 'bestie', CTA 'setuju ga', dan memakai hashtag.

${trendInstruction}

Format output WAJIB HANYA berupa JSON murni (array 3 objek) tanpa penjelasan markdown apapun:
[
  {
    "angle": "humor",
    "title": "Humor & Relatable",
    "tweetText": "teks tweet maks 260 karakter",
    "trendContext": "alasan kaitan topik"
  },
  {
    "angle": "discussion",
    "title": "Pancingan Diskusi",
    "tweetText": "teks tweet pancingan obrolan",
    "trendContext": "alasan kaitan topik"
  },
  {
    "angle": "hot_take",
    "title": "Hot Take / Opini",
    "tweetText": "teks tweet opini santai",
    "trendContext": "alasan kaitan topik"
  }
]`;

  const userPrompt = `Style Card Niche: ${styleCard.niche}
${sampleTweetsSnippet}

Tulis 3 draf tweet terbaik yang mematuhi Style Card!`;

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
        temperature: 0.7,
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

  // Parse JSON response safely & apply deterministic post-validation
  try {
    const cleaned = rawContent.replace(/^\`\`\`json\s*/i, "").replace(/\`\`\`$/i, "").trim();
    const parsed = JSON.parse(cleaned) as ContentAngle[];
    if (Array.isArray(parsed) && parsed.length >= 3) {
      const validated = parsed.slice(0, 3).map((a) => ({
        ...a,
        tweetText: sanitizeTweetWithStyleCard(a.tweetText, styleCard),
      }));
      return { angles: validated, trendGate };
    }
  } catch (err) {
    console.warn("[Grok Parser] Failed to parse strict JSON from Grok, returning formatted fallback:", rawContent);
  }

  return {
    angles: [
      {
        angle: "humor",
        title: "Humor & Relatable",
        tweetText: sanitizeTweetWithStyleCard(rawContent.slice(0, 240) || "hari ini rasanya pengen cepet-cepet weekend wkwk ðŸ˜´", styleCard),
        trendContext: "Konteks santai keseharian warga X.",
      },
      {
        angle: "discussion",
        title: "Pancingan Diskusi",
        tweetText: sanitizeTweetWithStyleCard("kalian tipe orang yang kalau ada masalah cerita ke temen atau mendem sendiri sampai lupa?", styleCard),
        trendContext: "Engagement interaktif.",
      },
      {
        angle: "hot_take",
        title: "Hot Take / Opini",
        tweetText: sanitizeTweetWithStyleCard("ga semua chat harus dibales detik itu juga. menjaga ketenangan pikiran itu hak asasi.", styleCard),
        trendContext: "Opini seputar batasan digital.",
      },
    ],
    trendGate,
  };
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

  // Step 1: Ensure persona & StyleCard is loaded/cached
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

  // Step 4: Call Grok AI with StyleCard & Trend Gate
  try {
    const { angles, trendGate } = await callGrokForIdeas(persona);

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
      trendGate,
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
          styleCard: persona.styleCard,
        }
      : null,
    latestIdeas: (lastSuccessfulGen?.angles as ContentAngle[]) || null,
  };
}
