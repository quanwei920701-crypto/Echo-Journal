import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ExternalDailyNotesIndex,
  mergeEchoPool,
  validateExternalDailyNotesFolder,
  type ExternalDailyNoteFileLike,
} from "../src/domain/external-daily-notes";
import type { CachedFileMetadata } from "../src/domain/journal-index";
import { EchoService } from "../src/services/echo-service";
import { DEFAULT_SETTINGS, loadSettings } from "../src/services/settings";
import { entry } from "./fixtures";

interface MockExternalFile extends ExternalDailyNoteFileLike {
  path: string;
  basename: string;
  stat: { mtime: number; ctime: number; size?: number };
}

function makeFile(path: string, mtime = 1000): MockExternalFile {
  const basename = path.split("/").pop()!.replace(/\.md$/, "");
  return { path, basename, stat: { mtime, ctime: mtime } };
}

function createHarness(initialExternal = "Daily Notes", initialJournal = "Journal") {
  let externalFolder = initialExternal;
  let journalFolder = initialJournal;
  const files = new Map<string, MockExternalFile>();
  const caches = new Map<string, CachedFileMetadata>();
  const contents = new Map<string, string>();
  const links = new Map<string, string[]>();
  const readCalls: string[] = [];

  const isJournalPath = (path: string) => path === journalFolder || path.startsWith(`${journalFolder}/`);
  const isExternalPath = (path: string) => {
    if (!externalFolder || isJournalPath(path)) return false;
    return path === externalFolder || path.startsWith(`${externalFolder}/`);
  };

  const index = new ExternalDailyNotesIndex<MockExternalFile>({
    getExternalFolder: () => externalFolder,
    getJournalFolder: () => journalFolder,
    isExternalPath,
    isEchoPoolPath: (path) => isJournalPath(path) || isExternalPath(path),
    getMarkdownFiles: () => [...files.values()],
    getFileByPath: (path) => files.get(path) ?? null,
    getCachedMetadata: (file) => caches.get(file.path) ?? { cached: false },
    getResolvedLinks: (path) => links.get(path) ?? [],
    readContent: async (file) => {
      readCalls.push(file.path);
      return contents.get(file.path) ?? "";
    },
  });

  return {
    index,
    files,
    caches,
    contents,
    links,
    readCalls,
    setExternalFolder: (next: string) => { externalFolder = next; },
    setJournalFolder: (next: string) => { journalFolder = next; },
    addFile: (path: string, options: { tags?: string[]; content?: string; resolvedLinks?: string[]; mtime?: number } = {}) => {
      const file = makeFile(path, options.mtime ?? 1000);
      files.set(path, file);
      caches.set(path, { cached: true, tags: options.tags ?? [] });
      if (options.content !== undefined) contents.set(path, options.content);
      if (options.resolvedLinks) links.set(path, options.resolvedLinks);
      return file;
    },
  };
}

describe("external Daily Notes validation and settings", () => {
  it("validates empty, safe, unsafe, and overlapping folder paths", () => {
    assert.deepEqual(validateExternalDailyNotesFolder("", "Journal"), { ok: true, normalized: "" });
    assert.deepEqual(validateExternalDailyNotesFolder("  Daily Notes/  ", "Journal"), { ok: true, normalized: "Daily Notes" });
    assert.deepEqual(validateExternalDailyNotesFolder("../Daily", "Journal"), { ok: false, reason: "unsafe" });
    assert.deepEqual(validateExternalDailyNotesFolder("/Daily", "Journal"), { ok: false, reason: "unsafe" });
    assert.deepEqual(validateExternalDailyNotesFolder("Journal", "Journal"), { ok: false, reason: "overlap" });
    assert.deepEqual(validateExternalDailyNotesFolder("Journal/Sub", "Journal"), { ok: false, reason: "overlap" });
    assert.deepEqual(validateExternalDailyNotesFolder("Archive", "Archive/Journal"), { ok: false, reason: "overlap" });
  });

  it("preserves valid externalDailyNotesFolder in settings and defaults legacy settings to empty", () => {
    assert.equal(loadSettings(undefined).externalDailyNotesFolder, "");
    assert.equal(loadSettings({ externalDailyNotesFolder: "Daily Notes" }).externalDailyNotesFolder, "Daily Notes");
    assert.equal(loadSettings({ externalDailyNotesFolder: "../escape" }).externalDailyNotesFolder, "");
  });
});

describe("read-only ExternalDailyNotesIndex", () => {
  it("indexes YYYY-MM-DD notes across nested folders with zero disk reads and ignores non-date files", () => {
    const harness = createHarness("Daily Notes", "Journal");
    harness.index.markEventDriven();
    harness.addFile("Daily Notes/2025-09-12.md", {
      tags: ["#travel", "#coffee"],
      resolvedLinks: ["Journal/2026/2026-09-12.md", "Other/Random.md"],
    });
    harness.addFile("Daily Notes/2024/2024-09-12.md", { tags: ["#memory"] });
    harness.addFile("Daily Notes/README.md", { tags: ["#ignored"] });
    harness.addFile("Daily Notes/2025-02-30.md", { tags: ["#invalid-date"] });
    harness.addFile("Other/2025-09-12.md", { tags: ["#outside"] });

    const entries = harness.index.listEntries();
    assert.equal(harness.index.countEligible(), 2);
    assert.deepEqual(entries.map((item) => [item.date, item.source, item.tags, item.links]), [
      ["2025-09-12", "external", ["travel", "coffee"], ["Journal/2026/2026-09-12.md"]],
      ["2024-09-12", "external", ["memory"], []],
    ]);
    assert.equal(harness.readCalls.length, 0);
  });

  it("handles incremental create, metadata change, rename, delete, folder clear, and lazy body cache", async () => {
    const harness = createHarness("Daily Notes", "Journal");
    harness.index.markEventDriven();
    const note = harness.addFile("Daily Notes/2025-09-12.md", {
      mtime: 100,
      tags: ["#first"],
      content: "---\ntitle: Old\n---\nWalked by the river",
    });

    assert.equal(harness.index.listEntries().length, 1);
    assert.equal(await harness.index.readBody(note.path), "Walked by the river");
    assert.equal(await harness.index.readBody(note.path), "Walked by the river");
    assert.equal(harness.readCalls.length, 1);

    // Metadata update invalidates cached body and updates tags
    note.stat.mtime = 200;
    harness.contents.set(note.path, "Walked by the lake");
    harness.index.onMetadataChanged(note, ["#second"]);
    assert.deepEqual(harness.index.listEntries()[0]?.tags, ["second"]);
    assert.equal(await harness.index.readBody(note.path), "Walked by the lake");
    assert.equal(harness.readCalls.length, 2);

    // Rename & delete
    const added = harness.addFile("Daily Notes/2025-09-13.md", { tags: ["#new"] });
    harness.index.onFileCreated(added);
    assert.equal(harness.index.countEligible(), 2);

    harness.files.delete(added.path);
    harness.index.onFileDeleted(added.path);
    assert.equal(harness.index.countEligible(), 1);

    // Clearing folder disables external index
    harness.setExternalFolder("");
    assert.equal(harness.index.countEligible(), 0);
    assert.deepEqual(harness.index.listEntries(), []);
  });

  it("merges echo pool with managed entries taking precedence on duplicate dates and works with EchoService", async () => {
    const managedToday = entry("2026-09-12", "calm", { tags: ["coffee"], links: ["Daily Notes/2025-03-01.md"] });
    const managedSameYear = entry("2025-09-12", "happy", { tags: ["family"] });

    const externalSameDateAsManaged = { ...entry("2025-09-12", "angry", { path: "Daily Notes/2025-09-12.md" }), source: "external" as const };
    const externalAnniversary = {
      ...entry("2024-09-12", "calm", { path: "Daily Notes/2024-09-12.md", tags: ["autumn"] }),
      source: "external" as const,
      frontmatter: { ...entry("2024-09-12", "calm").frontmatter, mood_id: undefined },
    };
    const externalTagMatch = {
      ...entry("2025-05-01", "calm", { path: "Daily Notes/2025-05-01.md", tags: ["coffee"] }),
      source: "external" as const,
      frontmatter: { ...entry("2025-05-01", "calm").frontmatter, mood_id: undefined },
    };
    const externalLinkMatch = {
      ...entry("2025-03-01", "calm", { path: "Daily Notes/2025-03-01.md" }),
      source: "external" as const,
      frontmatter: { ...entry("2025-03-01", "calm").frontmatter, mood_id: undefined },
    };

    const pool = mergeEchoPool(
      [managedToday, managedSameYear],
      [externalSameDateAsManaged, externalAnniversary, externalTagMatch, externalLinkMatch],
    );

    // Managed 2025-09-12 wins over external 2025-09-12
    const sept12_2025 = pool.filter((item) => item.date === "2025-09-12");
    assert.equal(sept12_2025.length, 1);
    assert.equal(sept12_2025[0]?.path, managedSameYear.path);

    const echoService = new EchoService(
      { listEntries: async () => [managedToday, managedSameYear], listEchoEntries: async () => pool } as never,
      () => DEFAULT_SETTINGS,
    );

    const anniversaries = await echoService.find(managedToday, "anniversary");
    assert.deepEqual(anniversaries.map((item) => [item.date, item.source ?? "managed"]), [
      ["2025-09-12", "managed"],
      ["2024-09-12", "external"],
    ]);

    const connected = await echoService.find(managedToday, "super");
    assert.deepEqual(connected.map((item) => item.path), [
      "Daily Notes/2025-03-01.md",
      "Daily Notes/2025-05-01.md",
    ]);

    const moodEchoes = await echoService.find(managedToday, "mood");
    assert.deepEqual(moodEchoes, []);
  });

  it("recognizes multi-format historical dates, selects same-day winners, and reports scan stats", () => {
    const harness = createHarness("Daily Notes", "Journal");
    harness.index.markEventDriven();

    harness.addFile("Daily Notes/2025年3月5日.md", { tags: ["#spring"] });
    harness.addFile("Daily Notes/2025-03-05 散步.md", { tags: ["#walk"] });
    harness.addFile("Daily Notes/2024/09/12 郊游.md", { tags: ["#trip"] });
    harness.addFile("Daily Notes/无日期标题.md", { tags: ["#plain"] });
    harness.caches.set("Daily Notes/随记.md", { cached: true, tags: ["#fm"], frontmatter: { date: "2025-04-01" } });
    harness.files.set("Daily Notes/随记.md", {
      path: "Daily Notes/随记.md",
      basename: "随记",
      stat: { mtime: 1000, ctime: 1000, size: 300 },
    });

    const entries = harness.index.listEntries();
    assert.deepEqual(entries.map((item) => [item.date, item.path]), [
      ["2025-04-01", "Daily Notes/随记.md"],
      ["2025-03-05", "Daily Notes/2025年3月5日.md"],
      ["2024-09-12", "Daily Notes/2024/09/12 郊游.md"],
    ]);
    assert.deepEqual(harness.index.stats(), {
      indexed: 3,
      duplicateSkipped: 1,
      unrecognized: 1,
      totalScanned: 5,
    });
  });

  it("keeps ExternalDailyNotesIndex strictly read-only", () => {
    const source = readFileSync("src/domain/external-daily-notes.ts", "utf8");
    for (const forbidden of ["vault.create(", "vault.modify(", "processFrontMatter(", ".write(", ".remove(", ".rename("]) {
      assert.equal(source.includes(forbidden), false, forbidden);
    }
  });
});
