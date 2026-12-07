import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const mainSource = readFileSync("src/main.ts", "utf8");
const journalSource = readFileSync("src/services/journal-service.ts", "utf8");
const wikiSource = readFileSync("src/domain/wiki-links.ts", "utf8");

describe("mobile-safe startup", () => {
  it("registers the plugin before starting recovery discovery", () => {
    const onload = mainSource.slice(mainSource.indexOf("async onload"), mainSource.indexOf("private async finishStartup"));
    assert.doesNotMatch(onload, /await this\.journals\.managedMarkdownSummary/);
    assert.match(onload, /onLayoutReady\(\(\) => \{[\s\S]*void this\.finishStartup/);
  });

  it("limits normal startup discovery and yields during large recovery scans", () => {
    const summary = journalSource.slice(
      journalSource.indexOf("async managedMarkdownSummary"),
      journalSource.indexOf("async applyHabitHistory"),
    );
    assert.match(summary, /options\.exhaustive \|\| this\.isJournalPath/);
    assert.match(summary, /metadataCache\.getFileCache/);
    assert.match(summary, /\(index \+ 1\) % 40 === 0/);
    assert.match(summary, /window\.setTimeout/);
  });

  it("keeps the production bundle parseable by older iOS WebViews", () => {
    assert.doesNotMatch(wikiSource, /\(\?<!!\)/);
  });
});
