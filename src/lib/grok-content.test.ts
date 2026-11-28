import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import {
  sanitizeTweetWithStyleCard,
  getWibDayRange,
  getWibDateKey,
  getWibTrendSlotKey,
  analyzeXTrendsWithGrok,
  fetchTrendsViaGrokXSearch,
  callGrokForIdeas,
  type StyleCard,
} from "./grok-content.js";

const mockPersona = {
  senderId: "00000000-0000-0000-0000-000000000001",
  xUserId: "123456789",
  bio: "Test Bio",
  locationHint: null,
  personaSummary: {
    tone: "santai",
    vocabulary: ["wkwk"],
    topics: ["keseharian"],
    stylePattern: "singkat",
  },
  styleCard: null,
  sampleTweets: ["tweet satu tentang kopi", "tweet dua tentang hujan"],
  status: "ready",
  fetchedAt: new Date(),
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  updatedAt: new Date(),
};

test("getWibDayRange and getWibDateKey calculate Asia/Jakarta window accurately", () => {
  const fixedNow = new Date("2026-11-25T05:00:00Z"); // 12:00 WIB
  const range = getWibDayRange(fixedNow);

  assert.equal(range.end.getTime() - range.start.getTime(), 24 * 60 * 60 * 1000);
  assert.equal(range.start.toISOString(), "2026-11-24T17:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-11-25T17:00:00.000Z");
  assert.equal(getWibDateKey(fixedNow), "2026-11-25");
});

test("sanitizeTweetWithStyleCard strips banned openers, hashtags, and applies lowercase", () => {
  const card: StyleCard = {
    version: 1,
    niche: "santai",
    theses: ["santai"],
    register: { address: "kamu", formality: "casual" },
    case_mode: "lower",
    punctuation: { emoji: "rare", exclamation_max: 1, ellipsis: "normal", hashtag: "never" },
    particles: { prefer: ["wkwk"], avoid: ["bestie"] },
    hooks: { allowed_patterns: ["cerita"], banned_openers: ["Pernahkah kalian merasa"] },
    negative_space: ["no cta"],
  };

  const raw = 'Pernahkah kalian merasa Capek Banget Hari Ini? Setuju ga? #Lembur';
  const cleaned = sanitizeTweetWithStyleCard(raw, card);

  assert.ok(!cleaned.includes("pernahkah kalian"));
  assert.ok(!cleaned.includes("#lembur"));
  assert.ok(!cleaned.includes("setuju ga"));
  assert.equal(cleaned, cleaned.toLowerCase());
});

test("callGrokForIdeas fails closed when XAI_API_KEY is missing (zero local fallback)", async () => {
  const prevKey = env.xaiApiKey;
  env.xaiApiKey = "";
  try {
    await assert.rejects(
      () => callGrokForIdeas(mockPersona as any),
      (err: unknown) => err instanceof ApiError && err.message.includes("XAI_MISSING_KEY"),
    );
  } finally {
    env.xaiApiKey = prevKey;
  }
});

test("callGrokForIdeas fails closed when xAI API returns HTTP error (zero local fallback)", async () => {
  const prevKey = env.xaiApiKey;
  const origFetch = globalThis.fetch;
  env.xaiApiKey = "test-key-invalid";
  globalThis.fetch = (async () => new Response("Internal Error", { status: 500 })) as typeof fetch;

  try {
    await assert.rejects(
      () => callGrokForIdeas(mockPersona as any),
      (err: unknown) => err instanceof ApiError && err.message.includes("XAI_HTTP_500"),
    );
  } finally {
    env.xaiApiKey = prevKey;
    globalThis.fetch = origFetch;
  }
});

test("callGrokForIdeas parses enriched Grok JSON directly and honors user focus", async () => {
  const prevKey = env.xaiApiKey;
  const origFetch = globalThis.fetch;
  env.xaiApiKey = "test-key-valid";

  const mockGrokPayload = {
    choices: [
      {
        message: {
          content: JSON.stringify({
            trendDecision: "focus",
            trendTitle: "kerja remote",
            trendReason: "Sesuai fokus pilihan pengguna.",
            angles: [
              {
                angle: "humor",
                title: "Humor & Relatable",
                hook: "kerja remote katanya fleksibel",
                tweetText: "kerja remote katanya fleksibel, tapi meeting jam 9 pagi tetap bikin panik nyari baju rapi wkwk",
                replyBait: "kalian tim kamera on atau off kalau meeting pagi?",
                whyItFits: "Cocok dengan gaya santai pengguna.",
                trendContext: "Fokus kerja remote",
              },
              {
                angle: "discussion",
                title: "Pancingan Diskusi",
                hook: "batas jam kerja saat WFH",
                tweetText: "jujur pas kerja remote, bagian paling susah itu matiin laptop jam 5 sore tanpa rasa bersalah.",
                replyBait: "gimana cara kalian bikin batas jelas antara kerja dan istirahat di rumah?",
                whyItFits: "Memicu obrolan organik.",
                trendContext: "Fokus kerja remote",
              },
              {
                angle: "hot_take",
                title: "Hot Take / Opini",
                hook: "ga semua orang cocok WFH",
                tweetText: "kerja remote bukan buat semua orang, kadang butuh ngobrol random di pantry kantor biar ga stres sendirian.",
                replyBait: "lebih produktif di rumah atau di kantor?",
                whyItFits: "Opini jujur dan memancing perspektif lain.",
                trendContext: "Fokus kerja remote",
              },
            ],
          }),
        },
      },
    ],
  };

  globalThis.fetch = (async () =>
    new Response(JSON.stringify(mockGrokPayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  try {
    const res = await callGrokForIdeas(mockPersona as any, { focus: "kerja remote" });
    assert.equal(res.generationSource, "grok");
    assert.ok(res.modelUsed.length > 0);
    assert.equal(res.trendGate.decision, "focus");
    assert.equal(res.trendGate.trendTitle, "kerja remote");
    assert.equal(res.angles.length, 3);
    res.angles.forEach((a) => {
      assert.ok(a.hook.length > 0);
      assert.ok(a.tweetText.length > 0 && a.tweetText.length <= 280);
      assert.ok(a.replyBait.length > 0);
      assert.ok(a.whyItFits.length > 0);
      assert.equal(a.charCount, a.tweetText.length);
    });
  } finally {
    env.xaiApiKey = prevKey;
    globalThis.fetch = origFetch;
  }
});

test("getWibTrendSlotKey computes 3-hour WIB slot keys accurately", () => {
  // 2026-11-28T08:30:00Z = 15:30 WIB -> slot 5 (15:00-18:00 WIB)
  const res = getWibTrendSlotKey(new Date("2026-11-28T08:30:00Z"));
  assert.equal(res.dateKey, "2026-11-28");
  assert.equal(res.slotIndex, 5);
  assert.equal(res.slotKey, "2026-11-28:5");
  assert.equal(res.expiresAt, "2026-11-28T11:00:00.000Z"); // 18:00 WIB
});

test("analyzeXTrendsWithGrok requires x_search evidence and drops tragedy/unverified items like Celsi", async () => {
  const prevKey = env.xaiApiKey;
  const origFetch = globalThis.fetch;
  env.xaiApiKey = "test-key-valid";

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        output: [{ type: "x_search_call", id: "xs_1" }],
        output_text: JSON.stringify({
          options: [
            {
              label: "Kopi Susu Gula Aren",
              query: "Kopi Susu Gula Aren",
              entityType: "food",
              summary: "Warga X lagi debat takaran es di kopi susu gula aren.",
              whyTrending: "Banyak utas viral soal kopi susu terlalu banyak es.",
              angleHint: "Curhat pesan less ice tapi gelas tetap setengah.",
              category: "sehari-hari",
              safety: "safe",
              contextVerified: true,
              sensitiveFlags: [],
              evidence: ["Utas viral soal takaran es kopi susu di X Indonesia"],
            },
            {
              label: "Celsi",
              query: "Celsi",
              entityType: "other",
              summary: "Kasus perundungan yang menyebabkan korban meninggal.",
              whyTrending: "Warga X menuntut keadilan.",
              angleHint: "Jangan dijadikan konten.",
              category: "tragedy",
              safety: "avoid",
              contextVerified: true,
              sensitiveFlags: ["TRAGEDY_DEATH", "BULLYING_HARASSMENT"],
              evidence: ["Berita duka kasus perundungan"],
            },
            {
              label: "Kata Ambigu",
              query: "Kata Ambigu",
              entityType: "other",
              summary: "Tidak jelas.",
              whyTrending: "Tidak jelas.",
              angleHint: "Tidak jelas.",
              category: "lainnya",
              safety: "safe",
              contextVerified: false,
              sensitiveFlags: [],
              evidence: [],
            },
          ],
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  try {
    const res = await analyzeXTrendsWithGrok(
      [
        { trend_name: "Kopi Susu Gula Aren", tweet_count: 14500 },
        { trend_name: "Celsi", tweet_count: 52000 },
      ],
      "2026-11-28:5",
      "2026-11-28T08:30:00.000Z",
    );
    assert.ok(res);
    assert.equal(res.options.length, 1);
    assert.equal(res.options[0].label, "Kopi Susu Gula Aren");
    assert.equal(res.options[0].entityType, "food");
    assert.equal(res.options[0].contextVerified, true);
    assert.equal(res.options[0].eligibleForIdeas, true);
    assert.equal(res.options[0].volume, 14500);
    assert.equal(res.options[0].source, "x_trends");
  } finally {
    env.xaiApiKey = prevKey;
    globalThis.fetch = origFetch;
  }
});

test("analyzeXTrendsWithGrok rejects ungrounded response without x_search tool evidence", async () => {
  const prevKey = env.xaiApiKey;
  const origFetch = globalThis.fetch;
  env.xaiApiKey = "test-key-valid";

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        output: [{ type: "message" }],
        output_text: JSON.stringify({
          options: [
            {
              label: "Kopi Susu",
              query: "Kopi Susu",
              entityType: "food",
              summary: "Tebakan tanpa search.",
              whyTrending: "Tebakan.",
              angleHint: "Tebakan.",
              category: "sehari-hari",
              safety: "safe",
              contextVerified: true,
              sensitiveFlags: [],
              evidence: ["Klaim palsu"],
            },
          ],
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  try {
    const res = await analyzeXTrendsWithGrok(
      [{ trend_name: "Kopi Susu", tweet_count: 5000 }],
      "2026-11-28:5",
      "2026-11-28T08:30:00.000Z",
    );
    assert.equal(res, null);
  } finally {
    env.xaiApiKey = prevKey;
    globalThis.fetch = origFetch;
  }
});

test("fetchTrendsViaGrokXSearch parses grounded xAI Responses API output", async () => {
  const prevKey = env.xaiApiKey;
  const origFetch = globalThis.fetch;
  env.xaiApiKey = "test-key-valid";

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        output: [{ type: "x_search_call", id: "xs_2" }],
        output_text: JSON.stringify({
          options: [
            {
              label: "Hujan Sore Jakarta",
              query: "Hujan Sore Jakarta",
              entityType: "other",
              summary: "Hujan deras bikin macet jam pulang kantor.",
              whyTrending: "Banyak pekerja curhat kehujanan di jalan.",
              angleHint: "Bandingkan ekspektasi pulang cepat vs realitas macet.",
              category: "sehari-hari",
              safety: "safe",
              contextVerified: true,
              sensitiveFlags: [],
              evidence: ["Ramai laporan hujan deras & macet sore di Jakarta"],
            },
          ],
        }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  try {
    const res = await fetchTrendsViaGrokXSearch("2026-11-28:5", "2026-11-28T08:30:00.000Z");
    assert.ok(res);
    assert.equal(res.options.length, 1);
    assert.equal(res.options[0].source, "x_search");
    assert.equal(res.options[0].label, "Hujan Sore Jakarta");
    assert.equal(res.options[0].contextVerified, true);
  } finally {
    env.xaiApiKey = prevKey;
    globalThis.fetch = origFetch;
  }
});
