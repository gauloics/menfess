import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeDraftGuardrails,
  calculateSaveabilityMetrics,
  computeCompositeReachScore,
  splitThreadTweets,
} from "./saveability-coach.js";

test("calculateSaveabilityMetrics gives solid score to actionable, structured content", () => {
  const goodDraft = `3 aturan penting mengelola keuangan bulanan:
1. Alokasikan 50% untuk kebutuhan pokok dan makan.
2. Tabung 20% langsung di awal gajian tanpa kompromi.
3. Maksimal 30% untuk gaya hidup dan self-reward.

Menurutmu aturan mana yang paling susah dijalankan?`;
  const result = calculateSaveabilityMetrics(goodDraft);
  assert.ok(result.score >= 65, `Expected score >= 65, got ${result.score}`);
  assert.ok(result.breakdown.utility >= 60, "Expected high utility");
  assert.ok(result.breakdown.specificity >= 50, "Expected high specificity");
  assert.equal(result.warnings.length, 0, "Expected no warnings");
});

test("calculateSaveabilityMetrics flags engagement bait and empty rage", () => {
  const baitDraft = "RT jika setuju gaji fresh graduate di Jakarta minimal 15 juta! Komen MAU kalau mau tau infonya!";
  const result = calculateSaveabilityMetrics(baitDraft);
  const baitWarning = result.warnings.find((w) => w.type === "anti_bait");
  assert.ok(baitWarning, "Expected anti_bait warning to be present");
  assert.ok(result.metrics.penaltyRisk >= 50, "Expected elevated penaltyRisk for bait");
});

test("calculateSaveabilityMetrics warns on very short drafts", () => {
  const shortDraft = "halo dunia";
  const result = calculateSaveabilityMetrics(shortDraft);
  const shortWarning = result.warnings.find((w) => w.type === "too_short");
  assert.ok(shortWarning, "Expected too_short warning for text < 25 chars");
});

test("splitThreadTweets splits multi-tweet threads by --- divider AND by double newlines", () => {
  const dividerThread = `Tweet pertama tentang tips.

---

Tweet kedua tentang langkah lanjutan.

---

Tweet ketiga sebagai penutup.`;

  const tweets1 = splitThreadTweets(dividerThread);
  assert.equal(tweets1.length, 3);

  const doubleNewlineThread = `Tweet 1: Hook tajam.

Tweet 2: Penjelasan detail.

Tweet 3: Penutup dan pertanyaan.`;

  const tweets2 = splitThreadTweets(doubleNewlineThread);
  assert.equal(tweets2.length, 3);
  assert.ok(tweets2[0].includes("Hook"));
  assert.ok(tweets2[2].includes("Penutup"));
});

test("analyzeDraftGuardrails flags external link in main tweet and hashtag spam", () => {
  const draft = "Baca artikel lengkap saya di https://example.com/blog #tips #viral #fyp #belajar #x";
  const g = analyzeDraftGuardrails(draft);
  assert.equal(g.hasExternalLinkInFirst, true);
  assert.ok(g.warnings.some((w) => w.type === "external_link"));
  assert.ok(g.warnings.some((w) => w.type === "anti_bait"));
});

test("computeCompositeReachScore heavily drags down high penaltyRisk drafts", () => {
  const cleanScore = computeCompositeReachScore({
    stopPower: 80,
    holdPower: 80,
    replyGravity: 75,
    saveShareWorth: 75,
    penaltyRisk: 10,
  });
  const riskyScore = computeCompositeReachScore({
    stopPower: 80,
    holdPower: 80,
    replyGravity: 75,
    saveShareWorth: 75,
    penaltyRisk: 85,
  });
  assert.ok(cleanScore >= 78, `Expected cleanScore >= 78, got ${cleanScore}`);
  assert.ok(riskyScore < cleanScore - 20, `Expected riskyScore (${riskyScore}) << cleanScore (${cleanScore})`);
});