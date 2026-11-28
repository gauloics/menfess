import crypto from "node:crypto";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { creatorAiGenerations, creatorAiPersonas, platformSettings, senders, senderXCredentials } from "../db/schema.js";
import { env } from "../env.js";
import { getAiContentPricing } from "./ai-content-pricing.js";
import { chargeAiContentPoints, refundAiContentPoints } from "./currency.js";
import { ApiError } from "./errors.js";
import { liveSenderXAccess } from "./sender-x.js";

export type ContentAngleType = "humor" | "discussion" | "hot_take";

export interface ContentAngle {
  angle: ContentAngleType;
  title: string;
  hook: string;
  tweetText: string;
  replyBait: string;
  whyItFits: string;
  trendContext: string;
  charCount: number;
}

export interface StyleCard {
  version: 1;
  niche: string;
  theses: string[];
  register: { address: string; formality: "casual" | "neutral" };
  case_mode: "lower" | "sentence";
  punctuation: { emoji: "rare" | "none" | "normal"; exclamation_max: number; ellipsis: "rare" | "normal"; hashtag: "never" };
  particles: { prefer: string[]; avoid: string[] };
  hooks: { allowed_patterns: string[]; banned_openers: string[] };
  negative_space: string[];
}

export interface TrendGateResult {
  decision: "focus" | "connect" | "on_niche";
  trendTitle?: string;
  reason: string;
}

export interface GrokIdeasResult {
  angles: ContentAngle[];
  trendGate: TrendGateResult;
  generationSource: "grok";
  modelUsed: string;
}

export type TrendSafety = "safe" | "caution" | "avoid";
export type TrendSource = "x_trends" | "x_search";
export type TrendMode = "auto" | "x_trends" | "x_search";

export interface TrendOption {
  id: string;
  label: string;
  query: string;
  summary: string;
  whyTrending: string;
  angleHint: string;
  category: "sehari-hari" | "hiburan" | "olahraga" | "kerja" | "hubungan" | "lainnya";
  safety: TrendSafety;
  safetyNote?: string;
  volume: number | null;
  source: TrendSource;
  capturedAt: string;
}

export interface TrendSnapshot {
  slot: string;
  woeid: number;
  source: TrendSource;
  degraded: boolean;
  capturedAt: string;
  expiresAt: string;
  modelUsed: string;
  options: TrendOption[];
}

const DEFAULT_BANNED_OPENERS = [
  "Dalam dunia yang serba cepat",
  "Pernahkah kalian merasa",
  "Sebagai manusia biasa",
  "Tahukah kamu bahwa",
  "Thread ini akan membahas",
];

const inFlightTrendFetch = new Map<string, Promise<TrendSnapshot | null>>();
const INDONESIA_WOEID = 23424846;
const TREND_REFRESH_COOLDOWN_MS = 30 * 60 * 1000;

function getCandidateModels(): string[] {
  return Array.from(
    new Set([env.xaiContentModel, env.xaiCoachModel, env.xaiModel, "grok-3-mini"].filter(Boolean)),
  );
}

export function getWibDayRange(now = new Date()): { start: Date; end: Date } {
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibTime = new Date(now.getTime() + wibOffsetMs);
  const y = wibTime.getUTCFullYear();
  const m = wibTime.getUTCMonth();
  const d = wibTime.getUTCDate();
  return {
    start: new Date(Date.UTC(y, m, d) - wibOffsetMs),
    end: new Date(Date.UTC(y, m, d + 1) - wibOffsetMs),
  };
}

export function getWibDateKey(now = new Date()): string {
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibTime = new Date(now.getTime() + wibOffsetMs);
  const y = wibTime.getUTCFullYear();
  const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wibTime.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getWibTrendSlotKey(now = new Date()): { dateKey: string; slotIndex: number; slotKey: string; expiresAt: string } {
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibTime = new Date(now.getTime() + wibOffsetMs);
  const y = wibTime.getUTCFullYear();
  const m = wibTime.getUTCMonth();
  const d = wibTime.getUTCDate();
  const slotIndex = Math.floor(wibTime.getUTCHours() / 3);
  const dateKey = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const nextSlotUtcMs = Date.UTC(y, m, d, (slotIndex + 1) * 3, 0, 0) - wibOffsetMs;
  return {
    dateKey,
    slotIndex,
    slotKey: `${dateKey}:${slotIndex}`,
    expiresAt: new Date(nextSlotUtcMs).toISOString(),
  };
}

export async function fetchUserOriginalTweets(accessToken: string, xUserId: string): Promise<string[]> {
  const url = `https://api.x.com/2/users/${encodeURIComponent(xUserId)}/tweets?max_results=10&exclude=retweets,replies&tweet.fields=created_at,text`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": "menfess-bot/0.1.0" },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: Array<{ id: string; text: string }> };
    if (!data.data || !Array.isArray(data.data)) return [];
    return data.data.map((t) => t.text.trim()).filter((text) => text.length >= 20 && !/^https?:\/\/\S+$/.test(text));
  } catch (err) {
    console.error(`[X API] Error fetching tweets for ${xUserId}:`, err);
    return [];
  }
}

export function sanitizeTweetWithStyleCard(rawTweet: string, styleCard?: StyleCard | null): string {
  let cleaned = rawTweet.trim().replace(/^["']|["']$/g, "").trim();
  if (!styleCard || styleCard.punctuation?.hashtag === "never") {
    cleaned = cleaned.replace(/#[a-zA-Z0-9_]+/g, "").trim();
  }
  const bannedOpeners = styleCard?.hooks?.banned_openers?.length ? styleCard.hooks.banned_openers : DEFAULT_BANNED_OPENERS;
  for (const banned of bannedOpeners) {
    if (cleaned.toLowerCase().startsWith(banned.toLowerCase())) {
      cleaned = cleaned.slice(banned.length).replace(/^[,:\s]+/, "").trim();
    }
  }
  cleaned = cleaned.replace(/[,.?!~]*\s*(setuju\s*ga\??|gimana\s*menurut\s*kalian\??|komen\s*di\s*bawah\??)\s*$/i, "").trim();
  if (styleCard?.case_mode === "lower") cleaned = cleaned.toLowerCase();
  return cleaned.replace(/[ \t]{2,}/g, " ").trim();
}

export async function extractStyleCardWithGrok(tweets: string[], bio?: string | null): Promise<StyleCard | null> {
  if (!env.xaiApiKey || tweets.length === 0) return null;

  const systemPrompt = "Anda adalah analis gaya bahasa akun X (Twitter) Indonesia. Analisis contoh tweet asli dan bio pengguna, lalu keluarkan JSON StyleCard yang ringkas dan akurat. Output WAJIB berupa JSON murni valid.";
  const userPrompt = `Bio: ${bio || "(kosong)"}
Contoh tweet asli pengguna:
${tweets.slice(0, 10).map((t, i) => `${i + 1}. "${t}"`).join("\n")}

Keluarkan JSON dengan format PERSIS:
{
  "version": 1,
  "niche": "niche utama maks 60 karakter",
  "theses": ["tema/sudut pandang khas 1", "tema/sudut pandang khas 2"],
  "register": { "address": "sapaan dominan (misal: lu/lo, kamu, kalian)", "formality": "casual" },
  "case_mode": "lower | sentence",
  "punctuation": { "emoji": "rare | none | normal", "exclamation_max": 1, "ellipsis": "rare | normal", "hashtag": "never" },
  "particles": { "prefer": ["partikel yang sering dipakai user"], "avoid": ["bestie", "literally", "no cap", "guys sekalian"] },
  "hooks": {
    "allowed_patterns": ["pola pembuka khas user"],
    "banned_openers": ["Dalam dunia yang serba cepat", "Pernahkah kalian merasa", "Sebagai manusia biasa", "Tahukah kamu bahwa", "Thread ini akan membahas"]
  },
  "negative_space": [
    "Dilarang menutup dengan CTA klise 'setuju ga?' atau 'komen di bawah'",
    "Dilarang membuat kalimat motivasi/inspiratif ala motivator",
    "Dilarang memakai hashtag (#)"
  ]
}`;

  const candidateModels = getCandidateModels();
  const totalSignal = AbortSignal.timeout(15000);

  for (const modelName of candidateModels) {
    try {
      const res = await fetch(`${env.xaiBaseUrl}/chat/completions`, {
        method: "POST",
        signal: totalSignal,
        headers: { Authorization: `Bearer ${env.xaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.2,
          max_tokens: 600,
          response_format: { type: "json_object" },
        }),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const raw = json.choices?.[0]?.message?.content?.trim() || "";
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned) as Partial<StyleCard>;
      if (parsed && typeof parsed.niche === "string" && parsed.niche.trim()) {
        return {
          version: 1,
          niche: parsed.niche.trim().slice(0, 80),
          theses: Array.isArray(parsed.theses) && parsed.theses.length > 0
            ? parsed.theses.slice(0, 4).map((t) => String(t).trim()).filter(Boolean)
            : [`Observasi personal seputar ${parsed.niche.trim()}`],
          register: {
            address: String(parsed.register?.address || "kalian").slice(0, 20),
            formality: parsed.register?.formality === "neutral" ? "neutral" : "casual",
          },
          case_mode: parsed.case_mode === "lower" ? "lower" : "sentence",
          punctuation: {
            emoji: parsed.punctuation?.emoji === "none" || parsed.punctuation?.emoji === "normal" ? parsed.punctuation.emoji : "rare",
            exclamation_max: Number.isFinite(Number(parsed.punctuation?.exclamation_max)) ? Number(parsed.punctuation?.exclamation_max) : 1,
            ellipsis: parsed.punctuation?.ellipsis === "rare" ? "rare" : "normal",
            hashtag: "never",
          },
          particles: {
            prefer: Array.isArray(parsed.particles?.prefer) ? parsed.particles.prefer.slice(0, 6).map(String) : [],
            avoid: Array.isArray(parsed.particles?.avoid) && parsed.particles.avoid.length > 0
              ? parsed.particles.avoid.slice(0, 8).map(String)
              : ["bestie", "literally", "no cap", "guys sekalian"],
          },
          hooks: {
            allowed_patterns: Array.isArray(parsed.hooks?.allowed_patterns) && parsed.hooks.allowed_patterns.length > 0
              ? parsed.hooks.allowed_patterns.slice(0, 5).map(String)
              : ["observasi singkat", "pertanyaan santai", "cerita kejadian hari ini"],
            banned_openers: DEFAULT_BANNED_OPENERS,
          },
          negative_space: Array.isArray(parsed.negative_space) && parsed.negative_space.length > 0
            ? parsed.negative_space.slice(0, 6).map(String)
            : ["Dilarang menutup dengan CTA klise 'setuju ga?' atau 'komen di bawah'", "Dilarang membuat kalimat motivasi/inspiratif ala motivator", "Dilarang memakai hashtag (#)"],
        };
      }
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") break;
    }
  }
  return null;
}

function makeTrendOptionId(query: string, slotKey: string, source: TrendSource): string {
  return crypto
    .createHash("sha256")
    .update(`${query.toLowerCase().trim()}|${slotKey}|${source}`)
    .digest("hex")
    .slice(0, 12);
}

function normalizeTrendOptions(
  rawItems: unknown[],
  slotKey: string,
  source: TrendSource,
  capturedAt: string,
  volumeMap?: Map<string, number>,
): TrendOption[] {
  const validCategories = new Set(["sehari-hari", "hiburan", "olahraga", "kerja", "hubungan", "lainnya"]);
  const result: TrendOption[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const safety: TrendSafety =
      obj.safety === "avoid" ? "avoid" : obj.safety === "caution" ? "caution" : "safe";
    if (safety === "avoid") continue;

    const query = String(obj.query || obj.label || "").trim().slice(0, 80);
    const label = String(obj.label || query).trim().slice(0, 28);
    if (query.length < 2 || label.length < 2) continue;

    const categoryRaw = String(obj.category || "lainnya").toLowerCase();
    const category = (validCategories.has(categoryRaw) ? categoryRaw : "lainnya") as TrendOption["category"];
    const volFromObj = Number(obj.volume);
    const volFromMap = volumeMap?.get(query.toLowerCase());
    const volume = Number.isFinite(volFromObj) && volFromObj > 0
      ? Math.round(volFromObj)
      : typeof volFromMap === "number" && volFromMap > 0
        ? Math.round(volFromMap)
        : null;

    result.push({
      id: makeTrendOptionId(query, slotKey, source),
      label,
      query,
      summary: String(obj.summary || `Topik ${label} sedang ramai dibahas di X Indonesia.`).trim().slice(0, 180),
      whyTrending: String(obj.whyTrending || "Sedang banyak dibicarakan warga X saat ini.").trim().slice(0, 180),
      angleHint: String(obj.angleHint || `Tulis sudut pandang santai dan relatable seputar ${label}.`).trim().slice(0, 180),
      category,
      safety,
      safetyNote: safety === "caution" && obj.safetyNote ? String(obj.safetyNote).trim().slice(0, 120) : undefined,
      volume,
      source,
      capturedAt,
    });
    if (result.length >= 8) break;
  }

  return result;
}

export async function fetchRawXTrendsIndonesia(): Promise<Array<{ trend_name: string; tweet_count?: number }> | null> {
  if (!env.xAppBearer) return null;
  try {
    const res = await fetch(`https://api.x.com/2/trends/by/woeid/${INDONESIA_WOEID}`, {
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${env.xAppBearer}`,
        "User-Agent": "menfess-bot/0.1.0",
      },
    });
    if (!res.ok) {
      console.warn(`[LiveTrends] X API Trends returned HTTP ${res.status}`);
      return null;
    }
    const json = (await res.json()) as { data?: Array<{ trend_name?: string; tweet_count?: number }> };
    if (!Array.isArray(json.data) || json.data.length === 0) return null;
    return json.data
      .filter((t) => typeof t.trend_name === "string" && t.trend_name.trim().length > 0)
      .map((t) => ({ trend_name: t.trend_name!.trim(), tweet_count: t.tweet_count }));
  } catch (err) {
    console.warn("[LiveTrends] X API Trends error:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function analyzeXTrendsWithGrok(
  rawTrends: Array<{ trend_name: string; tweet_count?: number }>,
  slotKey: string,
  capturedAt: string,
): Promise<{ options: TrendOption[]; modelUsed: string } | null> {
  if (!env.xaiApiKey || rawTrends.length === 0) return null;

  const volumeMap = new Map<string, number>();
  for (const t of rawTrends) {
    if (typeof t.tweet_count === "number" && t.tweet_count > 0) {
      volumeMap.set(t.trend_name.toLowerCase(), t.tweet_count);
    }
  }

  const trendListText = rawTrends
    .slice(0, 30)
    .map((t, i) => `${i + 1}. ${t.trend_name}${t.tweet_count ? ` (${t.tweet_count} posts)` : ""}`)
    .join("\n");

  const systemPrompt = `Anda adalah kurator tren X (Twitter) Indonesia untuk kreator konten & menfess.
Tugas Anda: Pilih 5 sampai 8 tren yang PALING AMAN, RELATABLE, dan seru untuk dibahas jadi ide tweet dari daftar tren resmi X Indonesia.
FILTER KEAMANAN WAJIB: Tandai "avoid" dan JANGAN pilih topik tragedi/korban jiwa, politik panas/konflik partisan, SARA/agama, atau nama individu yang sedang di-doxxing.
Output WAJIB JSON murni.`;

  const userPrompt = `Daftar tren resmi X Indonesia saat ini:
${trendListText}

Keluarkan JSON murni dengan format PERSIS:
{
  "options": [
    {
      "label": "teks chip singkat maks 28 karakter",
      "query": "nama tren atau topik jelas",
      "summary": "1 kalimat ringkas apa yang sedang terjadi",
      "whyTrending": "1 kalimat kenapa topik ini ramai sekarang",
      "angleHint": "1 kalimat saran sudut tulisan menfess yang relatable",
      "category": "sehari-hari | hiburan | olahraga | kerja | hubungan | lainnya",
      "safety": "safe | caution | avoid",
      "safetyNote": "opsional, hanya jika caution",
      "volume": 12000
    }
  ]
}`;

  const candidateModels = getCandidateModels();
  const signal = AbortSignal.timeout(15000);

  for (const modelName of candidateModels) {
    try {
      const res = await fetch(`${env.xaiBaseUrl}/chat/completions`, {
        method: "POST",
        signal,
        headers: { Authorization: `Bearer ${env.xaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: 900,
          response_format: { type: "json_object" },
        }),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const raw = json.choices?.[0]?.message?.content?.trim() || "";
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned) as { options?: unknown[] };
      if (Array.isArray(parsed.options)) {
        const options = normalizeTrendOptions(parsed.options, slotKey, "x_trends", capturedAt, volumeMap);
        if (options.length > 0) return { options, modelUsed: modelName };
      }
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") break;
    }
  }
  return null;
}

export async function fetchTrendsViaGrokXSearch(
  slotKey: string,
  capturedAt: string,
): Promise<{ options: TrendOption[]; modelUsed: string } | null> {
  if (!env.xaiApiKey) return null;

  const prompt = `Gunakan x_search untuk mencari 5 sampai 6 topik yang sedang ramai dibicarakan di X (Twitter) Indonesia SAAT INI (hari ini).
FILTER KEAMANAN WAJIB: Abaikan tragedi/korban jiwa, politik panas, konflik SARA, dan doxxing.
Keluarkan HANYA JSON murni valid tanpa markdown:
{
  "options": [
    {
      "label": "teks chip singkat maks 28 karakter",
      "query": "topik utama",
      "summary": "1 kalimat ringkas apa yang sedang dibahas",
      "whyTrending": "1 kalimat kenapa ramai saat ini",
      "angleHint": "1 kalimat sudut tulisan santai/relatable",
      "category": "sehari-hari | hiburan | olahraga | kerja | hubungan | lainnya",
      "safety": "safe | caution"
    }
  ]
}`;

  const candidateModels = getCandidateModels();
  const signal = AbortSignal.timeout(20000);

  for (const modelName of candidateModels) {
    try {
      const res = await fetch(`${env.xaiBaseUrl}/responses`, {
        method: "POST",
        signal,
        headers: { Authorization: `Bearer ${env.xaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelName,
          input: prompt,
          tools: [{ type: "x_search" }],
        }),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        output_text?: string;
        output?: Array<{ content?: Array<{ text?: string }> }>;
      };
      const rawText =
        json.output_text ||
        json.output?.flatMap((o) => o.content || []).map((c) => c.text || "").join("\n") ||
        "";
      const match = rawText.match(/\{[\s\S]*\}/);
      if (!match) continue;
      const parsed = JSON.parse(match[0]) as { options?: unknown[] };
      if (Array.isArray(parsed.options)) {
        const options = normalizeTrendOptions(parsed.options, slotKey, "x_search", capturedAt);
        if (options.length > 0) return { options, modelUsed: modelName };
      }
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") break;
    }
  }
  return null;
}

/**
 * Shared Live Trend Snapshot (slot 3 jam WIB, cached in platform_settings).
 * Primary: X API v2 Trends + 1 Grok analysis call.
 * Fallback: xAI Responses API with x_search.
 */
export async function getLiveTrendSnapshot(
  forceRefresh = false,
  mode: TrendMode = "auto",
): Promise<TrendSnapshot | null> {
  const { slotKey, expiresAt } = getWibTrendSlotKey();

  const readCached = async (sourceKey: TrendSource): Promise<TrendSnapshot | null> => {
    const settingKey = `trends:id:${slotKey}:${sourceKey}`;
    try {
      const [cached] = await db.select().from(platformSettings).where(eq(platformSettings.key, settingKey)).limit(1);
      if (cached?.value) {
        const parsed = JSON.parse(cached.value) as TrendSnapshot;
        if (Array.isArray(parsed.options) && parsed.options.length > 0) return parsed;
      }
    } catch (err) {
      console.warn(`[LiveTrends] Failed reading cached ${sourceKey} snapshot:`, err);
    }
    return null;
  };

  const saveCached = async (sourceKey: TrendSource, snapshot: TrendSnapshot) => {
    const settingKey = `trends:id:${slotKey}:${sourceKey}`;
    try {
      await db
        .insert(platformSettings)
        .values({ key: settingKey, value: JSON.stringify(snapshot) })
        .onConflictDoUpdate({ target: platformSettings.key, set: { value: JSON.stringify(snapshot) } });
    } catch (dbErr) {
      console.warn(`[LiveTrends] Failed saving ${sourceKey} snapshot:`, dbErr);
    }
  };

  const fetchForSource = async (sourceKey: TrendSource): Promise<TrendSnapshot | null> => {
    const cachedSnapshot = await readCached(sourceKey);
    if (cachedSnapshot) {
      if (!forceRefresh) return cachedSnapshot;
      const ageMs = Date.now() - new Date(cachedSnapshot.capturedAt).getTime();
      if (Number.isFinite(ageMs) && ageMs < TREND_REFRESH_COOLDOWN_MS) {
        return cachedSnapshot;
      }
    }

    if (!env.xaiApiKey) return cachedSnapshot;

    const lockKey = `${slotKey}:${sourceKey}`;
    const existingFlight = inFlightTrendFetch.get(lockKey);
    if (existingFlight) return existingFlight;

    const flight = (async (): Promise<TrendSnapshot | null> => {
      const capturedAt = new Date().toISOString();
      let snapshot: TrendSnapshot | null = null;

      if (sourceKey === "x_trends") {
        const rawTrends = await fetchRawXTrendsIndonesia();
        if (rawTrends && rawTrends.length > 0) {
          const analyzed = await analyzeXTrendsWithGrok(rawTrends, slotKey, capturedAt);
          if (analyzed && analyzed.options.length > 0) {
            snapshot = {
              slot: slotKey,
              woeid: INDONESIA_WOEID,
              source: "x_trends",
              degraded: false,
              capturedAt,
              expiresAt,
              modelUsed: analyzed.modelUsed,
              options: analyzed.options,
            };
          }
        }
      } else {
        const searchRes = await fetchTrendsViaGrokXSearch(slotKey, capturedAt);
        if (searchRes && searchRes.options.length > 0) {
          snapshot = {
            slot: slotKey,
            woeid: INDONESIA_WOEID,
            source: "x_search",
            degraded: mode === "auto",
            capturedAt,
            expiresAt,
            modelUsed: searchRes.modelUsed,
            options: searchRes.options,
          };
        }
      }

      if (snapshot) {
        await saveCached(sourceKey, snapshot);
        return snapshot;
      }
      return cachedSnapshot;
    })();

    inFlightTrendFetch.set(lockKey, flight);
    try {
      return await flight;
    } finally {
      inFlightTrendFetch.delete(lockKey);
    }
  };

  if (mode === "x_trends") return fetchForSource("x_trends");
  if (mode === "x_search") return fetchForSource("x_search");

  // mode === "auto": try official x_trends first, fallback to x_search
  const primary = await fetchForSource("x_trends");
  if (primary && primary.options.length > 0) return primary;
  return fetchForSource("x_search");
}

export async function ensureCreatorPersona(senderId: string, forceRefresh = false) {
  const [existing] = await db.select().from(creatorAiPersonas).where(eq(creatorAiPersonas.senderId, senderId)).limit(1);
  const now = new Date();
  if (existing && !forceRefresh && existing.expiresAt > now) return existing;

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  const [cred] = await db.select().from(senderXCredentials).where(eq(senderXCredentials.senderId, senderId)).limit(1);
  if (!cred?.xUserId) throw new ApiError("AUTH_X_DENIED", { message: "Akun X belum terhubung." });

  let tweets: string[] = [];
  try {
    const accessToken = await liveSenderXAccess(senderId);
    tweets = await fetchUserOriginalTweets(accessToken, cred.xUserId);
  } catch (err) {
    console.warn(`[Persona] Could not fetch live tweets for ${senderId}:`, err);
  }

  const status = tweets.length === 0 ? "cold_start" : "ready";
  const styleCard = tweets.length > 0 ? await extractStyleCardWithGrok(tweets, sender?.bio) : null;
  const personaSummary = styleCard
    ? {
        tone: styleCard.case_mode === "lower" ? "santai, lowercase aesthetic" : "relatable, ekspresif",
        vocabulary: styleCard.particles.prefer,
        topics: styleCard.theses,
        stylePattern: `register: ${styleCard.register.address}, case: ${styleCard.case_mode}`,
      }
    : {
        tone: "santai kasual",
        vocabulary: [],
        topics: sender?.bio ? [sender.bio.slice(0, 60)] : ["keseharian warga X"],
        stylePattern: status === "cold_start" ? "cold-start (bio)" : "analisis langsung dari tweet terbaru",
      };

  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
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
      set: { bio: sender?.bio ?? null, personaSummary, styleCard, sampleTweets: tweets.slice(0, 8), status, fetchedAt: now, expiresAt, updatedAt: now },
    })
    .returning();

  return saved;
}

export async function callGrokForIdeas(
  persona: typeof creatorAiPersonas.$inferSelect,
  options?: { focus?: string; selectedTrend?: TrendOption | null; dailyTrends?: string[] | null },
): Promise<GrokIdeasResult> {
  if (!env.xaiApiKey) {
    throw new ApiError("INTERNAL_ERROR", {
      message: "Layanan Ide Konten AI belum aktif karena kunci API Grok belum terkonfigurasi (kode: XAI_MISSING_KEY). Poin dan kuota harian Anda tidak dipotong.",
    });
  }

  const styleCard = (persona.styleCard as StyleCard | null) || null;
  const selectedTrend = options?.selectedTrend || null;
  const focus = options?.focus?.trim() || selectedTrend?.query || "";
  const dailyTrends = Array.isArray(options?.dailyTrends) ? options.dailyTrends.filter(Boolean) : [];
  const sampleTweets = Array.isArray(persona.sampleTweets) ? (persona.sampleTweets as string[]) : [];

  const sampleTweetsSnippet = sampleTweets.length > 0
    ? `Contoh tweet asli pengguna (TIRU RITME, DIKSI, & GAYA BAHASA, JANGAN COPY TOPINYA):\n${sampleTweets.slice(0, 8).map((t, i) => `${i + 1}. "${t}"`).join("\n")}`
    : "(Pengguna cold-start. Tulis dengan bahasa X Indonesia yang natural, santai, dan tidak kaku.)";

  const styleBlock = styleCard
    ? `KONTRAK STYLE CARD:
- Niche: ${styleCard.niche}
- Format Huruf (case_mode): ${styleCard.case_mode} (jika 'lower', tulis huruf kecil semua!)
- Sapaan (register.address): '${styleCard.register.address}'
- Partikel disukai: ${styleCard.particles.prefer.join(", ") || "-"}
- Partikel dilarang: ${styleCard.particles.avoid.join(", ")}
- Larangan Keras:
${styleCard.negative_space.map((n) => `  - ${n}`).join("\n")}`
    : `Bio pengguna: ${persona.bio || "(tidak ada bio)"}`;

  const topicInstruction = selectedTrend
    ? `TREN PILIHAN PENGGUNA (PRIORITAS #1): "${selectedTrend.query}".
Konteks tren saat ini: ${selectedTrend.summary}
Kenapa ramai: ${selectedTrend.whyTrending}
Saran sudut menfess: ${selectedTrend.angleHint}
Semua 3 angle WAJIB membahas tren ini dengan memanfaatkan konteks di atas secara natural. Set "trendDecision": "connect" dan "trendTitle": "${selectedTrend.label}".`
    : focus
    ? `FOKUS TOPIK PILIHAN PENGGUNA (PRIORITAS #1): "${focus}". Semua 3 angle WAJIB membahas fokus topik ini dengan sudut pandang yang berbeda. Set "trendDecision": "focus" dan "trendTitle": "${focus}".`
    : dailyTrends.length > 0
      ? `KANDIDAT TREN HARI INI DI X INDONESIA: ${dailyTrends.map((t, i) => `${i + 1}) ${t}`).join(" | ")}. Gunakan salah satu tren HANYA jika benar-benar nyambung dengan gaya/niche pengguna (set "trendDecision": "connect"). Jika tidak nyambung, abaikan tren dan tulis draf murni on-niche (set "trendDecision": "on_niche").`
      : `Tulis 3 draf murni on-niche sesuai persona & keseharian warga X Indonesia (set "trendDecision": "on_niche").`;

  const systemPrompt = `Anda adalah penulis ghostwriter untuk akun X (Twitter) Indonesia. Anda BUKAN bot motivator dan BUKAN akun portal berita.
Tugas Anda: Hasilkan 3 ide draf tweet siap posting yang 100% terdengar alami seperti ditulis sendiri oleh pengguna.

ATURAN KETAT:
- Dilarang memakai pembuka klise ("Pernahkah kalian merasa", "Dalam dunia yang serba cepat", "Sebagai manusia biasa").
- Dilarang memakai hashtag (#) dan CTA klise ("setuju ga?", "komen di bawah").
- Setiap "tweetText" maksimal 260 karakter, langsung siap tempel ke X.
- Output WAJIB berupa JSON murni valid sesuai skema yang diminta.`;

  const userPrompt = `${styleBlock}

${sampleTweetsSnippet}

${topicInstruction}

Keluarkan JSON murni dengan format PERSIS:
{
  "trendDecision": "focus | connect | on_niche",
  "trendTitle": "nama topik/tren jika focus atau connect, kosongkan jika on_niche",
  "trendReason": "1 kalimat alasan pemilihan konteks topik",
  "angles": [
    {
      "angle": "humor",
      "title": "Humor & Relatable",
      "hook": "1 baris pembuka stop-scroll",
      "tweetText": "draf tweet lengkap siap posting maks 260 karakter",
      "replyBait": "1 pertanyaan/pancingan balasan organik (non-klise)",
      "whyItFits": "1 kalimat alasan kenapa cocok dengan gaya/fokus pengguna",
      "trendContext": "konteks singkat topik"
    },
    {
      "angle": "discussion",
      "title": "Pancingan Diskusi",
      "hook": "1 baris pembuka stop-scroll",
      "tweetText": "draf tweet lengkap siap posting maks 260 karakter",
      "replyBait": "1 pertanyaan/pancingan balasan organik (non-klise)",
      "whyItFits": "1 kalimat alasan kenapa cocok dengan gaya/fokus pengguna",
      "trendContext": "konteks singkat topik"
    },
    {
      "angle": "hot_take",
      "title": "Hot Take / Opini",
      "hook": "1 baris pembuka stop-scroll",
      "tweetText": "draf tweet lengkap siap posting maks 260 karakter",
      "replyBait": "1 pertanyaan/pancingan balasan organik (non-klise)",
      "whyItFits": "1 kalimat alasan kenapa cocok dengan gaya/fokus pengguna",
      "trendContext": "konteks singkat topik"
    }
  ]
}`;

  const candidateModels = getCandidateModels();
  const totalSignal = AbortSignal.timeout(22000);
  let lastErrorCode = "XAI_UNAVAILABLE";

  for (const modelName of candidateModels) {
    try {
      const res = await fetch(`${env.xaiBaseUrl}/chat/completions`, {
        method: "POST",
        signal: totalSignal,
        headers: { Authorization: `Bearer ${env.xaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.6,
          max_tokens: 1000,
          response_format: { type: "json_object" },
        }),
      });

      if (!res.ok) {
        lastErrorCode = `XAI_HTTP_${res.status}`;
        console.warn(`[GrokContent] Model ${modelName} failed with HTTP ${res.status}`);
        continue;
      }

      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const rawContent = json.choices?.[0]?.message?.content?.trim() || "";
      const cleaned = rawContent.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();

      let parsed: { trendDecision?: string; trendTitle?: string; trendReason?: string; angles?: Array<Partial<ContentAngle>> };
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        lastErrorCode = "XAI_INVALID_JSON";
        console.warn(`[GrokContent] Model ${modelName} returned invalid JSON`);
        continue;
      }

      if (!Array.isArray(parsed.angles) || parsed.angles.length < 3) {
        lastErrorCode = "XAI_INCOMPLETE_ANGLES";
        continue;
      }

      const defaultAngles: Array<{ angle: ContentAngleType; title: string }> = [
        { angle: "humor", title: "Humor & Relatable" },
        { angle: "discussion", title: "Pancingan Diskusi" },
        { angle: "hot_take", title: "Hot Take / Opini" },
      ];

      const validated: ContentAngle[] = parsed.angles.slice(0, 3).map((item, idx) => {
        const def = defaultAngles[idx];
        const angleType: ContentAngleType =
          item.angle === "humor" || item.angle === "discussion" || item.angle === "hot_take" ? item.angle : def.angle;
        const tweetText = sanitizeTweetWithStyleCard(String(item.tweetText || ""), styleCard).slice(0, 280);
        const hook = sanitizeTweetWithStyleCard(String(item.hook || tweetText.split("\n")[0] || ""), styleCard).slice(0, 140);
        const replyBait = sanitizeTweetWithStyleCard(String(item.replyBait || ""), styleCard).slice(0, 160);
        const whyItFits = String(item.whyItFits || "Selaras dengan gaya dan konteks akun Anda.").trim().slice(0, 180);
        const trendContext = String(item.trendContext || (focus ? `Fokus topik: ${focus}` : "Konteks obrolan X Indonesia.")).trim().slice(0, 160);

        return {
          angle: angleType,
          title: String(item.title || def.title).trim().slice(0, 50),
          hook,
          tweetText,
          replyBait,
          whyItFits,
          trendContext,
          charCount: tweetText.length,
        };
      });

      if (validated.some((a) => a.tweetText.length < 10)) {
        lastErrorCode = "XAI_EMPTY_DRAFT";
        continue;
      }

      const decision: TrendGateResult["decision"] = focus ? "focus" : parsed.trendDecision === "connect" ? "connect" : "on_niche";
      const trendGate: TrendGateResult = {
        decision,
        trendTitle: focus || (parsed.trendTitle ? String(parsed.trendTitle).trim().slice(0, 100) : undefined),
        reason: String(parsed.trendReason || "").trim().slice(0, 200) || (focus ? `Ide difokuskan pada topik "${focus}".` : "Ditulis sesuai konteks akun Anda."),
      };

      return { angles: validated, trendGate, generationSource: "grok", modelUsed: modelName };
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        lastErrorCode = "XAI_TIMEOUT";
        break;
      }
      lastErrorCode = "XAI_NETWORK_ERROR";
      console.warn(`[GrokContent] Model ${modelName} error:`, err instanceof Error ? err.message : err);
    }
  }

  throw new ApiError("INTERNAL_ERROR", {
    message: `Layanan AI Grok sedang tidak dapat dijangkau (kode: ${lastErrorCode}). Poin dan kuota harian Anda tidak dipotong.`,
  });
}

export async function generateDailyContentIdeas(senderId: string, idempotencyKey: string, focus?: string, selectedTrendId?: string, trendMode: TrendMode = "auto") {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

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
      generationSource: "grok" as const,
      angles: existingGen.angles as ContentAngle[],
    };
  }

  const pricing = await getAiContentPricing();
  const dayBounds = getWibDayRange();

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

  const alreadyUsedFreeToday = todayGens.some((g) => g.billing === "free_daily" && g.status === "succeeded");
  const isFreeDaily = !alreadyUsedFreeToday;
  const pointsCost = isFreeDaily ? 0 : pricing.repeatCost;
  const billing = isFreeDaily ? "free_daily" : "points";

  const persona = await ensureCreatorPersona(senderId);

  if (pointsCost > 0 && sender.accountId) {
    await chargeAiContentPoints(sender.accountId, pointsCost, "ai_content_generate", idempotencyKey);
  }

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

  try {
    const cleanFocus = focus?.trim() || undefined;
    const trendSnapshot = !cleanFocus || selectedTrendId ? await getLiveTrendSnapshot(false, trendMode) : null;
    const selectedTrend = selectedTrendId && trendSnapshot
      ? trendSnapshot.options.find((o) => o.id === selectedTrendId) ?? null
      : null;
    const { angles, trendGate, generationSource, modelUsed } = await callGrokForIdeas(persona, {
      focus: cleanFocus,
      selectedTrend,
      dailyTrends: trendSnapshot?.options.map((o) => o.label) ?? null,
    });

    await db
      .update(creatorAiGenerations)
      .set({ status: "succeeded", angles, completedAt: new Date() })
      .where(eq(creatorAiGenerations.id, genRecord.id));

    return {
      ok: true,
      billing,
      pointsCost,
      angles,
      trendGate,
      generationSource,
      modelUsed,
      personaStatus: persona.status,
      cachedUntil: persona.expiresAt,
    };
  } catch (err: any) {
    if (pointsCost > 0 && sender.accountId) {
      await refundAiContentPoints(sender.accountId, pointsCost, "ai_content_generate", idempotencyKey, err?.message || "Generation error");
    }
    await db
      .update(creatorAiGenerations)
      .set({ status: "failed", errorCode: err?.message || "UNKNOWN_ERROR", completedAt: new Date() })
      .where(eq(creatorAiGenerations.id, genRecord.id));
    throw err;
  }
}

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

export async function getAiContentOverview(senderId: string) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  const pricing = await getAiContentPricing();
  const dayBounds = getWibDayRange();
  const [persona] = await db.select().from(creatorAiPersonas).where(eq(creatorAiPersonas.senderId, senderId)).limit(1);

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
