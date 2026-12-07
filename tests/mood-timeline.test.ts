import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMoodTimeline, MOOD_TIMELINE_VALUES } from "../src/domain/mood-timeline";
import { defaultMoods } from "../src/domain/moods";
import type { MoodId } from "../src/domain/models";
import { entry } from "./fixtures";

const moods = defaultMoods();

describe("W1 mood timeline", () => {
  const september = { start: "2026-09-01", end: "2026-09-30" } as const;

  it("generates every selected-range day and uses stable ID levels", () => {
    const ids: MoodId[] = ["excited", "happy", "calm", "bored", "low", "tense", "irritated", "angry"];
    const entries = ids.map((id, index) => entry(`2026-09-${String(index + 1).padStart(2, "0")}`, id));
    const timeline = buildMoodTimeline(entries, september, { moodAppearance: moods });
    assert.equal(timeline.points.length, 30);
    assert.deepEqual(timeline.range, { start: "2026-09-01", end: "2026-09-30" });
    assert.deepEqual(timeline.points.slice(0, 8).map((item) => item.displayValue), ids.map((id) => MOOD_TIMELINE_VALUES[id]));
  });

  it("keeps a recorded bored day distinct from an unrecorded zero-axis day", () => {
    const timeline = buildMoodTimeline([entry("2026-09-18", "bored")], september, { moodAppearance: moods });
    const recorded = timeline.points.find((item) => item.date === "2026-09-18")!;
    const missing = timeline.points.find((item) => item.date === "2026-09-17")!;
    assert.deepEqual({ id: recorded.moodId, recorded: recorded.recorded, value: recorded.displayValue }, { id: "bored", recorded: true, value: 0 });
    assert.deepEqual({ id: missing.moodId, recorded: missing.recorded, value: missing.displayValue }, { id: null, recorded: false, value: 0 });
  });

  it("excludes record-only, missing, invalid and duplicate formal records", () => {
    const recordOnly = entry("2026-09-03", "happy"); recordOnly.frontmatter.entry_type = "record-only";
    const missingMood = entry("2026-09-04"); delete missingMood.frontmatter.mood_id;
    const invalid = entry("2026-09-05", "calm"); (invalid.frontmatter as { mood_id?: string }).mood_id = "unknown";
    const duplicates = [entry("2026-09-06", "happy"), entry("2026-09-06", "calm")];
    const timeline = buildMoodTimeline([recordOnly, missingMood, invalid, ...duplicates], september, { moodAppearance: moods });
    for (const date of ["2026-09-03", "2026-09-04", "2026-09-05", "2026-09-06"]) {
      assert.equal(timeline.points.find((item) => item.date === date)?.recorded, false);
    }
  });

  it("uses customized labels and colors without changing stable levels or input", () => {
    const custom = moods.map((mood) => mood.id === "calm" ? { ...mood, label: "长中文自定义平静名称", color: "#123456" } : mood);
    const source = [entry("2026-09-30", "calm")];
    const before = JSON.stringify(source);
    const timeline = buildMoodTimeline(source, september, { moodAppearance: custom });
    const current = timeline.points[29]!;
    assert.equal(current.displayValue, 1);
    assert.equal(current.label, "长中文自定义平静名称");
    assert.equal(current.color, "#123456");
    assert.equal(JSON.stringify(source), before);
  });

  it("keeps empty, sparse, alternating and all-bored fixtures semantically complete", () => {
    const empty = buildMoodTimeline([], september, { moodAppearance: moods });
    assert.equal(empty.points.every((item) => !item.recorded), true);
    const sparse = buildMoodTimeline([entry("2026-09-01", "excited"), entry("2026-09-15", "angry")], september, { moodAppearance: moods });
    assert.equal(sparse.points.filter((item) => item.recorded).length, 2);
    const bored = buildMoodTimeline(Array.from({ length: 30 }, (_, index) => entry(`2026-09-${String(index + 1).padStart(2, "0")}`, "bored")), september, { moodAppearance: moods });
    assert.equal(bored.points.every((item) => item.recorded && item.moodId === "bored" && item.displayValue === 0), true);
  });

  it("supports seven-day, month, year, custom, cross-year, leap-day and single-day ranges", () => {
    const ranges = [
      [{ start: "2026-09-18", end: "2026-09-24" }, 7],
      [{ start: "2026-09-01", end: "2026-09-24" }, 24],
      [{ start: "2026-01-01", end: "2026-09-24" }, 267],
      [{ start: "2024-01-01", end: "2024-09-24" }, 268],
      [{ start: "2025-12-20", end: "2026-01-08" }, 20],
      [{ start: "2024-02-27", end: "2024-03-01" }, 4],
      [{ start: "2026-09-24", end: "2026-09-24" }, 1],
    ] as const;
    for (const [range, count] of ranges) {
      const timeline = buildMoodTimeline([], range, { moodAppearance: moods });
      assert.equal(timeline.points.length, count);
      assert.equal(timeline.points[0]?.date, range.start);
      assert.equal(timeline.points.at(-1)?.date, range.end);
    }
    const leap = buildMoodTimeline([], { start: "2024-02-27", end: "2024-03-01" }, { moodAppearance: moods });
    assert.equal(leap.points.some((item) => item.date === "2024-02-29"), true);
  });
});
