import assert from "node:assert/strict";
import test from "node:test";
import { safeReturnTo } from "./urls.js";

test("return_to only allows relative paths", () => {
  assert.equal(safeReturnTo("/b/kampus-a"), "/b/kampus-a");
  assert.equal(safeReturnTo("//evil"), null);
  assert.equal(safeReturnTo("https://evil.example"), null);
  assert.equal(safeReturnTo("http://x"), null);
});
