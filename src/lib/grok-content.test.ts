import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import {
  sanitizeTweetWithStyleCard,
  getWibDayRange,
  getWibDateKey,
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
