import assert from "node:assert/strict";
import test from "node:test";
import {
  calculatePagination,
  formatUserCrmItem,
  type RawSenderIdentity,
  type RawUserAccount,
} from "./admin-crm.js";

test("calculatePagination handles normal, boundary, and zero values", () => {
  // Normal case
  const normal = calculatePagination(55, 2, 20);
  assert.equal(normal.page, 2);
  assert.equal(normal.limit, 20);
  assert.equal(normal.totalPages, 3);
  assert.equal(normal.offset, 20);
  assert.equal(normal.start, 21);
  assert.equal(normal.end, 40);

  // Total 0
  const empty = calculatePagination(0, 1, 25);
  assert.equal(empty.page, 1);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.start, 0);
  assert.equal(empty.end, 0);

  // Negative / invalid values clamped
  const clamped = calculatePagination(10, -5, 500);
  assert.equal(clamped.page, 1);
  assert.equal(clamped.limit, 100);
});

test("formatUserCrmItem aggregates identities, unfollow status, and ban status correctly", () => {
  const account: RawUserAccount = {
    id: "acc-1234",
    credits: 15,
    profileTelegramChatId: BigInt(987654321),
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  const sender1: RawSenderIdentity = {
    id: "sender-x-1",
    channel: "x",
    handle: "testuser",
    displayName: "Test User",
    avatarUrl: "https://avatar.com/x.jpg",
    platformSubject: "112233",
    bannedAt: null,
    banReason: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  const sender2: RawSenderIdentity = {
    id: "sender-tg-1",
    channel: "telegram",
    handle: "testtg",
    displayName: "Test TG",
    avatarUrl: null,
    platformSubject: "445566",
    bannedAt: new Date("2026-01-05T00:00:00Z"),
    banReason: "Spam detected",
    createdAt: new Date("2026-01-02T00:00:00Z"),
  };

  const notifMap = new Map([
    ["sender-x-1", { channel: "x_dm" }],
  ]);

  const credMap = new Map([
    ["sender-x-1", { xUsername: "testuser" }],
  ]);

  const subMap = new Map([
    ["sender-x-1", { count: 12, lastSubmission: new Date("2026-01-10T12:00:00Z") }],
    ["sender-tg-1", { count: 3, lastSubmission: new Date("2026-01-08T10:00:00Z") }],
  ]);

  const tip = {
    count: 2,
    totalCredits: 20,
  };

  const result = formatUserCrmItem(
    account,
    [sender1, sender2],
    notifMap,
    credMap,
    subMap,
    tip,
  );

  assert.equal(result.account_id, "acc-1234");
  assert.equal(result.credits, 15);
  assert.equal(result.telegram_chat_linked, true);
  assert.equal(result.identities.length, 2);

  // Identity 1 (X)
  assert.equal(result.identities[0].channel, "x");
  assert.equal(result.identities[0].handle, "testuser");
  assert.equal(result.identities[0].has_credentials, true);

  // Identity 2 (Telegram)
  assert.equal(result.identities[1].channel, "telegram");
  assert.equal(result.identities[1].banned_at?.toISOString(), "2026-01-05T00:00:00.000Z");

  // Aggregate ban status (one banned identity flags account as banned)
  assert.equal(result.is_banned, true);
  assert.equal(result.ban_reason, "Spam detected");

  // Unfollow subscription status
  assert.equal(result.unfollow_subscription.is_active, true);
  assert.equal(result.unfollow_subscription.channel, "x_dm");

  // Stats aggregation
  assert.equal(result.stats.submissions_count, 15);
  assert.equal(result.stats.trakteer_orders_count, 2);
  assert.equal(result.stats.trakteer_credits_received, 20);
  assert.equal(result.stats.last_activity_at.toISOString(), "2026-01-10T12:00:00.000Z");
});

test("formatUserCrmItem handles accounts without senders or tips", () => {
  const account: RawUserAccount = {
    id: "acc-lonely",
    credits: 0,
    profileTelegramChatId: null,
    createdAt: new Date("2026-02-01T00:00:00Z"),
  };

  const result = formatUserCrmItem(
    account,
    [],
    new Map(),
    new Map(),
    new Map(),
    undefined,
  );

  assert.equal(result.account_id, "acc-lonely");
  assert.equal(result.credits, 0);
  assert.equal(result.telegram_chat_linked, false);
  assert.equal(result.identities.length, 0);
  assert.equal(result.is_banned, false);
  assert.equal(result.ban_reason, null);
  assert.equal(result.unfollow_subscription.is_active, false);
  assert.equal(result.unfollow_subscription.channel, null);
  assert.equal(result.stats.submissions_count, 0);
  assert.equal(result.stats.trakteer_orders_count, 0);
  assert.equal(result.stats.trakteer_credits_received, 0);
  assert.equal(result.stats.last_activity_at.toISOString(), "2026-02-01T00:00:00.000Z");
});
