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
  resetInboundReplyThrottle,
  shouldThrottleInboundReply,
  sendTestNotification,
} from "./bot-notification.js";
import { extractXChatEntities } from "./x-chat.js";
import { normalizeInboundDmEvents } from "../routes/activity.js";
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


test("extractXChatEntities accurately extracts UTF-16 char indices for URLs and Mentions including emoji", () => {
  const text = "Halo @alice! Kunjungi https://x.com/alice dan https://menfess.id/profil untuk info.";
  const entities = extractXChatEntities(text);

  assert.equal(entities.length, 3);
  assert.deepEqual(entities[0], [5, 11, "mention"]); // @alice
  assert.deepEqual(entities[1], [22, 41, "url"]); // https://x.com/alice
  assert.deepEqual(entities[2], [46, 71, "url"]); // https://menfess.id/profil

  // Multibyte (emoji) UTF-16 char index verification
  const emojiText = "🔔 Halo @bob! Cek https://x.com/bob";
  const emojiEntities = extractXChatEntities(emojiText);
  assert.equal(emojiEntities.length, 2);
  assert.deepEqual(emojiEntities[0], [8, 12, "mention"]);
  assert.deepEqual(emojiEntities[1], [18, 35, "url"]);
  assert.equal(emojiText.slice(emojiEntities[0][0], emojiEntities[0][1]), "@bob");
  assert.equal(emojiText.slice(emojiEntities[1][0], emojiEntities[1][1]), "https://x.com/bob");

  // Full Tier 3B reply with multiple emojis
  const tier3bText =
    "Halo @ae_confess! 🎉 Sempurna! Langganan pelacak unfollow Anda aktif dan akun Anda telah mem-follow @AE_menfess_bot.\n\n" +
    "📊 Status Akun Anda:\n• Saldo Poin Tools: 8 Poin\n• Saluran Notifikasi DM: Aktif\n\n" +
    "💡 Ada saran atau permintaan fitur baru? Silakan kirimkan DM langsung ke akun @AE_Confess.\n\n" +
    "Kelola akun Anda di Studio:\n👉 https://g-menfess.up.railway.app/profil";
  const tier3bEntities = extractXChatEntities(tier3bText);
  assert.deepEqual(
    tier3bEntities.map(([s, e, t]) => [tier3bText.slice(s, e), t]),
    [
      ["@ae_confess", "mention"],
      ["@AE_menfess_bot", "mention"],
      ["@AE_Confess", "mention"],
      ["https://g-menfess.up.railway.app/profil", "url"],
    ],
  );
});

test("normalizeInboundDmEvents ignores chat.received events to prevent double processing", () => {
  const chatEvent = {
    data: {
      event_type: "chat.received",
      event_uuid: "uuid-1234",
      payload: {
        sender_id: "998877",
        conversation_id: "998877:112233",
        id: "msg-001",
      },
    },
  };

  const results = normalizeInboundDmEvents(chatEvent);
  assert.equal(results.length, 0); // Must be empty!
});

test("shouldThrottleInboundReply prevents rapid duplicate replies within debounce window", () => {
  const senderId = "test-x-sender-duplicate-999";
  resetInboundReplyThrottle(senderId);

  // First attempt should not throttle
  const first = shouldThrottleInboundReply(senderId);
  assert.equal(first, false);

  // Immediate second attempt should throttle
  const second = shouldThrottleInboundReply(senderId);
  assert.equal(second, true);

  // Reset allows next attempt
  resetInboundReplyThrottle(senderId);
  assert.equal(shouldThrottleInboundReply(senderId), false);
});

after(async () => {
  await sql.end({ timeout: 1 }).catch(() => {});
});

