import assert from "node:assert/strict";
import test from "node:test";
import { activityEventMicros, postCreateMicros, usageLabel, X_PRICE_MICROS } from "./api-usage.js";

test("post create with a link uses the URL rate", () => {
  assert.equal(postCreateMicros("halo dunia"), X_PRICE_MICROS.postCreate);
  assert.equal(postCreateMicros("lihat https://example.com"), X_PRICE_MICROS.postCreateUrl);
});

test("unfollow events use the published event rate and unknown events stay free", () => {
  assert.equal(activityEventMicros("follow.unfollow"), X_PRICE_MICROS.userRead);
  assert.equal(activityEventMicros("post.create"), X_PRICE_MICROS.postRead);
  assert.equal(activityEventMicros("post.delete"), 0);
  assert.equal(usageLabel("x.activity.follow.unfollow"), "Event follow.unfollow");
});
