import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { parseAndVerifyInitData } from "./telegram-init.js";
import { formatTelegramGuidance, isCancelCommand, isTautanCommand, startPayload, tautanCode } from "./telegram.js";

function sign(botToken: string, fields: Record<string, string>) {
  const params = new URLSearchParams(fields);
  const dataCheckString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(dataCheckString).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

test("accepts valid telegram initData and rejects bad hash", () => {
  const token = "123:abc";
  const user = JSON.stringify({ id: 42, username: "gdk" });
  const good = sign(token, { auth_date: String(Math.floor(Date.now() / 1000)), user });
  const parsed = parseAndVerifyInitData(good, token);
  assert.equal(parsed?.id, 42);
  const bad = good.replace(/hash=/, "hash=00");
  assert.equal(parseAndVerifyInitData(bad, token), null);
});

test("isTautanCommand recognizes /tautan and /tautkan with and without code", () => {
  assert.equal(isTautanCommand("/tautkan"), true);
  assert.equal(isTautanCommand("/tautan"), true);
  assert.equal(isTautanCommand("/tautkan 123456"), true);
  assert.equal(isTautanCommand("/tautan 987654"), true);
  assert.equal(isTautanCommand("/tautkan@mybot"), true);
  assert.equal(isTautanCommand("/start"), false);
  assert.equal(isTautanCommand("halo"), false);
});

test("tautanCode extracts link code correctly", () => {
  assert.equal(tautanCode("/tautkan 123456"), "123456");
  assert.equal(tautanCode("/tautan 987654"), "987654");
  assert.equal(tautanCode("/tautkan@mybot 654321"), "654321");
  assert.equal(tautanCode("/tautkan"), null);
  assert.equal(tautanCode("/tautan"), null);
  assert.equal(tautanCode("/tautkan abc"), null);
});

test("isCancelCommand recognizes /batal and /cancel variants", () => {
  assert.equal(isCancelCommand("/batal"), true);
  assert.equal(isCancelCommand("/cancel"), true);
  assert.equal(isCancelCommand("batal"), true);
  assert.equal(isCancelCommand("cancel"), true);
  assert.equal(isCancelCommand("/batal@mybot"), true);
  assert.equal(isCancelCommand("/start"), false);
});

test("startPayload parses /start arguments correctly", () => {
  assert.equal(startPayload("/start tautan"), "tautan");
  assert.equal(startPayload("/start taut_123456"), "taut_123456");
  assert.equal(startPayload("/start base-alpha"), "base-alpha");
  assert.equal(startPayload("/start"), null);
});

test("formatTelegramGuidance responds with points and AE_Confess guidance when all unfollow conditions are met", () => {
  const result = formatTelegramGuidance(undefined, {
    hasX: true,
    unfollowSubActive: true,
    tgChannelActive: true,
    userPoints: 25,
    xHandle: "alice_x",
    tgUsername: "alice_tg",
  });

  assert.match(result.text, /Halo @alice_tg!/);
  assert.match(result.text, /@alice_x/);
  assert.match(result.text, /Saldo Poin Tools: 25 Poin/);
  assert.match(result.text, /Saluran Notifikasi Telegram: Aktif/);
  assert.match(result.text, /belum ada fitur lain yang dapat dilakukan melalui chat bot ini/);
  assert.match(result.text, /DM langsung ke akun @AE_Confess/);
  assert.equal(result.buttonText, "🚀 Buka Mini App");
});

test("formatTelegramGuidance falls back gracefully when user has X but unfollow sub is not active", () => {
  const result = formatTelegramGuidance(undefined, {
    hasX: true,
    unfollowSubActive: false,
    tgChannelActive: false,
  });

  assert.match(result.text, /Akun Anda sudah tertaut dengan X/);
  assert.equal(result.buttonText, "🚀 Buka Form Menfess");
});
