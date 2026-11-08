import assert from "node:assert/strict";
import test from "node:test";
import { decryptSecret, encryptSecret } from "./crypto.js";

test("encryptSecret and decryptSecret preserves user X OAuth tokens", () => {
  const sampleAccessToken = "sample_access_token_abc123_xyz456_secure";
  const sampleRefreshToken = "sample_refresh_token_789_refresh_secret";

  const encAccess = encryptSecret(sampleAccessToken);
  const encRefresh = encryptSecret(sampleRefreshToken);

  assert.ok(Buffer.isBuffer(encAccess));
  assert.ok(Buffer.isBuffer(encRefresh));
  assert.notEqual(encAccess.toString("utf8"), sampleAccessToken);

  const decAccess = decryptSecret(encAccess);
  const decRefresh = decryptSecret(encRefresh);

  assert.equal(decAccess, sampleAccessToken);
  assert.equal(decRefresh, sampleRefreshToken);
});

