import crypto from "node:crypto";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { saveabilityAudits, senders } from "../db/schema.js";
import { env } from "../env.js";
import { chargeAiContentPoints, refundAiContentPoints } from "./currency.js";
import { ApiError } from "./errors.js";
import { getWibDayRange } from "./grok-content.js";

export interface SaveabilityBreakdown {
  utility: number; // 0 - 100 (Weight: 40%)
  specificity: number; // 0 - 100 (Weight: 35%)
  evergreen: number; // 0 - 100 (Weight: 25%)
}

export interface SaveabilityEdit {
  tweetIndex: number;
  line: number;
  problem: string;
  suggestion: string;
}

export interface SaveabilityWarning {
  type: "anti_bait" | "possible_self_repeat" | "too_short" | "generic_template";
  message: string;
}

export interface SaveabilityAuditResult {
  score: number;
  breakdown: SaveabilityBreakdown;
  warnings: SaveabilityWarning[];
  edits: SaveabilityEdit[];
  billing: "free_daily" | "points";
  pointsCost: number;
}

const ANTI_BAIT_PATTERNS = [
  { pattern: /(rt|retweet|like)\s+(jika|kalo|kalau|biar|agar|supaya|setuju)/i, desc: "Pola meminta like/RT paksa ('RT jika setuju')" },
  { pattern: /(komen|komentar|balas)\s+(mau|drop|link|bawah|info)/i, desc: "Pola engagement bait ('komen MAU')" },
  { pattern: /(jangan\s+skip|wajib\s+baca|baca\s+sampai\s+habis|buka\s+thread)/i, desc: "Pola hook cliffhanger kosong" },
  { pattern: /(kamu\s+tim\s+[a-zA-Z0-9_]+\s+atau\s+[a-zA-Z0-9_]+)/i, desc: "Pola dikotomi palsu ('tim A atau tim B') tanpa substansi" },
  { pattern: /(netizen|orang-orang|semua\s+orang)\s+(pada\s+lebay|aneh|bodoh)/i, desc: "Pola amarah kosong (rage-bait tanpa data)" },
];

const UTILITY_PATTERNS = [
  /(\b(cara|tips|panduan|langkah|aturan|rumus|framework|kriteria|metode|checklist|resep)\b)/i,
  /(^|\n)\s*([0-9]+[\.\)]|[-•*])\s+/m,
  /(\b(jangan|hindari|utamakan|coba|fokuskan|gunakan)\b)/i,
];

const SPECIFICITY_PATTERNS = [
  /\b[0-9]+(\.[0-9]+)?(%|k|jt|juta|ribu|rb|jam|menit|hari|minggu|bulan|tahun|x|kali)\b/i,
  /\b(contoh|misalnya|studi kasus|faktanya|hasilnya|buktinya)\b/i,
  /\b(rp|idr|\$)\s*[0-9]+/i,
];

const EPHEMERAL_PATTERNS = [
  /\b(hari ini|tadi pagi|tadi siang|tadi malam|kemarin|barusan|lagi viral|rame di tl|gosip)\b/i,
];

/**
 * Calculates deterministic saveability score and warnings from text.
 */
export function calculateSaveabilityMetrics(text: string): {
  score: number;
  breakdown: SaveabilityBreakdown;
  warnings: SaveabilityWarning[];
} {
  const warnings: SaveabilityWarning[] = [];
  const trimmed = text.trim();

  if (trimmed.length < 25) {
    warnings.push({
      type: "too_short",
      message: "Draf terlalu pendek untuk dianalisis nilai simpannya (minimal 25 karakter).",
    });
  }

  // 1. Anti-bait check
  for (const item of ANTI_BAIT_PATTERNS) {
    if (item.pattern.test(trimmed)) {
      warnings.push({
        type: "anti_bait",
        message: `Terdeteksi pola pemicu spam/bait: ${item.desc}. Ini berisiko menekan jangkauan algoritma X.`,
      });
    }
  }

  // 2. Utility Score (0 - 100, Base 40)
  let utility = 40;
  for (const pattern of UTILITY_PATTERNS) {
    if (pattern.test(trimmed)) utility += 20;
  }
  // Bonus if numbered list or bullet points present
  const listMatches = trimmed.match(/(^|\n)\s*([0-9]+[\.\)]|[-•*])\s+/gm);
  if (listMatches && listMatches.length >= 2) utility += 20;
  utility = Math.min(100, Math.max(15, utility));

  // 3. Specificity Score (0 - 100, Base 35)
  let specificity = 35;
  for (const pattern of SPECIFICITY_PATTERNS) {
    if (pattern.test(trimmed)) specificity += 25;
  }
  const digitMatches = trimmed.match(/[0-9]+/g);
  if (digitMatches && digitMatches.length >= 2) specificity += 15;
  // Penalty for vague corporate fluff
  if (/\b(dalam dunia yang serba cepat|pernahkah anda|semua hal|luar biasa)\b/i.test(trimmed)) {
    specificity -= 20;
  }
  specificity = Math.min(100, Math.max(10, specificity));

  // 4. Evergreen Score (0 - 100, Base 70)
  let evergreen = 70;
  for (const pattern of EPHEMERAL_PATTERNS) {
    if (pattern.test(trimmed)) evergreen -= 25;
  }
  if (/\b(prinsip|fundamental|selalu|kebiasaan|pola pikir|aturan main)\b/i.test(trimmed)) {
    evergreen += 20;
  }
  evergreen = Math.min(100, Math.max(15, evergreen));

  // Final Weighted Score
  const score = Math.round(0.4 * utility + 0.35 * specificity + 0.25 * evergreen);

  return {
    score,
    breakdown: { utility, specificity, evergreen },
    warnings,
  };
}

/**
 * Splits text into individual tweets (separated by double newlines or ---).
 */
export function splitThreadTweets(rawText: string): string[] {
  return rawText
    .split(/\n\s*---\s*\n|\n\s*\n\s*\n/g)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Pinpoints line-by-line edit recommendations.
 */
export async function generateTargetedEdits(
  text: string,
  metrics: { utility: number; specificity: number; evergreen: number },
): Promise<SaveabilityEdit[]> {
  const edits: SaveabilityEdit[] = [];
  const tweets = splitThreadTweets(text);

  // If xAI API key is available, attempt intelligent line-level coaching
  if (env.xaiApiKey) {
    try {
      const prompt = `Anda adalah "Saveability & Bookmark Coach" untuk X (Twitter).
Analisis draf tweet/thread pengguna berikut:
"""
${text}
"""
Metrik skor saat ini: Utilitas=${metrics.utility}/100, Spesifisitas=${metrics.specificity}/100, Evergreen=${metrics.evergreen}/100.

Berikan MAKSIMAL 3-4 rekomendasi edit baris konkret agar audiens terdorong menekan tombol Bookmark (simpan tweet).
Format output WAJIB HANYA berupa JSON murni:
[
  {
    "tweetIndex": 1,
    "line": 2,
    "problem": "Klaim tanpa contoh konkret",
    "suggestion": "Tambahkan 1 angka atau nama studi kasus singkat di baris ini."
  }
]`;

      const res = await fetch(`${env.xaiBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.xaiApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: env.xaiModel || "grok-2",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.3,
        }),
      });

      if (res.ok) {
        const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const raw = json.choices?.[0]?.message?.content?.trim() || "";
        const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        const parsed = JSON.parse(cleaned) as SaveabilityEdit[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.slice(0, 5);
        }
      }
    } catch (err) {
      console.warn("[Saveability] LLM edit generation fallback:", err);
    }
  }

  // Fallback heuristic line diagnostics
  tweets.forEach((tweet, tIdx) => {
    const lines = tweet.split("\n").map((l) => l.trim()).filter(Boolean);
    lines.forEach((line, lIdx) => {
      if (metrics.specificity < 60 && !/[0-9]/.test(line) && line.length > 40 && edits.length < 3) {
        edits.push({
          tweetIndex: tIdx + 1,
          line: lIdx + 1,
          problem: "Klaim masih bersifat umum/abstrak.",
          suggestion: "Sertakan 1 angka, durasi waktu, atau contoh nyata agar terpercaya.",
        });
      } else if (metrics.utility < 60 && edits.length < 3 && lIdx === lines.length - 1) {
        edits.push({
          tweetIndex: tIdx + 1,
          line: lIdx + 1,
          problem: "Belum ada langkah atau kriteria yang bisa dipraktikkan ulang.",
          suggestion: "Tutup dengan checklist 2 poin atau takeaway praktis yang layak di-bookmark.",
        });
      }
    });
  });

  if (edits.length === 0) {
    edits.push({
      tweetIndex: 1,
      line: 1,
      problem: "Struktur draf sudah cukup baik.",
      suggestion: "Pertahankan format ringkas dan fokus pada pembaca yang membutuhkan referensi ini.",
    });
  }

  return edits.slice(0, 4);
}

/**
 * Main Audit Handler for Saveability Coach.
 */
export async function auditSaveabilityDraft(senderId: string, text: string): Promise<SaveabilityAuditResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ApiError("BODY_REQUIRED", { message: "Tempel atau ketik draf tweet terlebih dahulu." });
  }
  if (trimmed.length > 4000) {
    throw new ApiError("BODY_TOO_LONG", { message: "Draf terlalu panjang (maksimal 4.000 karakter / ~15 tweet thread)." });
  }

  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  const dayBounds = getWibDayRange();

  // Check today's audits for free quota
  const todayAudits = await db
    .select({ id: saveabilityAudits.id, billing: saveabilityAudits.billing })
    .from(saveabilityAudits)
    .where(
      and(
        eq(saveabilityAudits.senderId, senderId),
        gte(saveabilityAudits.createdAt, dayBounds.start),
        lt(saveabilityAudits.createdAt, dayBounds.end),
      ),
    );

  const hasUsedFreeToday = todayAudits.some((a) => a.billing === "free_daily");
  const isFreeDaily = !hasUsedFreeToday;
  const pointsCost = isFreeDaily ? 0 : 1; // 1 Poin per audit berulang
  const billing = isFreeDaily ? "free_daily" : "points";

  const inputHash = crypto.createHash("sha256").update(trimmed).digest("hex");

  // Atomic Points Reservation if repeat audit
  if (pointsCost > 0 && sender.accountId) {
    await chargeAiContentPoints(sender.accountId, pointsCost, "saveability_audit", inputHash.slice(0, 16));
  }

  try {
    const { score, breakdown, warnings } = calculateSaveabilityMetrics(trimmed);

    // Check self-repeat with user's past audits
    const [recentIdentical] = await db
      .select({ id: saveabilityAudits.id })
      .from(saveabilityAudits)
      .where(and(eq(saveabilityAudits.senderId, senderId), eq(saveabilityAudits.inputHash, inputHash)))
      .limit(1);

    if (recentIdentical) {
      warnings.push({
        type: "possible_self_repeat",
        message: "Draf ini identik dengan draf yang pernah Anda audit sebelumnya.",
      });
    }

    const edits = await generateTargetedEdits(trimmed, breakdown);

    // Save audit record
    await db.insert(saveabilityAudits).values({
      senderId,
      inputHash,
      inputText: trimmed.slice(0, 2000),
      score,
      breakdown,
      edits,
      warnings,
      billing,
      pointsCost,
      createdAt: new Date(),
    });

    return {
      score,
      breakdown,
      warnings,
      edits,
      billing,
      pointsCost,
    };
  } catch (err: any) {
    // Atomic refund if failure
    if (pointsCost > 0 && sender.accountId) {
      await refundAiContentPoints(sender.accountId, pointsCost, "saveability_audit", inputHash.slice(0, 16), err?.message);
    }
    throw err;
  }
}

/**
 * Returns user overview data for the Saveability Coach card.
 */
export async function getSaveabilityOverview(senderId: string) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!sender) throw new ApiError("AUTH_INVALID");

  const dayBounds = getWibDayRange();

  const todayAudits = await db
    .select({ id: saveabilityAudits.id, billing: saveabilityAudits.billing })
    .from(saveabilityAudits)
    .where(
      and(
        eq(saveabilityAudits.senderId, senderId),
        gte(saveabilityAudits.createdAt, dayBounds.start),
        lt(saveabilityAudits.createdAt, dayBounds.end),
      ),
    );

  const hasUsedFreeToday = todayAudits.some((a) => a.billing === "free_daily");

  const [lastAudit] = await db
    .select()
    .from(saveabilityAudits)
    .where(eq(saveabilityAudits.senderId, senderId))
    .orderBy(desc(saveabilityAudits.createdAt))
    .limit(1);

  return {
    ok: true,
    freeEligibleToday: !hasUsedFreeToday,
    costPerAudit: 1,
    lastAudit: lastAudit
      ? {
          score: lastAudit.score,
          breakdown: lastAudit.breakdown,
          warnings: lastAudit.warnings,
          edits: lastAudit.edits,
          createdAt: lastAudit.createdAt,
        }
      : null,
  };
}