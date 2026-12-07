import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { datesBetween } from "../src/domain/date";
import { buildContributionMatrix } from "../src/domain/habit-matrix";
import { buildContinuousSpectrum, MAX_SPECTRUM_STOPS, type SpectrumDayPoint } from "../src/domain/spectrum";

const reportView = readFileSync("src/views/report-view.ts", "utf8");
const habitView = readFileSync("src/views/habit-view.ts", "utf8");
const uiSource = readFileSync("src/views/ui.ts", "utf8");
const editorControls = readFileSync("src/services/editor-controls.ts", "utf8");
const mainSource = readFileSync("src/main.ts", "utf8");
const styles = readFileSync("styles.css", "utf8");
const zhMessages = readFileSync("src/i18n/zh-cn.ts", "utf8");

describe("Mood & Micro-Habit UI contract", () => {
  it("renders four equal top-level navigation tabs (Home, Echo, Mood, Habits)", () => {
    assert.match(uiSource, /\[HOME_VIEW,\s*t\("nav\.home"\)/);
    assert.match(uiSource, /\[ECHO_VIEW,\s*t\("nav\.echo"\)/);
    assert.match(uiSource, /\[REPORT_VIEW,\s*t\("nav\.report"\)/);
    assert.match(uiSource, /\[HABIT_VIEW,\s*t\("nav\.habits"\)/);
    assert.doesNotMatch(uiSource, /effectiveActive\s*=\s*active === HABIT_VIEW/);
  });

  it("renders a continuous CSS gradient Mood Spectrum with desktop hover cursor, mobile static display, and Mood Breakdown filter", () => {
    assert.match(reportView, /renderSpectrumCard\(section, range, entries\)/);
    assert.match(reportView, /buildContinuousSpectrum\(/);
    assert.match(reportView, /echo-journal__spectrum-ribbon/);
    assert.match(reportView, /echo-journal__spectrum-gradient/);
    assert.match(reportView, /echo-journal__spectrum-mask/);
    assert.match(reportView, /echo-journal__spectrum-cursor/);
    assert.match(reportView, /Platform\.isMobile/);
    assert.match(reportView, /is-static/);
    assert.doesNotMatch(reportView, /echo-journal__spectrum-slice/);
    assert.match(reportView, /renderBreakdownCard\(grid, report\)/);
    assert.match(reportView, /echo-journal__breakdown-row/);
    assert.match(reportView, /highlightMoodId/);
    assert.match(styles, /\.echo-journal__spectrum-ribbon\s*\{[^}]*overflow:\s*hidden/s);
    assert.doesNotMatch(reportView, /renderRadar|renderMoodTimeline|chart\.js|d3|echarts/);
  });

  it("builds continuous CSS gradient spectrums with capped stops, mist gaps, and highlight masks", () => {
    const empty = buildContinuousSpectrum([
      { date: "2026-12-01", hasEntry: false },
      { date: "2026-12-02", hasEntry: true },
    ]);
    assert.equal(empty.hasAnyMood, false);
    assert.equal(empty.stopCount, 0);
    assert.equal(empty.highlightMaskCss, null);

    // 7-day range produces seamless gradient stops
    const sevenDays: SpectrumDayPoint[] = [
      { date: "2026-11-28", moodId: "tense", moodColor: "#a855f7", hasEntry: true },
      { date: "2026-11-29", moodId: "calm", moodColor: "#3b82f6", hasEntry: true },
      { date: "2026-11-30", hasEntry: false }, // 1-day gap smoothly bridges
      { date: "2026-12-01", moodId: "happy", moodColor: "#10b981", hasEntry: true },
      { date: "2026-12-02", hasEntry: false },
      { date: "2026-12-03", hasEntry: false }, // 2-day gap stays neutral mist
      { date: "2026-12-04", moodId: "excited", moodColor: "#f59e0b", hasEntry: true },
    ];
    const spec7 = buildContinuousSpectrum(sevenDays, "happy");
    assert.equal(spec7.hasAnyMood, true);
    assert.equal(spec7.stopCount, 7);
    assert.match(spec7.gradientCss, /^linear-gradient\(90deg,/);
    assert.match(spec7.gradientCss, /color-mix\(in srgb, #3b82f6 50%, #10b981\)/);
    assert.match(spec7.gradientCss, /--text-faint/);
    assert.ok(spec7.highlightMaskCss);
    assert.match(spec7.highlightMaskCss, /^linear-gradient\(90deg,/);
    assert.match(spec7.highlightMaskCss, /transparent 50\.0%/);

    // 365-day range downsamples smoothly to <= MAX_SPECTRUM_STOPS
    const yearDays: SpectrumDayPoint[] = Array.from({ length: 365 }, (_, i) => ({
      date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      moodId: i % 2 === 0 ? "calm" : "happy",
      moodColor: i % 2 === 0 ? "#3b82f6" : "#10b981",
      hasEntry: true,
    }));
    const specYear = buildContinuousSpectrum(yearDays);
    assert.equal(specYear.hasAnyMood, true);
    assert.equal(specYear.stopCount, MAX_SPECTRUM_STOPS);
    assert.equal(specYear.highlightMaskCss, null);
  });

  it("surfaces local Mood Patterns and cached on-demand AI Mood Reflection with Save Review Note", () => {
    assert.match(reportView, /buildMoodHabitCorrelations/);
    assert.match(reportView, /buildMoodTurningPoints/);
    assert.match(reportView, /getCachedMoodReflection/);
    assert.match(reportView, /generateMoodReflection/);
    assert.match(reportView, /SaveReviewNoteModal/);
    assert.match(reportView, /renderMoodReflectionMarkdown/);
    assert.match(reportView, /\["custom",\s*t\("common\.custom"\)\]/);
  });

  it("renders Micro-Habit view with New Habit modal, Never-Miss-Twice nudge, 3-state heatmap, and inline day preview", () => {
    assert.match(habitView, /CreateHabitModal/);
    assert.match(habitView, /renderNudgeBanner/);
    assert.match(habitView, /new Map\(\[\[today,\s*"mini"\]\]\)/);
    assert.match(habitView, /buildMicroHabitInsights/);
    assert.match(habitView, /renderDayPreview/);
    assert.match(habitView, /getCachedHabitReflection/);
    assert.match(habitView, /generateHabitReflection/);
    assert.match(habitView, /\["last30",\s*t\("common\.last30"\)\]/);
    assert.match(habitView, /\["custom",\s*t\("common\.custom"\)\]/);
  });

  it("omits the weekday distribution UI from HabitView", () => {
    assert.doesNotMatch(habitView, /renderWeekdays|weekdayDistribution|weekdayRow|echo-journal__weekday-details/);
  });

  it("renders continuous GitHub-style contribution matrix without date numbers, with 3-state styling and week-column keyboard nav", () => {
    assert.doesNotMatch(habitView, /STATE_SYMBOL|heatmap-symbol|echo-journal__heatmap-date|[✓○×]/);
    assert.match(habitView, /buildContributionMatrix/);
    assert.match(habitView, /echo-journal__contrib-wrap/);
    assert.match(habitView, /echo-journal__contrib-matrix/);
    assert.match(habitView, /echo-journal__contrib-grid/);
    assert.match(habitView, /is-no-cell/);
    assert.match(habitView, /ArrowUp:\s*-1,\s*ArrowDown:\s*1,\s*ArrowLeft:\s*-7,\s*ArrowRight:\s*7/);
    assert.match(styles, /\.echo-journal__contrib-matrix\s*\{[^}]*--echo-contrib-size:\s*20px/s);
    assert.match(styles, /\.echo-journal__contrib-matrix\.is-dense\s*\{[^}]*--echo-contrib-size:\s*14px/s);
    assert.match(styles, /\.echo-journal \.echo-journal__heatmap-day\.is-mini/);
    assert.match(styles, /body\.is-mobile \.echo-journal__contrib-matrix\s*\{[^}]*--echo-contrib-size:\s*24px/s);
  });

  it("builds continuous contribution matrices across cross-month, cross-year, and full-year ranges", () => {
    const empty = buildContributionMatrix([]);
    assert.equal(empty.weeks.length, 0);
    assert.equal(empty.monthLabels.length, 0);
    assert.equal(empty.isDense, false);

    // 30-day rolling cross-month range: 2026-11-07 (Sat) .. 2026-12-06 (Sun)
    const rolling30 = buildContributionMatrix(datesBetween({ start: "2026-11-07", end: "2026-12-06" }));
    assert.equal(rolling30.weeks.length, 6);
    assert.equal(rolling30.isDense, false);
    assert.equal(rolling30.weeks[0]![6], "2026-11-07");
    assert.equal(rolling30.weeks[0]![0], null);
    assert.equal(rolling30.weeks[5]![0], "2026-12-06");
    assert.deepEqual(rolling30.monthLabels, [
      { weekIndex: 0, monthKey: "2026-11", includeYear: false },
      { weekIndex: 4, monthKey: "2026-12", includeYear: false },
    ]);

    // Anti-collision: col 0 has only 1 trailing day (2026-11-28 Sat), col 1 starts 2026-12-01
    const antiCollide = buildContributionMatrix(datesBetween({ start: "2026-11-28", end: "2026-12-27" }));
    assert.deepEqual(antiCollide.monthLabels, [
      { weekIndex: 1, monthKey: "2026-12", includeYear: false },
    ]);

    // Cross-year range flags January with includeYear=true
    const crossYear = buildContributionMatrix(datesBetween({ start: "2025-12-15", end: "2026-01-15" }));
    assert.deepEqual(crossYear.monthLabels, [
      { weekIndex: 0, monthKey: "2025-12", includeYear: false },
      { weekIndex: 2, monthKey: "2026-01", includeYear: true },
    ]);

    // Full year enters dense mode with 12 month labels
    const fullYear = buildContributionMatrix(datesBetween({ start: "2026-01-01", end: "2026-12-31" }));
    assert.equal(fullYear.isDense, true);
    assert.equal(fullYear.weeks.length, 53);
    assert.equal(fullYear.monthLabels.length, 12);
  });

  it("supports 3-state micro-habit check-ins in the journal editor and preserves desktop scroll lock", () => {
    assert.match(editorControls, /echo-journal__editor-habit-chip/);
    assert.match(editorControls, /state\.mini/);
    assert.match(editorControls, /finalize\(file, date, state\.mood, state\.checked, new Date\(\), state\.mini\)/);
    assert.match(editorControls, /echo-journal-editor-view/);
  });

  it("does not rewrite valid current settings merely because the plugin or report loads", () => {
    assert.match(mainSource, /if \(migration\.migrated \|\| restoredFromRecovery\) await this\.saveSettings\(\)/);
    assert.doesNotMatch(mainSource, /recovery\.save/);
  });

  it("keeps user-facing Chinese copy free of developer or theory meta-jargon", () => {
    assert.doesNotMatch(zhMessages, /0\s*Token|离线计算|本地自动观察|微习惯理论|精简视图|永不折行/);
  });
});
