import assert from "node:assert/strict";
import test from "node:test";
import {
  convertCreditsToPoints,
  DEFAULT_MENFESS_REWARD_POINTS,
  MIN_CREDITS_TO_CONVERT,
  POINTS_PER_CREDIT_RATE,
  UNFOLLOW_POINT_COST,
} from "./currency.js";

test("currency constants have correct promotional and baseline values", () => {
  assert.equal(MIN_CREDITS_TO_CONVERT, 2);
  assert.equal(POINTS_PER_CREDIT_RATE, 10);
  assert.equal(DEFAULT_MENFESS_REWARD_POINTS, 11);
  assert.equal(UNFOLLOW_POINT_COST, 1);
});

test("convertCreditsToPoints rejects amounts below minimum (2 credits)", async () => {
  await assert.rejects(
    () => convertCreditsToPoints("fake-acc-id", 1),
    (err: any) => {
      assert.equal(err.code, "VALIDATION_ERROR");
      assert.match(err.message, /Minimal penukaran langsung adalah 2 kredit/);
      return true;
    },
  );

  await assert.rejects(
    () => convertCreditsToPoints("fake-acc-id", 0),
    (err: any) => {
      assert.equal(err.code, "VALIDATION_ERROR");
      return true;
    },
  );

  await assert.rejects(
    () => convertCreditsToPoints("fake-acc-id", -5),
    (err: any) => {
      assert.equal(err.code, "VALIDATION_ERROR");
      return true;
    },
  );

  await assert.rejects(
    () => convertCreditsToPoints("fake-acc-id", 2.5),
    (err: any) => {
      assert.equal(err.code, "VALIDATION_ERROR");
      return true;
    },
  );
});
