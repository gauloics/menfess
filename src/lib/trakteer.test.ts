import assert from "node:assert/strict";
import test from "node:test";
import { extractPayCode, parseTipPayload } from "./trakteer-parse.js";

test("extracts MF pay code from supporter message", () => {
  assert.equal(extractPayCode("halo MF-AB23CD terima kasih"), "MF-AB23CD");
  assert.equal(extractPayCode("tanpa kode"), null);
});

test("parses nested trakteer webhook bodies", () => {
  const tip = parseTipPayload({
    data: {
      order_id: "ord-1",
      quantity: 3,
      supporter_message: "kode MF-XYZ234",
      type: "new-tip-success",
    },
  });
  assert.equal(tip?.orderId, "ord-1");
  assert.equal(tip?.quantity, 3);
  assert.equal(extractPayCode(tip?.message ?? ""), "MF-XYZ234");
});
