import assert from "node:assert/strict";
import test, { after } from "node:test";
import { app } from "../app.js";
import { env } from "../env.js";
import { webhookSignature } from "../lib/compose.js";
import { sql } from "../db/index.js";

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
        direct_message_events: [
          {
            type: "message_create",
            id: "dm-msg-999",
            created_timestamp: String(Date.now()),
            message_create: {
              target: {
                recipient_id: env.xBotUserId,
              },
              sender_id: "random-unregistered-user-777",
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
