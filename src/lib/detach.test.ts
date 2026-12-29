import assert from "node:assert/strict";
import test, { after } from "node:test";

// Pure-logic test: callback_data format parsing (no DB needed)
test("instant detach callback_data format parsing", () => {
  const validApprove = "idt:8f8a1234-abcd-4321-fedc-ba9876543210:approve";
  const [prefix, reqId, action] = validApprove.split(":");
  assert.equal(prefix, "idt");
  assert.equal(reqId, "8f8a1234-abcd-4321-fedc-ba9876543210");
  assert.equal(action, "approve");

  const validReject = "idt:8f8a1234-abcd-4321-fedc-ba9876543210:reject";
  const parts = validReject.split(":");
  assert.equal(parts[2], "reject");
});

// DB-dependent tests: skip if no database connection is available
test("unlinkGraceHours returns a positive integer", { skip: !process.env.DATABASE_URL }, async () => {
  const { unlinkGraceHours } = await import("./detach.js");
  const hours = await unlinkGraceHours();
  assert.equal(typeof hours, "number");
  assert.ok(hours >= 1 && hours <= 720);
});

test("setUnlinkGraceHours clamps values between 1 and 720", { skip: !process.env.DATABASE_URL }, async () => {
  const { setUnlinkGraceHours } = await import("./detach.js");
  const clampedHigh = await setUnlinkGraceHours(1000);
  assert.equal(clampedHigh, 720);

  const clampedLow = await setUnlinkGraceHours(-10);
  assert.equal(clampedLow, 1);

  // Restore to standard 72 hours
  const standard = await setUnlinkGraceHours(72);
  assert.equal(standard, 72);
});

after(async () => {
  if (!process.env.DATABASE_URL) return;
  const { sql } = await import("../db/index.js");
  await sql.end({ timeout: 1 }).catch(() => {});
});
