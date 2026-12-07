import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractHistoricalDate, selectHistoricalDateWinners } from "../src/domain/historical-date";
import { buildHistoricalImportPlan, buildImportedMarkdownContent } from "../src/domain/journal-import";
import { analyzeHealthSnapshot } from "../src/domain/health";
import { loadSettings } from "../src/services/settings";

describe("multi-format historical date extraction", () => {
  it("recognizes rank-1 exact basename date formats", () => {
    assert.deepEqual(extractHistoricalDate("2026-03-05.md", "2026-03-05"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("2026.3.5.md", "2026.3.5"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("2026_03_05.md", "2026_03_05"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("20260305.md", "20260305"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("2026年3月5日.md", "2026年3月5日"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("2026年03月05号.md", "2026年03月05号"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("Mar 5, 2026.md", "Mar 5, 2026"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("5 March 2026.md", "5 March 2026"), { date: "2026-03-05", sourceRank: 1 });
    assert.deepEqual(extractHistoricalDate("2026-Mar-05.md", "2026-Mar-05"), { date: "2026-03-05", sourceRank: 1 });
  });

  it("recognizes rank-2 date+title basenames without misclassifying range notes or timestamps", () => {
    assert.deepEqual(extractHistoricalDate("2026-03-05 周四 雨.md", "2026-03-05 周四 雨"), { date: "2026-03-05", sourceRank: 2 });
    assert.deepEqual(extractHistoricalDate("20260305_出差总结.md", "20260305_出差总结"), { date: "2026-03-05", sourceRank: 2 });
    assert.deepEqual(extractHistoricalDate("日记 2026-03-05.md", "日记 2026-03-05"), { date: "2026-03-05", sourceRank: 2 });
    assert.deepEqual(extractHistoricalDate("Mar 5, 2026 Morning walk.md", "Mar 5, 2026 Morning walk"), { date: "2026-03-05", sourceRank: 2 });

    // Rejects invalid dates, unseparated timestamps, ambiguous numeric MDY/DMY, and dual-date ranges
    assert.equal(extractHistoricalDate("2026-02-30.md", "2026-02-30"), null);
    assert.equal(extractHistoricalDate("202603051430.md", "202603051430"), null);
    assert.equal(extractHistoricalDate("03-05-2026.md", "03-05-2026"), null);
    assert.equal(extractHistoricalDate("2026-01-01 to 2026-01-07 weekly review.md", "2026-01-01 to 2026-01-07 weekly review"), null);
  });

  it("recognizes rank-3 folder path dates and rank-4 frontmatter fallback", () => {
    assert.deepEqual(extractHistoricalDate("2026/03/05.md", "05"), { date: "2026-03-05", sourceRank: 3 });
    assert.deepEqual(extractHistoricalDate("2026/03/05 散步.md", "05 散步"), { date: "2026-03-05", sourceRank: 3 });
    assert.deepEqual(extractHistoricalDate("2026/03-05.md", "03-05"), { date: "2026-03-05", sourceRank: 3 });
    assert.deepEqual(extractHistoricalDate("2026年/3月/5日.md", "5日"), { date: "2026-03-05", sourceRank: 3 });

    assert.deepEqual(
      extractHistoricalDate("今天去海边.md", "今天去海边", { date: "2026-03-05" }),
      { date: "2026-03-05", sourceRank: 4 },
    );
    assert.deepEqual(
      extractHistoricalDate("随笔.md", "随笔", { created: "2026-03-05T21:15:00.000Z" }),
      { date: "2026-03-05", sourceRank: 4 },
    );
    assert.deepEqual(
      extractHistoricalDate("yaml-date.md", "yaml-date", { date: new Date("2026-03-05T00:00:00.000Z") }),
      { date: "2026-03-05", sourceRank: 4 },
    );
  });

  it("selects primary same-day winners by sourceRank, then larger size, then path order", () => {
    const { winners, duplicates } = selectHistoricalDateWinners([
      { path: "notes/buy-milk.md", basename: "buy-milk", date: "2026-03-05", sourceRank: 4, size: 9999 },
      { path: "notes/2026-03-05 散步.md", basename: "2026-03-05 散步", date: "2026-03-05", sourceRank: 2, size: 500 },
      { path: "notes/2026-03-05.md", basename: "2026-03-05", date: "2026-03-05", sourceRank: 1, size: 250 },
      { path: "notes/2026-03-06 早晨.md", basename: "2026-03-06 早晨", date: "2026-03-06", sourceRank: 2, size: 120 },
      { path: "notes/2026-03-06 晚间复盘.md", basename: "2026-03-06 晚间复盘", date: "2026-03-06", sourceRank: 2, size: 840 },
    ]);

    assert.deepEqual(winners.map((w) => [w.date, w.path]), [
      ["2026-03-06", "notes/2026-03-06 晚间复盘.md"],
      ["2026-03-05", "notes/2026-03-05.md"],
    ]);
    assert.equal(duplicates.length, 3);

    const rank1Tie = selectHistoricalDateWinners([
      { path: "20250320.md", basename: "20250320", date: "2025-03-20", sourceRank: 1, size: 47 },
      { path: "2025-03-20.md", basename: "2025-03-20", date: "2025-03-20", sourceRank: 1, size: 49 },
    ]);
    assert.equal(rank1Tie.winners[0]?.path, "2025-03-20.md");
    assert.equal(rank1Tie.duplicates[0]?.skippedPath, "20250320.md");
  });
});

describe("historical journal copy-import planner and sanitizer", () => {
  it("skips existing managed dates and future dates while planning chronological import paths", () => {
    const plan = buildHistoricalImportPlan({
      sourceFolder: "Old Diaries",
      journalFolder: "Echo-Journal",
      useYearFolders: true,
      today: "2026-12-06",
      existingDates: new Set(["2026-03-04"]),
      existingPaths: new Set(["Echo-Journal/2026/2026-03-04.md"]),
      files: [
        { path: "Old Diaries/2026-03-04.md", basename: "2026-03-04", size: 200, ctime: 1000, mtime: 2000 },
        { path: "Old Diaries/2026年3月5日.md", basename: "2026年3月5日", size: 300, ctime: 1000, mtime: 2000 },
        { path: "Old Diaries/2026-03-05 散步.md", basename: "2026-03-05 散步", size: 600, ctime: 1000, mtime: 2000 },
        { path: "Old Diaries/2026-12-31.md", basename: "2026-12-31", size: 100, ctime: 1000, mtime: 2000 },
        { path: "Old Diaries/README.md", basename: "README", size: 50, ctime: 1000, mtime: 2000 },
      ],
    });

    assert.equal(plan.totalScanned, 5);
    assert.deepEqual(plan.importable.map((item) => [item.date, item.sourcePath, item.targetPath]), [
      ["2026-03-05", "Old Diaries/2026年3月5日.md", "Echo-Journal/2026/2026-03-05.md"],
    ]);
    assert.equal(plan.existingSkipped.length, 1);
    assert.equal(plan.duplicateSkipped.length, 1);
    assert.equal(plan.unrecognized.length, 2);
  });

  it("sanitizes imported frontmatter so imported notes pass Data Health with 0 issues", () => {
    const capturedFrontmatter: Record<string, unknown>[] = [];
    const output = buildImportedMarkdownContent({
      rawContent: "---\ntags: \"#coffee, travel\"\nmood_id: not-a-mood\nhabits_done: legacy\ncustom_rating: 5\n---\n\nWalked by the harbor.",
      date: "2025-09-12",
      ctime: Date.parse("2025-09-12T08:00:00.000Z"),
      mtime: Date.parse("2025-09-12T20:00:00.000Z"),
      now: new Date("2026-12-06T10:00:00.000Z"),
      parsedFrontmatter: {
        tags: "#coffee, travel",
        mood_id: "not-a-mood",
        habits_done: "legacy",
        custom_rating: 5,
      },
      serializeYaml: (data) => {
        capturedFrontmatter.push({ ...data });
        return "serialized: true\n";
      },
    });

    assert.match(output, /Walked by the harbor\./);
    const fm = capturedFrontmatter[0]!;
    assert.equal(fm.journal, "echo-journal");
    assert.equal(fm.journal_date, "2025-09-12");
    assert.equal(fm.entry_type, "journal");
    assert.equal(fm.custom_rating, 5);
    assert.deepEqual(fm.tags, ["coffee", "travel"]);
    assert.equal("mood_id" in fm, false);
    assert.equal("habits_done" in fm, false);

    const health = analyzeHealthSnapshot({
      settingsExists: true,
      settingsRecoverable: true,
      settings: {
        ...loadSettings({ onboardingComplete: true, journalFolder: "Echo-Journal" }),
      },
      rawHabitDefinitions: [],
      recoveryMain: { exists: false, valid: false, settings: null },
      recoveryBackup: { exists: false, valid: false, settings: null },
      files: [{
        path: "Echo-Journal/2025/2025-09-12.md",
        basename: "2025-09-12",
        frontmatter: fm,
        bodyHasContent: true,
        links: [],
      }],
    }, "2026-12-06T10:00:00.000Z", "2026-12-06T10:00:01.000Z");

    assert.deepEqual(health.issues, []);
  });
});
