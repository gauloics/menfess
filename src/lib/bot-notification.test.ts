import assert from "node:assert/strict";
import test, { after } from "node:test";
import { sql } from "../db/index.js";
import { env } from "../env.js";
import {
  checkUserFollowsBot,
  deliverBotReply,
  dispatchUnfollowNotification,
  formatUnfollowMessage,
  handleInboundBotDm,
  isChannelOperational,
  sendTestNotification,
} from "./bot-notification.js";
import { mergeNotificationChannel } from "./creator-analytics.js";

test("formatUnfollowMessage formats messages for mutual and non-mutual unfollowers and handles id fallback", () => {
  const mutualMsg = formatUnfollowMessage({
    username: "alice",
    name: "Alice in Wonderland",
    isMutual: true,
  });
  assert.match(mutualMsg, /@alice \(Alice in Wonderland\)/);
  assert.match(mutualMsg, /\[Mutual\]/);
  assert.match(mutualMsg, /🔗 Profil:\nhttps:\/\/x\.com\/alice/);

  const nonMutualMsg = formatUnfollowMessage({
    username: "bob",
    name: "Bob",
    isMutual: false,
  });
  assert.match(nonMutualMsg, /@bob \(Bob\)/);
  assert.doesNotMatch(nonMutualMsg, /\[Mutual\]/);
  assert.match(nonMutualMsg, /🔗 Profil:\nhttps:\/\/x\.com\/bob/);

  // Fallback to numeric user ID if username is absent
  const idFallbackMsg = formatUnfollowMessage({
    id: "987654321",
    name: "Charlie",
  });
  assert.match(idFallbackMsg, /Charlie/);
  assert.match(idFallbackMsg, /https:\/\/x\.com\/i\/user\/987654321/);

  const unknownMsg = formatUnfollowMessage({});
  assert.match(unknownMsg, /Seseorang/);
  assert.doesNotMatch(unknownMsg, /🔗 Profil:/);
  assert.match(unknownMsg, /Catatan Privasi & Aturan X/);
  assert.match(unknownMsg, /Dilarang keras/);
});

test("deliverBotReply fails-closed when X Chat keys or tokens are not configured", async () => {
  const originalToken = env.xBotToken;
  const originalKeys = env.xChatKeysB64;
  try {
    env.xBotToken = "";
    env.xChatKeysB64 = "";

    const res = await deliverBotReply("target-user-123", "Hello from bot!");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /X_BOT_BEARER_TOKEN|Kunci X Chat belum dikonfigurasi/);
  } finally {
    env.xBotToken = originalToken;
    env.xChatKeysB64 = originalKeys;
  }
});

test("checkUserFollowsBot verifies connection_status following", async () => {
  // 1. Is following
  const mockFollowFetch: typeof fetch = async () => {
    return new Response(
      JSON.stringify({
        data: {
          id: "bot-123",
          connection_status: ["following"],
        },
      }),
      { status: 200 },
    );
  };

  const resFollow = await checkUserFollowsBot("user-token", "bot-123", mockFollowFetch);
  assert.equal(resFollow.isFollowing, true);

  // 2. Not following
  const mockNotFollowFetch: typeof fetch = async () => {
    return new Response(
      JSON.stringify({
        data: {
          id: "bot-123",
          connection_status: [],
        },
      }),
      { status: 200 },
    );
  };

  const resNotFollow = await checkUserFollowsBot("user-token", "bot-123", mockNotFollowFetch);
  assert.equal(resNotFollow.isFollowing, false);
  assert.equal(resNotFollow.status, "not_following");

  const mockUnknownFetch: typeof fetch = async () => {
    return new Response(JSON.stringify({ data: { id: "bot-123" } }), { status: 200 });
  };
  const resUnknown = await checkUserFollowsBot("user-token", "bot-123", mockUnknownFetch);
  assert.equal(resUnknown.isFollowing, false);
  assert.equal(resUnknown.status, "unknown");

  // 3. Empty input
  const resEmpty = await checkUserFollowsBot("", "");
  assert.equal(resEmpty.isFollowing, false);
  assert.equal(resEmpty.status, "unknown");
});

test("isChannelOperational enforces strict readiness prerequisites for notification channels", () => {
  // 'none' is always operational
  assert.equal(isChannelOperational("none", false, false).operational, true);
  assert.equal(isChannelOperational("none", true, true).operational, true);

  // 'telegram' requires telegramLinked
  assert.equal(isChannelOperational("telegram", false, false).operational, false);
  assert.match(isChannelOperational("telegram", false, false).reason ?? "", /Telegram/);
  assert.equal(isChannelOperational("telegram", true, false).operational, true);

  // 'x_dm' requires xDmVerified
  assert.equal(isChannelOperational("x_dm", false, false).operational, false);
  assert.match(isChannelOperational("x_dm", false, false).reason ?? "", /Bot X/);
  assert.equal(isChannelOperational("x_dm", false, true).operational, true);

  // 'both' requires both
  assert.equal(isChannelOperational("both", false, false).operational, false);
  assert.equal(isChannelOperational("both", true, false).operational, false);
  assert.equal(isChannelOperational("both", false, true).operational, false);
  assert.equal(isChannelOperational("both", true, true).operational, true);
});

test("handleInboundBotDm sends Tier 1 onboarding guidance for unregistered users", async () => {
  const originalToken = env.xBotToken;
  env.xBotToken = "fake-token";
  try {
    const res = await handleInboundBotDm("unknown-x-user-0001");

    assert.equal(res.tier, 1);
    assert.equal(res.isRegistered, false);
    assert.equal(res.hasUnfollowSub, false);
    assert.match(res.replyText, /belum terdaftar di Menfess Studio/i);
    assert.match(res.replyText, /\/profil/);
    // Without active X Chat keys in unit test env, delivery fails-closed safely
    assert.equal(res.replySent, false);
    assert.match(res.error ?? "", /Kunci X Chat belum dikonfigurasi/);
  } finally {
    env.xBotToken = originalToken;
  }
});

test("deliverBotReply routes to X Chat E2EE and fails gracefully when keys not configured", async () => {
  const originalToken = env.xBotToken;
  try {
    env.xBotToken = "xcbot_mock_token_123";

    const res = await deliverBotReply("target-user-999", "Test reply", {
      channel: "chat",
    });

    // Without chat keys configured, sendXChatMessage fails gracefully with key config message
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /Kunci X Chat belum dikonfigurasi/);
  } finally {
    env.xBotToken = originalToken;
  }
});

test("mergeNotificationChannel correctly resolves various channel combinations", () => {
  assert.equal(mergeNotificationChannel(["none", "none"]), "none");
  assert.equal(mergeNotificationChannel(["telegram", "none"]), "telegram");
  assert.equal(mergeNotificationChannel(["none", "x_dm"]), "x_dm");
  assert.equal(mergeNotificationChannel(["telegram", "x_dm"]), "both");
  assert.equal(mergeNotificationChannel(["both", "none"]), "both");
  assert.equal(mergeNotificationChannel([null, undefined, "telegram"]), "telegram");
});

test("dispatchUnfollowNotification returns structured trace and skips when channel is none", async () => {
  const res = await dispatchUnfollowNotification({
    senderId: "00000000-0000-0000-0000-000000000001",
    xUserId: "target-x-123",
    unfollowUser: {
      id: "unfoll-456",
      username: "unfollower",
      name: "Unfollower Name",
    },
  });

  assert.equal(res.sentTelegram, false);
  assert.equal(res.sentXDm, false);
  assert.ok("trace" in res);
});

after(async () => {
  await sql.end({ timeout: 1 }).catch(() => {});
});

