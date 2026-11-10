import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateTweetEngagementScore,
  classifyPostKind,
  computeBestPostingTime,
  splitAudience,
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

test("classifyPostKind separates original posts from replies, quotes, reposts, and links", () => {
  assert.equal(classifyPostKind({ text: "catatan sendiri" }), "original");
  assert.equal(classifyPostKind({ referenced_tweets: [{ type: "retweeted" }] }), "repost");
  assert.equal(classifyPostKind({ referenced_tweets: [{ type: "replied_to" }] }), "reply");
  assert.equal(classifyPostKind({ referenced_tweets: [{ type: "quoted" }] }), "quote");
  assert.equal(
    classifyPostKind({ entities: { urls: [{ expanded_url: "https://example.com/cerita" }] } }),
    "link",
  );
  assert.equal(
    classifyPostKind({ entities: { urls: [{ expanded_url: "https://x.com/someone/status/1" }] } }),
    "original",
  );
});

test("splitAudience counts each premium or regular account once", () => {
  const split = splitAudience([
    { id: "1", subscription_type: "Premium" },
    { id: "1", subscription_type: "Premium" },
    { id: "2", subscription_type: "Basic" },
    { id: "3", subscription_type: "None" },
    { id: "4", subscription_type: null },
  ]);
  assert.deepEqual(split, { premium: 2, regular: 2 });
});

test("computeBestPostingTime returns no invented slots when there are no posts", () => {
  assert.deepEqual(computeBestPostingTime([]), []);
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

