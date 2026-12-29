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

test("POST /x/activity accepts a signed post.create event", async () => {
  const payload = {
    data: {
      event_uuid: "evt-test-123",
      created_at: new Date().toISOString(),
      event_type: "post.create",
      payload: {
        id: "tweet-1",
        text: "contoh menfess",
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
