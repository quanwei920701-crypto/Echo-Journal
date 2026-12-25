import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type App, type TAbstractFile, normalizePath, parseYaml, stringifyYaml, TFile, TFolder } from "obsidian";
import { type EchoJournalSettings, type HabitDefinition, type LocalDate } from "../src/domain/models";
import { analyzeHealthSnapshot } from "../src/domain/health";
import { DEFAULT_SETTINGS } from "../src/services/settings";
import { setLocale } from "../src/i18n";
import { DuplicateJournalDateError, JournalConflictError, JournalService } from "../src/services/journal-service";

setLocale("en");

function splitFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) return { frontmatter: {}, body: content };
  const parsed: unknown = parseYaml(match[1] ?? "");
  return {
    frontmatter: parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {},
    body: match[2] ?? "",
  };
}

function serializeMarkdown(frontmatter: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(frontmatter)}---\n${body}`;
}

function makeHabit(id: string, label: string, createdAt: string, trackingOrigin: LocalDate): HabitDefinition {
  return {
    habitId: id,
    label,
    createdAt,
    trackingOrigin,
    status: "active",
    archivedAt: null,
    order: 0,
  };
}

interface HarnessOptions {
  useYearFolders?: boolean;
  journalFolder?: string;
  habits?: HabitDefinition[];
  failRename?: () => Error | null;
  failProcessFrontMatter?: () => Error | null;
}

function createVaultHarness(options: HarnessOptions = {}) {
  const files = new Map<string, TFile>();
  const folders = new Map<string, TFolder>();
  const contents = new Map<string, string>();
  const caches = new Map<string, { frontmatter?: Record<string, unknown> }>();
  const trashedPaths: string[] = [];
  const renamed: Array<{ from: string; to: string }> = [];

  const settings: EchoJournalSettings = {
    ...DEFAULT_SETTINGS,
    onboardingComplete: true,
    journalFolder: options.journalFolder ?? "Journal",
    useYearFolders: options.useYearFolders ?? true,
    habits: options.habits ?? [],
  };

  function ensureFolderSync(path: string): TFolder {
    const clean = normalizePath(path);
    const existing = folders.get(clean);
    if (existing) return existing;
    const parts = clean.split("/");
    let current = "";
    let folder = new TFolder();
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const found = folders.get(current);
      if (found) {
        folder = found;
      } else {
        const created = new TFolder();
        created.path = current;
        created.name = part;
        folders.set(current, created);
        folder = created;
      }
    }
    return folder;
  }

  function addFile(path: string, content: string, mtime = 100): TFile {
    const clean = normalizePath(path);
    const parts = clean.split("/");
    const name = parts.pop() ?? clean;
    if (parts.length > 0) ensureFolderSync(parts.join("/"));
    const file = new TFile();
    file.path = clean;
    file.name = name;
    file.basename = name.replace(/\.md$/, "");
    file.extension = name.endsWith(".md") ? "md" : "";
    file.stat = { ctime: mtime, mtime, size: content.length };
    files.set(clean, file);
    contents.set(clean, content);
    const { frontmatter } = splitFrontmatter(content);
    caches.set(clean, { frontmatter });
    return file;
  }

  const vault = {
    getAbstractFileByPath(path: string): TAbstractFile | null {
      const clean = normalizePath(path);
      return files.get(clean) ?? folders.get(clean) ?? null;
    },
    getMarkdownFiles(): TFile[] {
      return [...files.values()].filter((file) => file.extension === "md");
    },
    getFiles(): TFile[] {
      return [...files.values()];
    },
    async read(file: TFile): Promise<string> {
      const content = contents.get(file.path);
      if (content === undefined) throw new Error(`Missing file: ${file.path}`);
      return content;
    },
    async cachedRead(file: TFile): Promise<string> {
      return this.read(file);
    },
    async create(path: string, content: string): Promise<TFile> {
      const clean = normalizePath(path);
      if (files.has(clean)) throw new Error(`File already exists: ${clean}`);
      return addFile(clean, content, Date.now());
    },
    async createFolder(path: string): Promise<TFolder> {
      return ensureFolderSync(path);
    },
    async modify(file: TFile, content: string): Promise<void> {
      contents.set(file.path, content);
      file.stat.mtime = Date.now();
      file.stat.size = content.length;
      caches.set(file.path, { frontmatter: splitFrontmatter(content).frontmatter });
    },
  };

  const fileManager = {
    async trashFile(file: TFile): Promise<void> {
      trashedPaths.push(file.path);
      files.delete(file.path);
      contents.delete(file.path);
      caches.delete(file.path);
    },
    async renameFile(file: TFile, newPath: string): Promise<void> {
      const err = options.failRename?.();
      if (err) throw err;
      const oldPath = file.path;
      const clean = normalizePath(newPath);
      const content = contents.get(oldPath);
      if (content === undefined) throw new Error(`Missing source file: ${oldPath}`);
      const parts = clean.split("/");
      const name = parts.pop() ?? clean;
      if (parts.length > 0) ensureFolderSync(parts.join("/"));
      const cache = caches.get(oldPath);
      files.delete(oldPath);
      contents.delete(oldPath);
      caches.delete(oldPath);
      file.path = clean;
      file.name = name;
      file.basename = name.replace(/\.md$/, "");
      files.set(clean, file);
      contents.set(clean, content);
      if (cache) caches.set(clean, cache);
      renamed.push({ from: oldPath, to: clean });
    },
    async processFrontMatter(file: TFile, fn: (frontmatter: Record<string, unknown>) => void): Promise<void> {
      const err = options.failProcessFrontMatter?.();
      if (err) throw err;
      const content = contents.get(file.path);
      if (content === undefined) throw new Error(`Missing file: ${file.path}`);
      const { frontmatter, body } = splitFrontmatter(content);
      fn(frontmatter);
      const nextContent = serializeMarkdown(frontmatter, body);
      contents.set(file.path, nextContent);
      caches.set(file.path, { frontmatter: { ...frontmatter } });
    },
  };

  const metadataCache = {
    resolvedLinks: {} as Record<string, Record<string, number>>,
    getFileCache(file: TFile) {
      return caches.get(file.path) ?? null;
    },
    on() {
      return {};
    },
  };

  const app = { vault, fileManager, metadataCache } as unknown as App;
  const service = new JournalService(app, () => settings);

  return {
    service,
    settings,
    files,
    folders,
    contents,
    caches,
    trashedPaths,
    renamed,
    addFile,
  };
}

const NOW = new Date("2026-12-25T10:00:00.000Z");

describe("JournalService changeEntryDate and inspectDateChange", () => {
  it("moves a finalized entry to an empty date across flat and year-folder layouts and toggles backfilled", async () => {
    const yearHarness = createVaultHarness({ useYearFolders: true });
    const todayFile = yearHarness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
        created_at: "2026-12-25T08:00:00.000Z",
        updated_at: "2026-12-25T08:00:00.000Z",
        backfilled: false,
      }, "# Today\nWrong date entry"),
    );

    const movedToPast = await yearHarness.service.changeEntryDate(todayFile, "2026-12-25", "2025-12-31", NOW);
    assert.equal(movedToPast.oldPath, "Journal/2026/2026-12-25.md");
    assert.equal(movedToPast.newPath, "Journal/2025/2025-12-31.md");
    assert.equal(movedToPast.mergedRecordOnly, false);
    assert.ok(yearHarness.folders.has("Journal/2025"));
    const pastMeta = splitFrontmatter(yearHarness.contents.get("Journal/2025/2025-12-31.md") ?? "").frontmatter;
    assert.equal(pastMeta.journal_date, "2025-12-31");
    assert.equal(pastMeta.backfilled, true);
    assert.equal(typeof pastMeta.backfilled_at, "string");

    const movedBackToToday = await yearHarness.service.changeEntryDate(movedToPast.file, "2025-12-31", "2026-12-25", NOW);
    assert.equal(movedBackToToday.newPath, "Journal/2026/2026-12-25.md");
    const todayMeta = splitFrontmatter(yearHarness.contents.get("Journal/2026/2026-12-25.md") ?? "").frontmatter;
    assert.equal(todayMeta.journal_date, "2026-12-25");
    assert.equal(todayMeta.backfilled, false);
    assert.equal(todayMeta.backfilled_at, undefined);

    const flatHarness = createVaultHarness({ useYearFolders: false });
    const flatFile = flatHarness.addFile(
      "Journal/2026-12-24.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-24",
        entry_type: "journal",
        mood_id: "happy",
        created_at: "2026-12-24T08:00:00.000Z",
        updated_at: "2026-12-24T08:00:00.000Z",
        backfilled: true,
      }, "Flat layout"),
    );
    const flatMoved = await flatHarness.service.changeEntryDate(flatFile, "2026-12-24", "2025-11-01", NOW);
    assert.equal(flatMoved.newPath, "Journal/2025-11-01.md");
  });

  it("merges habits when moving onto a body-less record-only file, drops untrackable source not_done, and passes analyzeHealth", async () => {
    const habits: HabitDefinition[] = [
      makeHabit("read", "Read", "2026-12-01T00:00:00.000Z", "2026-12-01"),
      makeHabit("walk", "Walk", "2026-12-01T00:00:00.000Z", "2026-12-01"),
      makeHabit("journal", "Journal", "2026-12-01T00:00:00.000Z", "2026-12-01"),
      makeHabit("late-habit", "Late Habit", "2026-12-22T00:00:00.000Z", "2026-12-22"),
    ];
    const harness = createVaultHarness({ habits });
    const sourceFile = harness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
        created_at: "2026-12-25T08:00:00.000Z",
        updated_at: "2026-12-25T08:00:00.000Z",
        backfilled: false,
        habits_done: ["read", "late-habit"],
        habits_mini: ["read"],
        habits_not_done: ["walk"],
        habit_labels: ["read:Read", "late-habit:Late Habit", "walk:Walk"],
      }, "Moved entry body"),
    );
    harness.addFile(
      "Journal/2026/2026-12-20.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-20",
        entry_type: "record-only",
        created_at: "2026-12-20T08:00:00.000Z",
        updated_at: "2026-12-20T08:00:00.000Z",
        backfilled: false,
        habits_done: ["read", "walk"],
        habits_mini: ["walk"],
        habits_not_done: ["journal"],
        habit_labels: ["read:Read", "walk:Walk", "journal:Journal"],
      }, "\n"),
    );

    // Add a separate not_done untrackable source habit to test keepNotDone pruning
    await harness.service.changeEntryDate(sourceFile, "2026-12-25", "2026-12-20", NOW).then(async (res) => {
      assert.equal(res.mergedRecordOnly, true);
      assert.deepEqual(harness.trashedPaths, ["Journal/2026/2026-12-20.md"]);
      assert.deepEqual(res.mergedHabitsDone, ["read", "walk", "late-habit"]);
      assert.deepEqual(res.mergedHabitsMini, ["walk"]);
      const updated = splitFrontmatter(harness.contents.get("Journal/2026/2026-12-20.md") ?? "").frontmatter;
      assert.deepEqual(updated.habits_done, ["read", "walk", "late-habit"]);
      assert.deepEqual(updated.habits_mini, ["walk"]);
      assert.deepEqual(updated.habits_not_done, ["journal"]);
      assert.deepEqual(updated.habit_labels, [
        "read:Read",
        "walk:Walk",
        "journal:Journal",
        "late-habit:Late Habit",
      ]);

      // Verify analyzeHealthSnapshot stays clean after aligning trackingOrigin (plugin-level step)
      const adjustedHabits = habits.map((habit) => (habit.habitId === "late-habit" ? { ...habit, trackingOrigin: "2026-12-20" } : habit));
      const adjustedSettings: EchoJournalSettings = { ...harness.settings, habits: adjustedHabits };
      const records = await harness.service.listRecords();
      const health = analyzeHealthSnapshot({
        settingsExists: true,
        settingsRecoverable: true,
        settings: adjustedSettings,
        rawHabitDefinitions: adjustedHabits,
        recoveryMain: { exists: true, valid: true, settings: adjustedSettings },
        recoveryBackup: { exists: true, valid: true, settings: adjustedSettings },
        files: records.map((record) => ({
          path: record.path,
          basename: record.basename,
          frontmatter: record.frontmatter as unknown as Record<string, unknown>,
          bodyHasContent: record.body.trim().length > 0,
          links: [],
        })),
      }, NOW.toISOString(), NOW.toISOString());
      assert.deepEqual(health.issues, []);
    });

    // Also verify untrackable source not_done is dropped and labels pruned
    const pruneHarness = createVaultHarness({ habits });
    const srcPrune = pruneHarness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
        created_at: "2026-12-25T08:00:00.000Z",
        updated_at: "2026-12-25T08:00:00.000Z",
        backfilled: false,
        habits_done: ["read"],
        habits_not_done: ["late-habit"],
        habit_labels: ["read:Read", "late-habit:Late Habit"],
      }, "Prune test"),
    );
    pruneHarness.addFile(
      "Journal/2026/2026-12-20.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-20",
        entry_type: "record-only",
        created_at: "2026-12-20T08:00:00.000Z",
        updated_at: "2026-12-20T08:00:00.000Z",
        backfilled: false,
        habits_done: ["walk"],
        habits_not_done: [],
        habit_labels: ["walk:Walk"],
      }, ""),
    );
    await pruneHarness.service.changeEntryDate(srcPrune, "2026-12-25", "2026-12-20", NOW);
    const prunedMeta = splitFrontmatter(pruneHarness.contents.get("Journal/2026/2026-12-20.md") ?? "").frontmatter;
    assert.deepEqual(prunedMeta.habits_done, ["walk", "read"]);
    assert.deepEqual(prunedMeta.habits_not_done, []);
    assert.deepEqual(prunedMeta.habit_labels, ["walk:Walk", "read:Read"]);
  });

  it("moves an unconfirmed draft onto a record-only date while keeping draft state and merged habits", async () => {
    const harness = createVaultHarness();
    const draft = harness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        journal_draft: true,
        journal_date: "2026-12-25",
        created_at: "2026-12-25T08:00:00.000Z",
        updated_at: "2026-12-25T08:00:00.000Z",
      }, "Draft content"),
    );
    harness.addFile(
      "Journal/2026/2026-12-21.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-21",
        entry_type: "record-only",
        created_at: "2026-12-21T08:00:00.000Z",
        updated_at: "2026-12-21T08:00:00.000Z",
        backfilled: false,
        habits_done: ["water"],
        habits_not_done: [],
        habit_labels: ["water:Water"],
      }, ""),
    );

    const inspection = await harness.service.inspectDateChange(draft, "2026-12-25", "2026-12-21", NOW);
    assert.equal(inspection.ok, true);
    if (inspection.ok) {
      assert.equal(inspection.mergesRecordOnly, true);
      assert.equal(inspection.targetRecordOnlyDoneCount, 1);
    }

    const result = await harness.service.changeEntryDate(draft, "2026-12-25", "2026-12-21", NOW);
    assert.equal(result.isDraft, true);
    assert.equal(result.mergedRecordOnly, true);
    assert.deepEqual(result.mergedHabitsDone, ["water"]);
    const updated = splitFrontmatter(harness.contents.get("Journal/2026/2026-12-21.md") ?? "").frontmatter;
    assert.equal(updated.journal_draft, true);
    assert.equal(updated.journal, undefined);
    assert.equal(updated.entry_type, undefined);
    assert.deepEqual(updated.habits_done, ["water"]);
    assert.deepEqual(updated.habit_labels, ["water:Water"]);
    assert.equal((await harness.service.listDrafts()).length, 1);
  });

  it("rejects future, same-date, occupied entry/draft/body-record-only, duplicate target, and external journal_date mismatches", async () => {
    const harness = createVaultHarness();
    const source = harness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
        created_at: "2026-12-25T08:00:00.000Z",
        updated_at: "2026-12-25T08:00:00.000Z",
        backfilled: false,
      }, "Source"),
    );

    await assert.rejects(() => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-26", NOW));
    await assert.rejects(() => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-25", NOW));

    // Source mismatch on disk
    await assert.rejects(
      () => harness.service.changeEntryDate(source, "2026-12-24", "2026-12-20", NOW),
      JournalConflictError,
    );

    // Target has finalized entry
    harness.addFile(
      "Journal/2026/2026-12-23.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-23",
        entry_type: "journal",
        mood_id: "happy",
        created_at: "2026-12-23T08:00:00.000Z",
        updated_at: "2026-12-23T08:00:00.000Z",
        backfilled: false,
      }, "Existing entry"),
    );
    await assert.rejects(
      () => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-23", NOW),
      JournalConflictError,
    );

    // Target has draft
    harness.addFile(
      "Journal/2026/2026-12-22.md",
      serializeMarkdown({
        journal_draft: true,
        journal_date: "2026-12-22",
      }, "Draft"),
    );
    const draftInspection = await harness.service.inspectDateChange(source, "2026-12-25", "2026-12-22", NOW);
    assert.equal(draftInspection.ok, false);
    if (!draftInspection.ok) assert.equal(draftInspection.reason, "target_has_draft");
    await assert.rejects(
      () => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-22", NOW),
      JournalConflictError,
    );

    // Target has record-only with non-empty body
    harness.addFile(
      "Journal/2026/2026-12-21.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-21",
        entry_type: "record-only",
        habits_done: ["water"],
        habits_not_done: [],
        habit_labels: ["water:Water"],
      }, "Some user notes"),
    );
    await assert.rejects(
      () => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-21", NOW),
      JournalConflictError,
    );

    // Duplicate target candidates
    harness.addFile(
      "Journal/2026/2026-12-19.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-19",
        entry_type: "journal",
      }, "Dup 1"),
    );
    harness.addFile(
      "Journal/2026/2026-12-19-copy.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-19",
        entry_type: "journal",
      }, "Dup 2"),
    );
    await assert.rejects(
      () => harness.service.changeEntryDate(source, "2026-12-25", "2026-12-19", NOW),
      DuplicateJournalDateError,
    );
  });

  it("rolls back trashed record-only file and source rename when renameFile or processFrontMatter fails", async () => {
    let shouldFailRename = true;
    const renameFailHarness = createVaultHarness({
      failRename: () => (shouldFailRename ? new Error("rename boom") : null),
    });
    const src1 = renameFailHarness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
      }, "Source 1"),
    );
    const recContent1 = serializeMarkdown({
      echo_schema_version: 1,
      journal: "echo-journal",
      journal_date: "2026-12-20",
      entry_type: "record-only",
      habits_done: ["water"],
      habits_not_done: [],
      habit_labels: ["water:Water"],
    }, "");
    renameFailHarness.addFile("Journal/2026/2026-12-20.md", recContent1);

    await assert.rejects(
      () => renameFailHarness.service.changeEntryDate(src1, "2026-12-25", "2026-12-20", NOW),
      /rename boom/,
    );
    assert.equal(src1.path, "Journal/2026/2026-12-25.md");
    assert.equal(renameFailHarness.contents.get("Journal/2026/2026-12-20.md"), recContent1);
    shouldFailRename = false;

    const fmFailHarness = createVaultHarness({
      failProcessFrontMatter: () => new Error("frontmatter boom"),
    });
    const src2 = fmFailHarness.addFile(
      "Journal/2026/2026-12-25.md",
      serializeMarkdown({
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-12-25",
        entry_type: "journal",
        mood_id: "calm",
      }, "Source 2"),
    );
    const recContent2 = serializeMarkdown({
      echo_schema_version: 1,
      journal: "echo-journal",
      journal_date: "2026-12-20",
      entry_type: "record-only",
      habits_done: ["walk"],
      habits_not_done: [],
      habit_labels: ["walk:Walk"],
    }, "");
    fmFailHarness.addFile("Journal/2026/2026-12-20.md", recContent2);

    await assert.rejects(
      () => fmFailHarness.service.changeEntryDate(src2, "2026-12-25", "2026-12-20", NOW),
      /frontmatter boom/,
    );
    assert.equal(src2.path, "Journal/2026/2026-12-25.md");
    assert.ok(fmFailHarness.contents.has("Journal/2026/2026-12-25.md"));
    assert.equal(fmFailHarness.contents.get("Journal/2026/2026-12-20.md"), recContent2);
  });
});
