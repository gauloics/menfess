import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateTweetEngagementScore,
  computeBestPostingTime,
  type CreatorTweet,
  type TweetMetrics,
} from "./creator-analytics.js";

test("calculateTweetEngagementScore computes weighted creator engagement score", () => {
  const metrics: TweetMetrics = {
    like_count: 50,
    retweet_count: 10, // 10 * 2 = 20
    quote_count: 5, // 5 * 3 = 15
    reply_count: 8, // 8 * 2 = 16
    bookmark_count: 4, // 4 * 2 = 8
    impression_count: 1500,
  };

  // Expected: 50 + 20 + 15 + 16 + 8 = 109
  const score = calculateTweetEngagementScore(metrics);
  assert.equal(score, 109);
});

test("computeBestPostingTime handles empty tweets with default peak slots", () => {
  const slots = computeBestPostingTime([]);
  assert.ok(Array.isArray(slots));
  assert.ok(slots.length > 0);
  assert.ok(slots[0].hourRange.includes("WIB"));
});

test("computeBestPostingTime accurately identifies highest performing weekday and hour", () => {
  // Tuesday at 19:30 WIB (12:30 UTC): 2026-11-03T12:30:00Z (Tuesday)
  const highEngagementTweet: CreatorTweet = {
    id: "tweet_1",
    text: "Thread tentang tips viral di X...",
    createdAt: "2026-11-03T12:30:00Z", // Tuesday 19:30 WIB
    metrics: {
      like_count: 300,
      retweet_count: 80,
      quote_count: 20,
      reply_count: 40,
      bookmark_count: 50,
      impression_count: 10000,
    },
    engagementScore: 700,
    engagementRate: 7.0,
  };

  // Wednesday at 03:00 WIB (Tuesday 20:00 UTC): low engagement
  const lowEngagementTweet: CreatorTweet = {
    id: "tweet_2",
    text: "Selamat subuh teman-teman",
    createdAt: "2026-11-03T20:00:00Z", // Wednesday 03:00 WIB
    metrics: {
      like_count: 5,
      retweet_count: 0,
      quote_count: 0,
      reply_count: 1,
      bookmark_count: 0,
      impression_count: 200,
    },
    engagementScore: 7,
    engagementRate: 3.5,
  };

  const slots = computeBestPostingTime([highEngagementTweet, lowEngagementTweet]);
  assert.ok(slots.length >= 1);
  assert.equal(slots[0].dayName, "Selasa");
  assert.ok(slots[0].hourRange.includes("18:00 - 21:00 WIB") || slots[0].hourRange.includes("19:00"));
  assert.equal(slots[0].avgScore, 700);
});

