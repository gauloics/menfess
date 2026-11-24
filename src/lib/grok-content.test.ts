import assert from "node:assert/strict";
import test from "node:test";
import {
  extractPersonaSummaryLocally,
  getWibDayRange,
  callGrokForIdeas,
} from "./grok-content.js";
import { getAiContentPricing } from "./ai-content-pricing.js";

test("getWibDayRange calculates a precise 24-hour window for Asia/Jakarta", () => {
  const fixedNow = new Date("2026-11-25T05:00:00Z"); // 12:00 WIB
  const range = getWibDayRange(fixedNow);

  // 24 hours difference
  assert.equal(range.end.getTime() - range.start.getTime(), 24 * 60 * 60 * 1000);
  // Start in UTC should be 17:00 of previous day (00:00 WIB)
  assert.equal(range.start.toISOString(), "2026-11-24T17:00:00.000Z");
  assert.equal(range.end.toISOString(), "2026-11-25T17:00:00.000Z");
});

test("extractPersonaSummaryLocally handles cold start (empty tweets)", () => {
  const summary = extractPersonaSummaryLocally([], "Akun menfess santai kampus");
  assert.ok(summary.tone.includes("cold start"));
  assert.equal(summary.topics[0], "Akun menfess santai kampus");
});

test("extractPersonaSummaryLocally detects slang and interactive tone from tweets", () => {
  const sampleTweets = [
    "hari ini capek banget kerja lembur bjir wkwk",
    "kalian kalau lagi pusing biasanya ngapain deh guys?",
    "pengen liburan ke pantai tapi dompet ga mengizinkan haha",
  ];
  const summary = extractPersonaSummaryLocally(sampleTweets, "Budak korporat");
  assert.ok(summary.tone.includes("kasual"));
  assert.ok(summary.vocabulary.includes("wkwk"));
  assert.ok(summary.stylePattern.includes("gemar bertanya"));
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

  const ideas = await callGrokForIdeas(mockPersona as any);
  assert.equal(ideas.length, 3);
  assert.equal(ideas[0].angle, "humor");
  assert.equal(ideas[1].angle, "discussion");
  assert.equal(ideas[2].angle, "hot_take");

  ideas.forEach((idea) => {
    assert.ok(idea.tweetText.length > 0 && idea.tweetText.length <= 280);
    assert.ok(idea.trendContext.length > 0);
  });
});