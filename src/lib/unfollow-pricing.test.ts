import assert from "node:assert/strict";
import test from "node:test";
import { getUnfollowPricingDetails, type UnfollowPricingTier } from "./unfollow-pricing.js";

test("getUnfollowPricingDetails resolves discount tier with strike cost", () => {
  const details = getUnfollowPricingDetails("discount");
  assert.equal(details.tier, "discount");
  assert.equal(details.cost, 10);
  assert.equal(details.strikeCost, 24);
  assert.ok(details.label.includes("10"));
  assert.ok(details.label.includes("24"));
});

test("getUnfollowPricingDetails resolves free tier with 0 cost", () => {
  const details = getUnfollowPricingDetails("free");
  assert.equal(details.tier, "free");
  assert.equal(details.cost, 0);
  assert.equal(details.strikeCost, 0);
  assert.ok(details.label.toLowerCase().includes("gratis"));
});

test("getUnfollowPricingDetails resolves full price tier with 24 cost", () => {
  const details = getUnfollowPricingDetails("full");
  assert.equal(details.tier, "full");
  assert.equal(details.cost, 24);
  assert.equal(details.strikeCost, 0);
  assert.ok(details.label.includes("24"));
});

test("getUnfollowPricingDetails falls back to discount for unknown tier", () => {
  const details = getUnfollowPricingDetails("invalid" as unknown as UnfollowPricingTier);
  assert.equal(details.tier, "discount");
  assert.equal(details.cost, 10);
  assert.equal(details.strikeCost, 24);
});
