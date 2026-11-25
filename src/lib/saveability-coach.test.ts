import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateSaveabilityMetrics,
  splitThreadTweets,
} from "./saveability-coach.js";

test("calculateSaveabilityMetrics gives high score to actionable, structured content", () => {
  const goodDraft = `
3 aturan penting mengelola keuangan bulanan:
1. Alokasikan 50% untuk kebutuhan pokok dan makan.
2. Tabung 20% langsung di awal gajian tanpa kompromi.
3. Maksimal 30% untuk gaya hidup dan self-reward.

Prinsip ini menjaga cashflow tetap sehat dalam jangka panjang.
`;
  const result = calculateSaveabilityMetrics(goodDraft);
  assert.ok(result.score >= 70, `Expected score >= 70, got ${result.score}`);
  assert.ok(result.breakdown.utility >= 60, "Expected high utility");
  assert.ok(result.breakdown.specificity >= 50, "Expected high specificity");
  assert.equal(result.warnings.length, 0, "Expected no warnings");
});

test("calculateSaveabilityMetrics flags engagement bait and empty rage", () => {
  const baitDraft = "RT jika setuju gaji fresh graduate di Jakarta minimal 15 juta! Komen MAU kalau mau tau infonya!";
  const result = calculateSaveabilityMetrics(baitDraft);
  const baitWarning = result.warnings.find((w) => w.type === "anti_bait");
  assert.ok(baitWarning, "Expected anti_bait warning to be present");
});

test("calculateSaveabilityMetrics warns on very short drafts", () => {
  const shortDraft = "halo dunia";
  const result = calculateSaveabilityMetrics(shortDraft);
  const shortWarning = result.warnings.find((w) => w.type === "too_short");
  assert.ok(shortWarning, "Expected too_short warning for text < 25 chars");
});

test("splitThreadTweets splits multi-tweet threads by double blank lines or divider", () => {
  const threadText = `Tweet pertama tentang tips.

---

Tweet kedua tentang langkah lanjutan.

---

Tweet ketiga sebagai penutup.`;

  const tweets = splitThreadTweets(threadText);
  assert.equal(tweets.length, 3);
  assert.ok(tweets[0].includes("pertama"));
  assert.ok(tweets[1].includes("kedua"));
  assert.ok(tweets[2].includes("ketiga"));
});