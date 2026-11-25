import assert from "node:assert/strict";
import test from "node:test";
import {
  extractStyleCardLocally,
  evaluateTrendGate,
  sanitizeTweetWithStyleCard,
  getWibDayRange,
  callGrokForIdeas,
  type StyleCard,
} from "./grok-content.js";

test("getWibDayRange calculates a precise 24-hour window for Asia/Jakarta", () => {
  const fixedNow = new Date("2026-11-25T05:00:00Z"); // 12:00 WIB
  const range = getWibDayRange(fixedNow);

  // 24 hours difference
  assert.equal(range.end.getTime() - range.start.getTime(), 24 * 60 * 60 * 1000);
  assert.equal(range.start.toISOString(), "2026-11-24T17:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-11-25T17:00:00.000Z");
});

test("extractStyleCardLocally detects lowercase aesthetic and particles", () => {
  const sampleTweets = [
    "hari ini capek banget kerja lembur bjir wkwk",
    "kalian kalau lagi pusing biasanya ngapain deh?",
    "pengen liburan ke pantai tapi dompet ga mengizinkan haha",
  ];
  const card = extractStyleCardLocally(sampleTweets, "budak korporat");
  assert.equal(card.case_mode, "lower");
  assert.ok(card.particles.prefer.includes("wkwk"));
  assert.ok(card.particles.prefer.includes("bjir"));
  assert.ok(card.negative_space.length > 0);
});

test("evaluateTrendGate connects matching niche and fails closed on off-niche", () => {
  const matchingCard: StyleCard = {
    version: 1,
    niche: "budak korporat dan karir kantor",
    theses: ["lembur terus"],
    register: { address: "kalian", formality: "casual" },
    case_mode: "lower",
    punctuation: { emoji: "rare", exclamation_max: 1, ellipsis: "normal", hashtag: "never" },
    particles: { prefer: ["wkwk"], avoid: ["bestie"] },
    hooks: { allowed_patterns: ["cerita"], banned_openers: ["pernahkah"] },
    negative_space: ["no cta"],
  };

  const matchRes = evaluateTrendGate(matchingCard);
  assert.equal(matchRes.decision, "connect");
  assert.ok(matchRes.trendTitle?.includes("Kerja"));

  const offNicheCard: StyleCard = {
    ...matchingCard,
    niche: "penggemar anime mecha jadul",
  };
  const offRes = evaluateTrendGate(offNicheCard);
  assert.equal(offRes.decision, "on_niche");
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

test("callGrokForIdeas returns 3 valid structured angles in offline/fallback mode", async () => {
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
    sampleTweets: ["tweet satu tentang kopi", "tweet dua tentang hujan"],
    status: "ready",
    fetchedAt: new Date(),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    updatedAt: new Date(),
  };

  const { angles, trendGate } = await callGrokForIdeas(mockPersona as any);
  assert.equal(angles.length, 3);
  assert.ok(trendGate.decision === "connect" || trendGate.decision === "on_niche");

  angles.forEach((idea) => {
    assert.ok(idea.tweetText.length > 0 && idea.tweetText.length <= 280);
    assert.ok(idea.trendContext.length > 0);
  });
});