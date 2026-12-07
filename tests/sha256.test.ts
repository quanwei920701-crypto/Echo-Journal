import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sha256Hex } from "../src/domain/sha256";

describe("mobile-safe SHA-256", () => {
  it("matches published ASCII and UTF-8 vectors", () => {
    assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(sha256Hex("回响日记"), "cbb6e36128993bd071bbbe08aa29d33a947ef2aacc93368a186f795fcf7ac712");
  });
});
