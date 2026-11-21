import assert from "node:assert/strict";
import test, { after } from "node:test";
import { sql } from "../db/index.js";
import { env } from "../env.js";
import {
  checkUserFollowsBot,
  checkUserSentDm,
  deliverBotReply,
  dispatchUnfollowNotification,
  formatUnfollowMessage,
  handleInboundBotDm,
  isChannelOperational,
  sendTestNotification,
  sendXDirectMessage,
} from "./bot-notification.js";
import { mergeNotificationChannel } from "./creator-analytics.js";

test("formatUnfollowMessage formats messages for mutual and non-mutual unfollowers", () => {
  const mutualMsg = formatUnfollowMessage({
    username: "alice",
    name: "Alice in Wonderland",
    isMutual: true,
  });
  assert.match(mutualMsg, /@alice/);
  assert.match(mutualMsg, /Alice in Wonderland/);
  assert.match(mutualMsg, /\[Mutual\]/);
  assert.match(mutualMsg, /https:\/\/x\.com\/alice/);

  const nonMutualMsg = formatUnfollowMessage({
    username: "bob",
    name: "Bob",
    isMutual: false,
  });
  assert.match(nonMutualMsg, /@bob/);
  assert.doesNotMatch(nonMutualMsg, /\[Mutual\]/);
  assert.match(nonMutualMsg, /https:\/\/x\.com\/bob/);

  const unknownMsg = formatUnfollowMessage({});
  assert.match(unknownMsg, /Seseorang/);
  assert.match(unknownMsg, /Catatan Privasi & Aturan X/);
  assert.match(unknownMsg, /Dilarang keras/);
});

test("sendXDirectMessage handles success and failure HTTP responses", async () => {
  const originalToken = env.xBotToken;
  try {
    env.xBotToken = "fake-token";

    let capturedUrl = "";
    let capturedBody = "";

    const mockSuccessFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body);
      return new Response(JSON.stringify({ data: { id: "dm-123" } }), { status: 201 });
    };

    const resSuccess = await sendXDirectMessage("target-user-123", "Hello from bot!", mockSuccessFetch);
    assert.equal(resSuccess.ok, true);
    assert.equal(capturedUrl, "https://api.x.com/2/dm_conversations/with/target-user-123/messages");
    assert.deepEqual(JSON.parse(capturedBody), { text: "Hello from bot!" });

    // Test error response
    const mockErrorFetch: typeof fetch = async () => {
      return new Response(JSON.stringify({ detail: "User has blocked the bot." }), { status: 403 });
    };

    const resError = await sendXDirectMessage("target-user-123", "Hello", mockErrorFetch);
    assert.equal(resError.ok, false);
    assert.match(resError.error ?? "", /User has blocked the bot/);

    // Test network throw
    const mockThrowFetch: typeof fetch = async () => {
      throw new Error("DNS resolution failure");
    };

    const resThrow = await sendXDirectMessage("target-user-123", "Hello", mockThrowFetch);
    assert.equal(resThrow.ok, false);
    assert.match(resThrow.error ?? "", /DNS resolution failure/);
  } finally {
    env.xBotToken = originalToken;
  }
});

test("sendXDirectMessage returns error if xBotToken is empty", async () => {
  const originalToken = env.xBotToken;
  try {
    env.xBotToken = "";
    const res = await sendXDirectMessage("target-user-123", "Hello");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /belum dikonfigurasi/);
  } finally {
    env.xBotToken = originalToken;
  }
});

test("checkUserSentDm returns true when DM events contain sender messages", async () => {
  const originalToken = env.xBotToken;
  try {
    env.xBotToken = "fake-token";

    // 1. User has sent message
    const mockFoundFetch: typeof fetch = async () => {
      return new Response(
        JSON.stringify({
          data: [
            { id: "1", sender_id: "other-user", event_type: "MessageCreate" },
            { id: "2", sender_id: "target-user-456", event_type: "MessageCreate" },
          ],
        }),
        { status: 200 },
      );
    };

    const resFound = await checkUserSentDm("target-user-456", mockFoundFetch);
    assert.equal(resFound.hasSent, true);

    // 2. User has not sent message (empty or only bot sent)
    const mockNotFoundFetch: typeof fetch = async () => {
      return new Response(
        JSON.stringify({
          data: [{ id: "1", sender_id: "bot-user", event_type: "MessageCreate" }],
        }),
        { status: 200 },
      );
    };

    const resNotFound = await checkUserSentDm("target-user-456", mockNotFoundFetch);
    assert.equal(resNotFound.hasSent, false);

    // 3. API Error
    const mockErrFetch: typeof fetch = async () => {
      return new Response(JSON.stringify({ detail: "Rate limit exceeded" }), { status: 429 });
    };

    const resErr = await checkUserSentDm("target-user-456", mockErrFetch);
    assert.equal(resErr.hasSent, false);
    assert.match(resErr.error ?? "", /Rate limit/);
  } finally {
    env.xBotToken = originalToken;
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
    let sentBody: string | undefined;
    let sentUrl: string | undefined;

    const mockFetch: typeof fetch = async (url, init) => {
      sentUrl = String(url);
      sentBody = init?.body ? String(init.body) : undefined;
      return new Response(JSON.stringify({ data: { id: "dm-123" } }), { status: 201 });
    };

    const res = await handleInboundBotDm("unknown-x-user-0001", mockFetch);

    assert.equal(res.tier, 1);
    assert.equal(res.isRegistered, false);
    assert.equal(res.hasUnfollowSub, false);
    assert.equal(res.replySent, true);
    assert.match(res.replyText, /belum terdaftar di Menfess Studio/i);
    assert.match(res.replyText, /\/profil/);
    assert.match(sentUrl ?? "", /dm_conversations\/with\/unknown-x-user-0001\/messages/);
    assert.match(sentBody ?? "", /belum terdaftar/);
  } finally {
    env.xBotToken = originalToken;
  }
});

test("deliverBotReply routes to legacy endpoint when standard token and no chat keys", async () => {
  const originalToken = env.xBotToken;
  const originalKeys = env.xChatKeysB64;
  try {
    env.xBotToken = "standard-bearer-token";
    env.xChatKeysB64 = "";

    let capturedUrl = "";
    const mockFetch: typeof fetch = async (url) => {
      capturedUrl = String(url);
      return new Response(JSON.stringify({ data: { dm_conversation_id: "c-123" } }), { status: 200 });
    };

    const res = await deliverBotReply("target-user-999", "Test reply", {
      customFetch: mockFetch,
      channel: "dm",
    });

    assert.equal(res.ok, true);
    assert.match(capturedUrl, /dm_conversations\/with\/target-user-999\/messages/);
  } finally {
    env.xBotToken = originalToken;
    env.xChatKeysB64 = originalKeys;
  }
});

test("deliverBotReply prioritizes X Chat E2EE when token starts with xcbot_", async () => {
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

