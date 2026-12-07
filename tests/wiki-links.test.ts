import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wikiTargets } from "../src/domain/wiki-links";

describe("mobile-safe wiki link parsing", () => {
  it("reads links, aliases and headings without using embedded notes", () => {
    assert.deepEqual(
      wikiTargets("[[2026-01-01]] [[folder/day#section|label]] ![[image]] [[2026-01-01]]"),
      ["2026-01-01", "folder/day"],
    );
  });

  it("does not mistake a normal exclamation mark before text for an embed", () => {
    assert.deepEqual(wikiTargets("Great! text [[day]]"), ["day"]);
  });
});
