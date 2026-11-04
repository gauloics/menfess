import assert from "node:assert/strict";
import test from "node:test";
import { composePostText, intentPostUrl, pickQueuedMatch, webhookSignature } from "./compose.js";

test("compose keeps prefix, body, and suffix exact", () => {
  assert.equal(composePostText("[ae] ", "halo", " #fess"), "[ae] halo #fess");
});

test("intent url encodes the full text and stays within the button limit", () => {
  const url = intentPostUrl("halo dunia");
  assert.equal(url, "https://x.com/intent/post?text=halo%20dunia");
  assert.equal(intentPostUrl(" ".repeat(700)), null);
});

test("only the oldest exact post created after the queue counts", () => {
  const older = new Date("2026-11-04T10:00:00.000Z");
  const newer = new Date("2026-11-04T11:00:00.000Z");
  const posted = new Date("2026-11-04T12:00:00.000Z");
  const hit = pickQueuedMatch({
    text: "sama",
    createdAt: posted,
    waiting: [
      { id: "b", text: "sama", createdAt: newer },
      { id: "a", text: "sama", createdAt: older },
      { id: "c", text: "beda", createdAt: older },
      { id: "d", text: "sama", createdAt: new Date("2026-11-04T13:00:00.000Z") },
    ],
  });
  assert.equal(hit?.id, "a");
});

test("webhook signature is sha256 and base64", () => {
  assert.equal(webhookSignature("secret", "crc"), "sha256=Y6yc1NZ4/vXJenfyjCYSgIF8Mzg4x90pHGQAPEDvi94=");
});
