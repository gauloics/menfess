import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { parseAndVerifyInitData } from "./telegram-init.js";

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
