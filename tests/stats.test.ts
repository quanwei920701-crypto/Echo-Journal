import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHabitReport, buildHabitSummary, buildMoodReport } from "../src/domain/stats";
import { defaultMoods } from "../src/domain/moods";
import type { HabitDefinition, MoodId } from "../src/domain/models";
import { entry } from "./fixtures";
import { setLocale } from "../src/i18n";

setLocale("zh-CN");
const DEFAULT_MOODS = defaultMoods();
const habit: HabitDefinition = { habitId: "reading", label: "阅读", createdAt: "2026-09-01T00:00:00Z", trackingOrigin: "2026-09-01", status: "active", archivedAt: null, order: 0 };

function moodEntries(start: number, ids: MoodId[], month = "09"): ReturnType<typeof entry>[] {
  return ids.map((id, index) => entry(`2026-${month}-${String(start + index).padStart(2, "0")}`, id));
}

describe("mood report 0.5", () => {
  it("compares the immediately preceding equal-length range and computes coverage", () => {
    const entries = [
      ...moodEntries(1, ["calm", "calm", "happy", "happy", "excited"]),
      ...moodEntries(27, ["calm", "happy", "low", "tense", "angry"], "08"),
    ];
    const report = buildMoodReport(entries, { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: DEFAULT_MOODS }, { includeComparison: true });
    assert.deepEqual(report.previousRange, { start: "2026-08-27", end: "2026-08-31" });
    assert.equal(report.current.coverageRate, 100);
    assert.equal(report.current.completenessRate, 100);
    assert.equal(report.canCompare, true);
    assert.equal(report.comparison.find((item) => item.id === "calm")?.deltaPp, 20);
  });

  it("excludes record-only records from every mood denominator", () => {
    const record = entry("2026-09-02", "happy");
    record.frontmatter.entry_type = "record-only";
    const report = buildMoodReport([entry("2026-09-01", "calm"), record], { start: "2026-09-01", end: "2026-09-02" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.journalCount, 1);
    assert.equal(report.current.moodCount, 1);
    assert.equal(report.current.coverageRate, 50);
  });

  it("defaults to current-only data without computing or describing the previous period", () => {
    const report = buildMoodReport(moodEntries(1, ["calm", "happy", "low", "angry"]), { start: "2026-09-01", end: "2026-09-04" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.canCompare, false);
    assert.equal(report.comparisonEnabled, false);
    assert.equal(report.previous, undefined);
    assert.equal(report.previousRange, undefined);
    assert.deepEqual(report.comparison, []);
    assert.doesNotMatch(report.text, /上期|上一期|趋势/);
  });

  it("keeps all eight axes in stable ID order, including zero-count moods", () => {
    const report = buildMoodReport([entry("2026-09-01", "calm")], { start: "2026-09-01", end: "2026-09-01" }, { moodAppearance: DEFAULT_MOODS });
    assert.deepEqual(report.current.distribution.map((item) => item.id), DEFAULT_MOODS.map((item) => item.id));
    assert.equal(report.current.distribution.length, 8);
  });

  it("classifies zero, one, four and two-category five-record periods as sparse", () => {
    const cases: MoodId[][] = [
      [], ["calm"], ["calm", "calm", "calm", "calm"], ["calm", "calm", "calm", "happy", "happy"],
    ];
    for (const ids of cases) {
      const report = buildMoodReport(moodEntries(1, ids), { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: DEFAULT_MOODS });
      assert.equal(report.current.sparse, true);
    }
  });

  it("requires at least five records and three non-zero categories for a complete radar", () => {
    const report = buildMoodReport(moodEntries(1, ["calm", "calm", "happy", "happy", "tense"]), { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.moodCount, 5);
    assert.equal(report.current.nonZeroMoodCount, 3);
    assert.equal(report.current.sparse, false);
  });

  it("keeps the user device fixture at true 33.3 and 50 percent shares", () => {
    const report = buildMoodReport(moodEntries(1, ["happy", "calm", "calm", "tense", "tense", "tense"]), { start: "2026-09-01", end: "2026-09-06" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.distribution.find((item) => item.id === "calm")?.percent, 33.3);
    assert.equal(report.current.distribution.find((item) => item.id === "tense")?.percent, 50);
    assert.equal(report.current.sparse, false);
  });

  it("keeps a single category sparse even after many records", () => {
    const report = buildMoodReport(moodEntries(1, new Array<MoodId>(8).fill("calm")), { start: "2026-09-01", end: "2026-09-08" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.moodCount, 8);
    assert.equal(report.current.nonZeroMoodCount, 1);
    assert.equal(report.current.sparse, true);
    assert.match(report.currentSummary, /集中在平静/);
  });

  it("renders all eight categories as a normal period", () => {
    const report = buildMoodReport(moodEntries(1, [...DEFAULT_MOODS.map((item) => item.id)]), { start: "2026-09-01", end: "2026-09-08" }, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.nonZeroMoodCount, 8);
    assert.equal(report.current.sparse, false);
  });

  it("enables comparison only on request and keeps insufficient raw data", () => {
    const entries = [
      ...moodEntries(1, ["calm", "happy", "tense", "calm", "happy"]),
      ...moodEntries(27, ["calm", "happy"], "08"),
    ];
    const report = buildMoodReport(entries, { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: DEFAULT_MOODS }, { includeComparison: true });
    assert.equal(report.comparisonEnabled, true);
    assert.equal(report.previous?.moodCount, 2);
    assert.equal(report.canCompare, false);
    assert.equal(report.comparison.length, 8);
    assert.match(report.comparisonSummary ?? "", /不形成趋势判断/);
  });

  it("evaluates sparse geometry independently for current and previous periods", () => {
    const entries = [
      ...moodEntries(1, ["calm", "happy", "tense", "calm", "happy"]),
      ...moodEntries(27, ["calm", "calm", "calm", "calm", "calm"], "08"),
    ];
    const report = buildMoodReport(entries, { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: DEFAULT_MOODS }, { includeComparison: true });
    assert.equal(report.current.sparse, false);
    assert.equal(report.previous?.sparse, true);
    assert.equal(report.canCompare, true);
  });

  it("preserves long localized mood labels in the fixed axis order", () => {
    const appearances = DEFAULT_MOODS.map((item, index) => ({ ...item, label: index === 0 ? "这是一个很长的中文心情名称" : `Long localized mood label ${index}` }));
    const report = buildMoodReport(moodEntries(1, ["excited", "happy", "calm", "bored", "low"]), { start: "2026-09-01", end: "2026-09-05" }, { moodAppearance: appearances });
    assert.equal(report.current.distribution[0]?.label, "这是一个很长的中文心情名称");
    assert.equal(report.current.distribution[1]?.label, "Long localized mood label 1");
  });

  it("excludes ambiguous duplicate same-date formal journals consistently with mood timeline without inflating coverage", () => {
    const moodless = entry("2026-12-01");
    delete moodless.frontmatter.mood_id;
    const happy = entry("2026-12-02", "happy");
    const dupA = entry("2026-12-03", "calm", { path: "Echoed Days/2026/2026-12-03.md" });
    const dupB = entry("2026-12-03", "calm", { path: "Echoed Days/2026-12-03.md" });
    const range = { start: "2026-12-01", end: "2026-12-30" };
    const report = buildMoodReport([moodless, happy, dupA, dupB], range, { moodAppearance: DEFAULT_MOODS });
    assert.equal(report.current.journalCount, 2);
    assert.equal(report.current.moodCount, 1);
    assert.equal(report.current.coverageRate, 6.7);
    assert.equal(report.current.completenessRate, 50);
    assert.equal(report.current.distribution.find((item) => item.id === "calm")?.count, 0);
    assert.equal(report.current.distribution.find((item) => item.id === "happy")?.count, 1);
    assert.ok(report.current.coverageRate <= 100);
  });
});

describe("habit report 0.5", () => {
  it("counts absent journals as not done and compares only with seven valid days in both periods", () => {
    const done = entry("2026-09-08"); done.frontmatter.habits_done = ["reading"];
    const previousDone = entry("2026-09-01"); previousDone.frontmatter.habits_done = ["reading"];
    const report = buildHabitReport([done, previousDone], { start: "2026-09-08", end: "2026-09-14" }, habit);
    assert.equal(report.current.done, 1);
    assert.equal(report.current.notDone, 6);
    assert.equal(report.previous.done, 1);
    assert.equal(report.canCompare, true);
  });

  it("requires seven effective days for comparison and three samples for weekday conclusions", () => {
    const short = buildHabitReport([], { start: "2026-09-01", end: "2026-09-06" }, habit);
    assert.equal(short.canCompare, false);
    assert.equal(short.canDescribeWeekdays, false);
    const long = buildHabitReport([], { start: "2026-09-01", end: "2026-09-21" }, habit);
    assert.equal(long.canDescribeWeekdays, true);
  });

  it("uses record-only results without treating them as a journal", () => {
    const record = entry("2026-09-02"); record.frontmatter.entry_type = "record-only"; record.frontmatter.habits_done = ["reading"];
    const stats = buildHabitSummary([record], { start: "2026-09-01", end: "2026-09-02" }, habit);
    assert.equal(stats.done, 1); assert.equal(stats.days[1]?.hasJournal, false);
  });

  it("clips before tracking origin and includes archive day across leap day", () => {
    const archived = { ...habit, trackingOrigin: "2024-02-28", status: "archived" as const, archivedAt: new Date(2024, 2, 1, 12).toISOString() };
    const stats = buildHabitSummary([], { start: "2024-02-26", end: "2024-03-03" }, archived);
    assert.deepEqual(stats.days.map((day) => day.date), ["2024-02-28", "2024-02-29", "2024-03-01"]);
    assert.equal(stats.notDone, 3);
  });

  it("refuses an archived habit without a reliable archive date", () => {
    assert.throws(() => buildHabitSummary([], { start: "2026-09-01", end: "2026-09-03" }, { ...habit, status: "archived", archivedAt: null }), /缺少可靠的归档日期/);
  });
});
