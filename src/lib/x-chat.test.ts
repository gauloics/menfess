import assert from "node:assert/strict";
import test from "node:test";
import type { PreparedConversationChange, SendPayload } from "@xdevplatform/chat-xdk-server";
import { env } from "../env.js";
import { sendXChatMessage, type XChatSession } from "./x-chat.js";

function keyRow(userId: string) {
  return {
    public_key: `identity-${userId}`,
    public_key_version: `v-${userId}`,
    signing_public_key: `signing-${userId}`,
    identity_public_key_signature: `sig-${userId}`,
  };
}

function fakeSession(): XChatSession {
  const prepared: PreparedConversationChange = {
    conversationId: "sender-bot",
    conversationKey: new Uint8Array([1, 2, 3]),
    conversationKeyVersion: "ck-1",
    conversationParticipantKeys: [
      { userId: "sender", encryptedConversationKey: "wrapped-sender", publicKeyVersion: "v-sender" },
      { userId: "bot", encryptedConversationKey: "wrapped-bot", publicKeyVersion: "v-bot" },
    ],
    actionSignatures: [
      {
        messageId: "act-1",
        encodedMessageEventDetail: "detail",
        messageEventSignature: {
          signature: "sig",
          signatureVersion: "7",
          publicKeyVersion: "v-bot",
          signingPublicKey: "signing-bot",
        },
      },
    ],
  };
  const payload: SendPayload = {
    messageId: "msg-1",
    eventB64: "event",
    encodedMessageCreateEvent: "cipher-text",
    signature: "sig",
    encodedMessageEventSignature: "event-sig",
    signatureInfo: { publicKeyVersion: "v-bot", signatureVersion: "7" },
    conversationKeyVersion: "ck-1",
    shouldNotify: true,
    xdkVersion: "test",
  };
  return {
    verifyKeyBinding: () => true,
    prepareConversationKeyChange: () => prepared,
    encryptMessage: () => payload,
  };
}

test("sendXChatMessage refuses to send when the key blob is missing", async () => {
  const previous = { keys: env.xChatKeysB64, version: env.xChatKeyVersion, bot: env.xBotUserId, token: env.xBotToken };
  env.xBotToken = "token";
  env.xBotUserId = "bot";
  env.xChatKeysB64 = "";
  env.xChatKeyVersion = "";
  let called = false;
  try {
    const res = await sendXChatMessage("sender", "Halo", {
      customFetch: async () => {
        called = true;
        return new Response("{}", { status: 500 });
      },
    });
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /X_CHAT_KEYS_B64/);
    assert.equal(called, false);
  } finally {
    env.xChatKeysB64 = previous.keys;
    env.xChatKeyVersion = previous.version;
    env.xBotUserId = previous.bot;
    env.xBotToken = previous.token;
  }
});

test("sendXChatMessage rotates the conversation key and posts an encrypted message", async () => {
  const previous = { token: env.xBotToken, bot: env.xBotUserId };
  env.xBotToken = "token";
  env.xBotUserId = "bot";
  const calls: { url: string; body?: string }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const href = String(url);
    calls.push({ url: href, body: init?.body ? String(init.body) : undefined });
    if (href.includes("/public_keys")) {
      const userId = href.includes("/users/bot/") ? "bot" : "sender";
      return new Response(JSON.stringify({ data: [keyRow(userId)] }), { status: 200 });
    }
    if (href.endsWith("/keys")) {
      return new Response(JSON.stringify({ data: { conversation_id: "sender:bot" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { id: "msg-1" } }), { status: 201 });
  };

  try {
    const res = await sendXChatMessage("sender", "Halo dari bot", {
      conversationId: "sender:bot",
      customFetch: fetcher,
      session: fakeSession(),
    });
    assert.equal(res.ok, true);
    assert.equal(res.conversationId, "sender-bot");
    const keysCall = calls.find((call) => call.url.endsWith("/keys"));
    const messageCall = calls.find((call) => call.url.endsWith("/messages"));
    assert.match(keysCall?.url ?? "", /\/2\/chat\/conversations\/sender-bot\/keys$/);
    assert.match(keysCall?.body ?? "", /encrypted_conversation_key/);
    assert.match(messageCall?.url ?? "", /\/2\/chat\/conversations\/sender-bot\/messages$/);
    const messageBody = JSON.parse(messageCall?.body ?? "{}") as { encoded_message_create_event?: string; message_id?: string };
    assert.equal(messageBody.encoded_message_create_event, "cipher-text");
    assert.equal(messageBody.message_id, "msg-1");
    assert.equal(JSON.stringify(messageBody).includes("Halo dari bot"), false);
  } finally {
    env.xBotToken = previous.token;
    env.xBotUserId = previous.bot;
  }
});
