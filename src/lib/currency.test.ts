import assert from "node:assert/strict";
import test from "node:test";
import {
  chargeUnfollowSignup,
  convertCreditsToPoints,
  DEFAULT_MENFESS_REWARD_POINTS,
  MIN_CREDITS_TO_CONVERT,
  POINTS_PER_CREDIT_RATE,
  refundUnfollowSignup,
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

test("chargeUnfollowSignup and refundUnfollowSignup return early when cost is 0 or negative", async () => {
  const chargeResZero = await chargeUnfollowSignup("acc-id", 0);
  assert.deepEqual(chargeResZero, { ok: true, debited: false, cost: 0 });

  const chargeResNeg = await chargeUnfollowSignup("acc-id", -2);
  assert.deepEqual(chargeResNeg, { ok: true, debited: false, cost: 0 });

  // refundUnfollowSignup should return undefined without throwing or querying
  const refundResZero = await refundUnfollowSignup("acc-id", 0);
  assert.equal(refundResZero, undefined);

  const refundResNeg = await refundUnfollowSignup("acc-id", -5);
  assert.equal(refundResNeg, undefined);
});
