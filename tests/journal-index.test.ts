import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { JournalIndex, type CachedFileMetadata, type JournalFileLike } from "../src/domain/journal-index";

interface MockFile extends JournalFileLike {
  path: string;
  basename: string;
  stat: { mtime: number };
}

function makeFile(path: string, mtime = 100): MockFile {
  const basename = path.split("/").pop()!.replace(/\.md$/, "");
  return { path, basename, stat: { mtime } };
}

function journalMeta(date: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    echo_schema_version: 1,
    journal: "echo-journal",
    journal_date: date,
    entry_type: "journal",
    mood_id: "happy",
    created_at: `${date}T08:00:00.000Z`,
    updated_at: `${date}T08:00:00.000Z`,
    backfilled: false,
    ...overrides,
  };
}

function createHarness(initialFolder = "Journal") {
  let folder = initialFolder;
  const files = new Map<string, MockFile>();
  const caches = new Map<string, CachedFileMetadata>();
  const contents = new Map<string, string>();
  const links = new Map<string, string[]>();
  const readCalls: string[] = [];

  const isJournalPath = (path: string) => path === folder || path.startsWith(`${folder}/`);

  const index = new JournalIndex<MockFile>({
    getFolder: () => folder,
    isJournalPath,
    getMarkdownFiles: () => [...files.values()],
    getFileByPath: (path) => files.get(path) ?? null,
    getCachedMetadata: (file) => caches.get(file.path) ?? { cached: false },
    getResolvedLinks: (path) => links.get(path) ?? [],
    readContent: async (file) => {
      readCalls.push(file.path);
      const value = contents.get(file.path);
      if (value === undefined) throw new Error(`missing: ${file.path}`);
      return value;
    },
    parseFrontmatter: (content) => {
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
      if (!match?.[1]) return {};
      const parsed: Record<string, unknown> = {};
      for (const line of match[1].split(/\r?\n/)) {
        const idx = line.indexOf(":");
        if (idx < 0) continue;
        const key = line.slice(0, idx).trim();
        const rawValue = line.slice(idx + 1).trim();
        if (rawValue === "true") parsed[key] = true;
        else if (rawValue === "false") parsed[key] = false;
        else if (/^\d+$/.test(rawValue)) parsed[key] = Number(rawValue);
        else parsed[key] = rawValue.replace(/^["']|["']$/g, "");
      }
      return parsed;
    },
  });

  return {
    index,
    files,
    caches,
    contents,
    links,
    readCalls,
    setFolder: (next: string) => { folder = next; },
    addFile: (path: string, options: { cache?: CachedFileMetadata; content?: string; mtime?: number; resolvedLinks?: string[] } = {}) => {
      const file = makeFile(path, options.mtime ?? 100);
      files.set(path, file);
      if (options.cache) caches.set(path, options.cache);
      if (options.content !== undefined) contents.set(path, options.content);
      if (options.resolvedLinks) links.set(path, options.resolvedLinks);
      return file;
    },
  };
}

describe("JournalIndex metadataCache performance and correctness", () => {
  it("lists 1,000 cached records and finds candidates by date with zero disk reads", async () => {
    const harness = createHarness("Journal");
    harness.index.markEventDriven();
    for (let i = 0; i < 1000; i += 1) {
      const date = new Date(Date.UTC(2023, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      const path = `Journal/${date.slice(0, 4)}/${date}.md`;
      harness.addFile(path, {
        cache: { cached: true, frontmatter: journalMeta(date), tags: ["#daily"] },
        content: `---\njournal_date: ${date}\n---\nBody for ${date}`,
      });
    }

    const records = await harness.index.listRecords();
    const candidates = await harness.index.candidatesByDate("2024-06-15");

    assert.equal(records.length, 1000);
    assert.equal(records[0]?.body, "");
    assert.deepEqual(records[0]?.tags, ["daily"]);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.path, "Journal/2024/2024-06-15.md");
    assert.equal(harness.readCalls.length, 0);
  });

  it("finds drafts and duplicate dates in candidatesByDate without leaking drafts into listRecords", async () => {
    const harness = createHarness("Journal");
    harness.index.markEventDriven();
    harness.addFile("Journal/2026-09-01.md", {
      cache: { cached: true, frontmatter: journalMeta("2026-09-01"), tags: [] },
    });
    harness.addFile("Journal/2026-09-01-dup.md", {
      cache: { cached: true, frontmatter: { echo_schema_version: 1, journal_draft: true, journal_date: "2026-09-01" }, tags: [] },
    });
    harness.addFile("Journal/2026-09-02.md", {
      cache: { cached: true, frontmatter: { echo_schema_version: 1, journal_draft: true, journal_date: "2026-09-02" }, tags: [] },
    });
    harness.addFile("Journal/ordinary-note.md", {
      cache: { cached: true, frontmatter: undefined, tags: [] },
    });

    const dupCandidates = await harness.index.candidatesByDate("2026-09-01");
    const draftCandidates = await harness.index.candidatesByDate("2026-09-02");
    const records = await harness.index.listRecords();

    assert.deepEqual(dupCandidates.map((file) => file.path), ["Journal/2026-09-01-dup.md", "Journal/2026-09-01.md"]);
    assert.deepEqual(draftCandidates.map((file) => file.path), ["Journal/2026-09-02.md"]);
    assert.deepEqual(records.map((entry) => entry.path), ["Journal/2026-09-01.md"]);
    assert.equal(harness.readCalls.length, 0);
  });

  it("falls back to disk read only for files missing from metadataCache", async () => {
    const harness = createHarness("Journal");
    harness.index.markEventDriven();
    harness.addFile("Journal/2026-09-01.md", {
      cache: { cached: true, frontmatter: journalMeta("2026-09-01"), tags: [] },
    });
    harness.addFile("Journal/2026-09-02.md", {
      content: [
        "---",
        "echo_schema_version: 1",
        "journal: echo-journal",
        "journal_date: 2026-09-02",
        "entry_type: journal",
        "created_at: 2026-09-02T08:00:00.000Z",
        "updated_at: 2026-09-02T08:00:00.000Z",
        "backfilled: false",
        "---",
        "Cold file body",
      ].join("\n"),
    });

    const records = await harness.index.listRecords();
    assert.deepEqual(records.map((entry) => entry.date), ["2026-09-02", "2026-09-01"]);
    assert.deepEqual(harness.readCalls, ["Journal/2026-09-02.md"]);
  });

  it("handles incremental metadata changes, renames, deletes, write-through, and folder switches", async () => {
    const harness = createHarness("Journal");
    harness.index.markEventDriven();
    const initial = harness.addFile("Journal/2026-09-01.md", {
      cache: { cached: true, frontmatter: journalMeta("2026-09-01", { mood_id: "calm" }), tags: ["#walk"] },
      resolvedLinks: ["Journal/2026-09-02.md", "Other/note.md"],
    });

    let records = await harness.index.listRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.frontmatter.mood_id, "calm");
    assert.deepEqual(records[0]?.links, ["Journal/2026-09-02.md"]);

    // Write-through draft creation before metadataCache fires
    const draftFile = harness.addFile("Journal/2026-09-02.md");
    harness.index.upsertDraft(draftFile, "2026-09-02");
    assert.deepEqual((await harness.index.candidatesByDate("2026-09-02")).map((f) => f.path), ["Journal/2026-09-02.md"]);
    assert.equal((await harness.index.listRecords()).length, 1);

    // Write-through finalize upgrades draft into indexed record immediately
    harness.index.upsertFromFrontmatter(draftFile, journalMeta("2026-09-02", { mood_id: "excited" }), ["spark"]);
    records = await harness.index.listRecords();
    assert.deepEqual(records.map((r) => [r.date, r.frontmatter.mood_id]), [
      ["2026-09-02", "excited"],
      ["2026-09-01", "calm"],
    ]);

    // Incremental metadata change
    harness.index.onMetadataChanged(initial, journalMeta("2026-09-01", { mood_id: "happy" }), ["#sun"]);
    records = await harness.index.listRecords();
    assert.equal(records.find((r) => r.date === "2026-09-01")?.frontmatter.mood_id, "happy");
    assert.deepEqual(records.find((r) => r.date === "2026-09-01")?.tags, ["sun"]);

    // Rename out of folder removes entry; delete removes remaining entry
    harness.files.delete(initial.path);
    const moved = makeFile("Archive/2026-09-01.md");
    harness.files.set(moved.path, moved);
    harness.index.onFileRenamed(moved, initial.path);
    assert.deepEqual((await harness.index.candidatesByDate("2026-09-01")), []);

    harness.files.delete(draftFile.path);
    harness.index.onFileDeleted(draftFile.path);
    assert.deepEqual(await harness.index.listRecords(), []);

    // Folder switch rebuilds index for new folder
    harness.setFolder("Archive");
    harness.caches.set(moved.path, { cached: true, frontmatter: journalMeta("2026-09-01"), tags: [] });
    records = await harness.index.listRecords();
    assert.deepEqual(records.map((r) => r.path), ["Archive/2026-09-01.md"]);
    assert.equal(harness.readCalls.length, 0);
  });

  it("lazily reads and caches bodies by mtime and hydrates on demand", async () => {
    const harness = createHarness("Journal");
    harness.index.markEventDriven();
    const file = harness.addFile("Journal/2026-09-01.md", {
      mtime: 100,
      cache: { cached: true, frontmatter: journalMeta("2026-09-01"), tags: [] },
      content: "---\njournal_date: 2026-09-01\n---\nFirst version",
    });

    const entries = await harness.index.listRecords();
    assert.equal(entries[0]?.body, "");
    assert.equal(harness.readCalls.length, 0);

    // First read hits disk, second read hits mtime cache
    assert.equal(await harness.index.readBody(file.path), "First version");
    assert.equal(await harness.index.readBody(file.path), "First version");
    assert.equal(harness.readCalls.length, 1);

    // mtime bump invalidates body cache
    file.stat.mtime = 200;
    harness.contents.set(file.path, "---\njournal_date: 2026-09-01\n---\nUpdated version");
    const hydrated = await harness.index.hydrateBodies(entries);
    assert.equal(hydrated[0]?.body, "Updated version");
    assert.equal(harness.readCalls.length, 2);

    // listRecords({ includeBody: true }) returns cached body without extra disk read
    const full = await harness.index.listRecords({ includeBody: true });
    assert.equal(full[0]?.body, "Updated version");
    assert.equal(harness.readCalls.length, 2);
  });
});

describe("Phase 1 Obsidian review compliance guards", () => {
  it("does not detach leaves in onunload", () => {
    const main = readFileSync("src/main.ts", "utf8");
    assert.doesNotMatch(main, /detachLeavesOfType/);
  });

  it("does not hardcode Chinese text or obsolete donut classes in styles.css", () => {
    const css = readFileSync("styles.css", "utf8");
    assert.doesNotMatch(css, /\p{Script=Han}/u);
    assert.doesNotMatch(css, /echo-journal__donut/);
    assert.doesNotMatch(css, /echo-journal__chart-row/);
    assert.match(css, /attr\(data-today-badge\)/);
  });

  it("does not write or create hidden Vault-root recovery directories", () => {
    const recovery = readFileSync("src/services/recovery-service.ts", "utf8");
    for (const forbidden of [".mkdir(", ".write(", ".remove(", ".rename("]) {
      assert.equal(recovery.includes(forbidden), false, forbidden);
    }
  });
});
