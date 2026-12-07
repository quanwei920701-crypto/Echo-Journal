import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { journalDateFromBasename, journalDateFromContent } from "../src/domain/journal-integrity";

describe("journal integrity", () => {
  it("reads only a valid journal_date from YAML frontmatter", () => {
    assert.equal(journalDateFromContent("---\njournal_date: 2026-09-02\n---\nbody"), "2026-09-02");
    assert.equal(journalDateFromContent("---\njournal_date: '2024-02-29'\n---\n"), "2024-02-29");
    assert.equal(journalDateFromContent("body journal_date: 2026-09-02"), null);
    assert.equal(journalDateFromContent("---\njournal_date: 2026-02-30\n---\n"), null);
  });

  it("uses canonical date filenames as an edit-session anchor", () => {
    assert.equal(journalDateFromBasename("2026-09-02"), "2026-09-02");
    assert.equal(journalDateFromBasename("2026-09-02-copy"), null);
  });
});
