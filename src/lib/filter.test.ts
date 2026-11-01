import assert from "node:assert/strict";
import test from "node:test";
import { contentFilter, effectiveLength } from "./filter.js";
import { canTransition, publicBaseError, submitBlocked } from "./base-status.js";

test("rejects urls, extra mentions, blocked words", () => {
  assert.equal(
    contentFilter({
      body: "lihat https://contoh.com ya",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    "FILTER_URL",
  );
  assert.equal(
    contentFilter({
      body: "gabung ke t.me/channelku yuk",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    "FILTER_URL",
  );
  assert.equal(
    contentFilter({
      body: "buka link bit.ly/3xyz sekarang",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    "FILTER_URL",
  );
  assert.equal(
    contentFilter({
      body: "cek toko shopee.co.id/produk/123",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    "FILTER_URL",
  );
  assert.equal(
    contentFilter({
      body: "Halo semuanya. Hari ini saya beli apel seharga Rp 50.000.",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    null,
  );
  assert.equal(
    contentFilter({
      body: "halo @a @b @c",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [],
    }),
    "FILTER_MENTIONS",
  );
  assert.equal(
    contentFilter({
      body: "pesan mengandung judol",
      rejectUrls: true,
      maxMentions: 2,
      maxHashtags: 3,
      rules: [{ kind: "word", value: "judol" }],
    }),
    "FILTER_BLOCKED",
  );
});

test("prefix counts toward max length", () => {
  assert.equal(effectiveLength("hello", "[M] ", ""), 9);
});

test("base status transitions", () => {
  assert.equal(canTransition("draft", "active"), true);
  assert.equal(canTransition("disabled", "active"), false);
  assert.equal(canTransition("disabled", "draft"), true);
  assert.equal(publicBaseError("draft", "valid"), "BASE_DRAFT");
  assert.equal(publicBaseError("paused", "valid"), "BASE_PAUSED");
  assert.equal(submitBlocked("active"), null);
  assert.equal(submitBlocked("paused"), "BASE_PAUSED");
});
