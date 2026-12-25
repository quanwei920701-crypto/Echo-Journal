import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { homePrimaryAction } from "../src/domain/flow";
import { JournalIndex, type CachedFileMetadata, type JournalFileLike } from "../src/domain/journal-index";
import { dailyPromptCount, dailyPromptForDate } from "../src/domain/prompts";
import { setLocale, t } from "../src/i18n";
import { EN_DAILY_PROMPTS, ZH_CN_DAILY_PROMPTS } from "../src/i18n/prompts";
import { migrateSettings } from "../src/services/settings";

interface MockFile extends JournalFileLike {
  path: string;
  basename: string;
  stat: { mtime: number };
}

function makeFile(path: string, mtime = 100): MockFile {
  const basename = path.split("/").pop()!.replace(/\.md$/, "");
  return { path, basename, stat: { mtime } };
}

function createDraftHarness(folder = "Journal") {
  const files = new Map<string, MockFile>();
  const caches = new Map<string, CachedFileMetadata>();
  const readCalls: string[] = [];

  const isJournalPath = (path: string) => path === folder || path.startsWith(`${folder}/`);
  const index = new JournalIndex<MockFile>({
    getFolder: () => folder,
    isJournalPath,
    getMarkdownFiles: () => [...files.values()],
    getFileByPath: (path) => files.get(path) ?? null,
    getCachedMetadata: (file) => caches.get(file.path) ?? { cached: false },
    getResolvedLinks: () => [],
    readContent: async (file) => {
      readCalls.push(file.path);
      return "";
    },
    parseFrontmatter: () => ({}),
  });

  return {
    index,
    files,
    caches,
    readCalls,
    addFile: (path: string, cache: CachedFileMetadata, mtime = 100) => {
      const file = makeFile(path, mtime);
      files.set(path, file);
      caches.set(path, cache);
      return file;
    },
  };
}

describe("JournalIndex draft tracking (v0.8.0)", () => {
  it("lists unconfirmed drafts from metadataCache with zero disk reads and keeps them separate from finalized records", async () => {
    const harness = createDraftHarness();
    harness.index.markEventDriven();
    harness.addFile("Journal/2026/2026-09-18.md", {
      cached: true,
      frontmatter: {
        echo_schema_version: 1,
        journal: "echo-journal",
        journal_date: "2026-09-18",
        entry_type: "journal",
        mood_id: "calm",
        created_at: "2026-09-18T08:00:00.000Z",
        updated_at: "2026-09-18T08:00:00.000Z",
        backfilled: false,
      },
      tags: [],
    }, 100);
    harness.addFile("Journal/2026/2026-09-19.md", {
      cached: true,
      frontmatter: {
        journal_date: "2026-09-19",
        journal_draft: true,
      },
      tags: [],
    }, 200);

    const [records, drafts, candidates] = await Promise.all([
      harness.index.listRecords(),
      harness.index.listDrafts(),
      harness.index.candidatesByDate("2026-09-19"),
    ]);

    assert.equal(harness.readCalls.length, 0);
    assert.deepEqual(records.map((entry) => entry.date), ["2026-09-18"]);
    assert.deepEqual(drafts.map((draft) => draft.date), ["2026-09-19"]);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.path, "Journal/2026/2026-09-19.md");
  });

  it("moves a draft into finalized records on write-through upsertFromFrontmatter and removes deleted drafts", async () => {
    const harness = createDraftHarness();
    harness.index.markEventDriven();
    await harness.index.ensureIndex();

    const draft1 = makeFile("Journal/2026/2026-09-19.md", 200);
    const draft2 = makeFile("Journal/2026/2026-09-20.md", 300);
    harness.files.set(draft1.path, draft1);
    harness.files.set(draft2.path, draft2);
    harness.index.upsertDraft(draft1, "2026-09-19");
    harness.index.upsertDraft(draft2, "2026-09-20");

    assert.deepEqual((await harness.index.listDrafts()).map((d) => d.date), ["2026-09-20", "2026-09-19"]);

    // Finalize draft1 without mood (supported when allowSaveWithoutMood is enabled)
    harness.index.upsertFromFrontmatter(draft1, {
      echo_schema_version: 1,
      journal: "echo-journal",
      journal_date: "2026-09-19",
      entry_type: "journal",
      created_at: "2026-09-19T12:00:00.000Z",
      updated_at: "2026-09-19T12:00:00.000Z",
      backfilled: false,
    });

    assert.deepEqual((await harness.index.listDrafts()).map((d) => d.date), ["2026-09-20"]);
    const records = await harness.index.listRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.date, "2026-09-19");
    assert.equal(records[0]?.frontmatter.mood_id, undefined);

    // Delete draft2
    harness.files.delete(draft2.path);
    harness.index.onFileDeleted(draft2.path);
    assert.deepEqual(await harness.index.listDrafts(), []);
  });
});

describe("homePrimaryAction with draft awareness", () => {
  it("switches to continue-draft label when today has a draft and no finalized entry", () => {
    setLocale("en");
    assert.equal(homePrimaryAction(false), t("home.write"));
    assert.equal(homePrimaryAction(false, false), t("home.write"));
    assert.equal(homePrimaryAction(false, true), t("home.continueTodayDraft"));
    assert.equal(homePrimaryAction(true), null);
    assert.equal(homePrimaryAction(true, true), null);
  });
});

describe("daily reflection prompts", () => {
  it("keeps EN and ZH-CN prompt catalogs aligned and non-empty", () => {
    assert.ok(EN_DAILY_PROMPTS.length >= 12);
    assert.equal(EN_DAILY_PROMPTS.length, ZH_CN_DAILY_PROMPTS.length);
    assert.equal(dailyPromptCount("en"), EN_DAILY_PROMPTS.length);
    assert.equal(dailyPromptCount("zh-CN"), ZH_CN_DAILY_PROMPTS.length);
    for (const prompt of [...EN_DAILY_PROMPTS, ...ZH_CN_DAILY_PROMPTS]) {
      assert.ok(prompt.trim().length > 0);
    }
  });

  it("selects deterministic prompts per date and cycles cleanly across offsets", () => {
    const first = dailyPromptForDate("2026-09-18", 0, "en");
    assert.equal(first, dailyPromptForDate("2026-09-18", 0, "en"));
    const next = dailyPromptForDate("2026-09-18", 1, "en");
    assert.notEqual(next, first);
    const wrapped = dailyPromptForDate("2026-09-18", EN_DAILY_PROMPTS.length, "en");
    assert.equal(wrapped, first);
    const negative = dailyPromptForDate("2026-09-18", -1, "en");
    assert.equal(negative, dailyPromptForDate("2026-09-18", EN_DAILY_PROMPTS.length - 1, "en"));
    assert.ok(ZH_CN_DAILY_PROMPTS.includes(dailyPromptForDate("2026-09-18", 0, "zh-CN")));
  });
});

describe("writing experience settings defaults", () => {
  it("defaults allowSaveWithoutMood to false and dailyPromptEnabled to true while preserving explicit overrides", () => {
    const defaults = migrateSettings({}).settings;
    assert.equal(defaults.allowSaveWithoutMood, false);
    assert.equal(defaults.dailyPromptEnabled, true);

    const custom = migrateSettings({
      allowSaveWithoutMood: true,
      dailyPromptEnabled: false,
    }).settings;
    assert.equal(custom.allowSaveWithoutMood, true);
    assert.equal(custom.dailyPromptEnabled, false);
  });
});
