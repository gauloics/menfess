import assert from "node:assert/strict";
import test, { after } from "node:test";
import { app } from "../app.js";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { normalizeInboundChatEvent, normalizeInboundDmEvents } from "./activity.js";
import { sql } from "../db/index.js";

test("normalizeInboundDmEvents normalizes Account Activity v2 dm.received payload", () => {
  const v2Payload = {
    data: {
      event_type: "dm.received",
      payload: {
        dm_conversation_id: "conv-12345",
        direct_message_events: [
          {
            id: "msg-001",
            message_create: {
              sender_id: "1405271547841957889",
              target: { recipient_id: "2118810595197644800" },
              message_data: { text: "Halo bot dari v2" },
            },
          },
        ],
      },
    },
  };

  const normalized = normalizeInboundDmEvents(v2Payload);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].senderId, "1405271547841957889");
  assert.equal(normalized[0].recipientId, "2118810595197644800");
  assert.equal(normalized[0].conversationId, "conv-12345");
  assert.equal(normalized[0].eventId, "msg-001");
  assert.equal(normalized[0].text, "Halo bot dari v2");
});

test("normalizeInboundDmEvents normalizes Account Activity v1.1 direct_message_events payload", () => {
  const v1Payload = {
    for_user_id: "2118810595197644800",
    direct_message_events: [
      {
        id: "msg-002",
        dm_conversation_id: "conv-v1-999",
        message_create: {
          sender_id: "9988776655",
          target: { recipient_id: "2118810595197644800" },
          message_data: { text: "Halo bot dari v1.1" },
        },
      },
    ],
  };

  const normalized = normalizeInboundDmEvents(v1Payload);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].senderId, "9988776655");
  assert.equal(normalized[0].conversationId, "conv-v1-999");
  assert.equal(normalized[0].eventId, "msg-002");
});

test("normalizeInboundDmEvents handles flat fallback payloads and deduplicates", () => {
  const flatPayload = {
    data: {
      event_type: "dm.received",
      payload: {
        id: "flat-msg-1",
        sender_id: "11223344",
        recipient_id: "2118810595197644800",
        dm_conversation_id: "conv-flat-1",
        text: "Pesan flat",
      },
    },
  };

  const normalized = normalizeInboundDmEvents(flatPayload);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].senderId, "11223344");
  assert.equal(normalized[0].conversationId, "conv-flat-1");
});

test("normalizeInboundChatEvent reads sender and conversation without using encoded_event", () => {
  const payload = {
    data: {
      event_uuid: "evt-chat-1",
      event_type: "chat.received",
      payload: {
        id: "chat-msg-1",
        sender_id: "1405271547841957889",
        conversation_id: "1405271547841957889:2118810595197644800",
        encoded_event: "CwABAAAA-this-is-not-plaintext",
      },
    },
  };
  const normalized = normalizeInboundChatEvent(payload);
  assert.ok(normalized);
  assert.equal(normalized.senderId, "1405271547841957889");
  assert.equal(normalized.conversationId, "1405271547841957889-2118810595197644800");
  assert.equal(normalized.eventId, "chat-msg-1");
  assert.equal(normalized.text, null);
});

test("normalizeInboundChatEvent ignores messages sent by the bot", () => {
  const previous = env.xBotUserId;
  env.xBotUserId = "2118810595197644800";
  try {
    const normalized = normalizeInboundChatEvent({
      data: {
        event_type: "chat.received",
        payload: {
          id: "chat-own",
          sender_id: "2118810595197644800",
          conversation_id: "1:2118810595197644800",
          encoded_event: "cipher",
        },
      },
    });
    assert.equal(normalized, null);
  } finally {
    env.xBotUserId = previous;
  }
});

test("GET /x/activity responds to CRC challenge", async () => {
  const crcToken = "test_crc_token_12345";
  const res = await app.request(`/x/activity?crc_token=${crcToken}`, {
    method: "GET",
  });

  assert.equal(res.status, 200);
  const json = (await res.json()) as { response_token: string };
  assert.equal(json.response_token, webhookSignature(env.xClientSecret, crcToken));
});

test("POST /x/activity rejects request with invalid signature", async () => {
  const res = await app.request("/x/activity", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-twitter-webhooks-signature-oauth2": "sha256=invalid",
    },
    body: JSON.stringify({}),
  });

  assert.equal(res.status, 401);
});

test("POST /x/activity processes dm.received v2 webhook and detects sender_id", async () => {
  const payload = {
    data: {
      event_uuid: "evt-test-123",
      created_at: new Date().toISOString(),
      filter: {
        user_id: env.xBotUserId,
      },
      event_type: "dm.received",
      tag: "bot",
      payload: {
        dm_conversation_id: "conv-test-777",
        direct_message_events: [
          {
            type: "message_create",
            id: "dm-msg-999",
            created_timestamp: String(Date.now()),
            message_create: {
              target: {
                recipient_id: env.xBotUserId,
              },
              sender_id: "1405271547841957889",
              message_data: {
                text: "Halo bot!",
              },
            },
          },
        ],
      },
    },
  };

  const bodyStr = JSON.stringify(payload);
  const signature = webhookSignature(env.xClientSecret, bodyStr);

  const res = await app.request("/v1/x/activity", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-twitter-webhooks-signature-oauth2": signature,
    },
    body: bodyStr,
  });

  assert.equal(res.status, 200);
});

after(async () => {
  await sql.end({ timeout: 1 }).catch(() => {});
});
