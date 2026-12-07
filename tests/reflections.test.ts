import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeHabitRecord, normalizeHabitCheckState } from "../src/domain/habit-records";
import { createHabit } from "../src/domain/habits";
import { normalizeAiMemoryCache } from "../src/domain/ai-memory";
import { defaultMoods } from "../src/domain/moods";
import {
  buildMicroHabitInsights,
  buildMoodHabitCorrelations,
  buildMoodTurningPoints,
  habitDayState,
  parseAiHabitReflectionResponse,
  parseAiMoodReflectionResponse,
  renderMoodReflectionMarkdown,
} from "../src/domain/reflections";
import type { HabitDefinition, JournalEntry, LocalDate, MoodId } from "../src/domain/models";

function makeEntry(
  date: LocalDate,
  options: {
    mood?: MoodId;
    done?: string[];
    mini?: string[];
    notDone?: string[];
    body?: string;
    entryType?: "journal" | "record-only";
  } = {},
): JournalEntry {
  return {
    path: `Echoed Days/${date}.md`,
    basename: date,
    date,
    body: options.body ?? `Notes for ${date}`,
    tags: [],
    links: [],
    mtime: 1000,
    frontmatter: {
      echo_schema_version: 1,
      journal: "echo-journal",
      journal_date: date,
      entry_type: options.entryType ?? "journal",
      mood_id: options.mood,
      habits_done: options.done ?? [],
      habits_mini: options.mini,
      habits_not_done: options.notDone ?? [],
      habit_labels: [],
      created_at: `${date}T12:00:00.000Z`,
      updated_at: `${date}T12:00:00.000Z`,
      backfilled: false,
    },
  };
}

function makeHabit(id: string, label: string, origin: LocalDate, extra: { miniGoal?: string; anchor?: string } = {}): HabitDefinition {
  return {
    habitId: id,
    label,
    status: "active",
    order: 0,
    createdAt: `${origin}T08:00:00.000Z`,
    archivedAt: null,
    trackingOrigin: origin,
    ...extra,
  };
}

describe("3-state micro-habit records & creation", () => {
  it("normalizes boolean and 3-state values cleanly", () => {
    assert.equal(normalizeHabitCheckState(true), "done");
    assert.equal(normalizeHabitCheckState(false), "not_done");
    assert.equal(normalizeHabitCheckState("done"), "done");
    assert.equal(normalizeHabitCheckState("mini"), "mini");
    assert.equal(normalizeHabitCheckState("not_done"), "not_done");
  });

  it("stores mini check-ins in both habitsDone and habitsMini and cleans up on transitions", () => {
    const step1 = mergeHabitRecord(
      { habitsDone: [], habitsNotDone: ["h1"], habitsMini: [], habitLabels: [] },
      "h1",
      "Read",
      "mini",
    );
    assert.deepEqual(step1.habitsDone, ["h1"]);
    assert.deepEqual(step1.habitsMini, ["h1"]);
    assert.deepEqual(step1.habitsNotDone, []);

    const step2 = mergeHabitRecord(step1, "h1", "Read", "done");
    assert.deepEqual(step2.habitsDone, ["h1"]);
    assert.deepEqual(step2.habitsMini, []);

    const step3 = mergeHabitRecord(step1, "h1", "Read", "not_done");
    assert.deepEqual(step3.habitsDone, []);
    assert.deepEqual(step3.habitsMini, []);
    assert.deepEqual(step3.habitsNotDone, ["h1"]);
  });

  it("preserves optional miniGoal and anchor when creating a habit", () => {
    const habit = createHabit("Read before bed", [], new Date("2026-09-10T12:00:00.000Z"), {
      miniGoal: "  Read 1 page  ",
      anchor: "  After brushing teeth  ",
    });
    assert.equal(habit.miniGoal, "Read 1 page");
    assert.equal(habit.anchor, "After brushing teeth");
  });
});

describe("mood patterns & micro-habit insights", () => {
  it("detects heavy-to-calm/positive turning points within 4 days", () => {
    const moods = defaultMoods();
    const entries = [
      makeEntry("2026-09-01", { mood: "tense", body: "Work felt overwhelming." }),
      makeEntry("2026-09-02", { mood: "calm", body: "Took a long walk and felt steady again." }),
      makeEntry("2026-09-10", { mood: "low", body: "Tired." }),
      makeEntry("2026-09-18", { mood: "happy", body: "Too far apart." }),
    ];
    const points = buildMoodTurningPoints(entries, { start: "2026-09-01", end: "2026-09-30" }, moods);
    assert.equal(points.length, 1);
    assert.equal(points[0]?.fromDate, "2026-09-01");
    assert.equal(points[0]?.toDate, "2026-09-02");
    assert.match(points[0]?.excerpt ?? "", /long walk/);
  });

  it("computes mood-habit correlations when thresholds are met", () => {
    const habit = makeHabit("h-walk", "Evening walk", "2026-09-01");
    const entries = [
      makeEntry("2026-09-01", { mood: "calm", done: ["h-walk"] }),
      makeEntry("2026-09-02", { mood: "happy", done: ["h-walk"] }),
      makeEntry("2026-09-03", { mood: "calm", done: ["h-walk"] }),
      makeEntry("2026-09-04", { mood: "tense", notDone: ["h-walk"] }),
      makeEntry("2026-09-05", { mood: "low", notDone: ["h-walk"] }),
    ];
    const correlations = buildMoodHabitCorrelations(entries, { start: "2026-09-01", end: "2026-09-10" }, [habit]);
    assert.equal(correlations.length, 1);
    assert.equal(correlations[0]?.keptCalmRate, 100);
    assert.equal(correlations[0]?.missedCalmRate, 0);
    assert.equal(correlations[0]?.deltaPp, 100);
  });

  it("tracks full, mini, streaks, and Never-Miss-Twice nudge accurately", () => {
    const habit = makeHabit("h-read", "Read", "2026-09-01", { miniGoal: "1 page" });
    const entries = [
      makeEntry("2026-09-01", { done: ["h-read"] }),
      makeEntry("2026-09-02", { done: ["h-read"], mini: ["h-read"] }),
      makeEntry("2026-09-03", { done: ["h-read"] }),
      makeEntry("2026-09-04", { notDone: ["h-read"] }),
    ];
    assert.equal(habitDayState(entries[1], "h-read"), "mini");
    const insight = buildMicroHabitInsights(
      entries,
      { start: "2026-09-01", end: "2026-09-05" },
      habit,
      "2026-09-05",
    );
    assert.equal(insight.fullCount, 2);
    assert.equal(insight.miniCount, 1);
    assert.equal(insight.keptCount, 3);
    assert.equal(insight.missedCount, 2);
    assert.equal(insight.bestStreak, 3);
    assert.equal(insight.currentStreak, 0);
    assert.equal(insight.missedYesterday, true);
  });
});

describe("AI reflection parsers, Markdown export, and cache normalization", () => {
  it("parses strict mood reflection JSON and filters hallucinated dates", () => {
    const raw = "```json\n" + JSON.stringify({
      overview: "Mostly steady with a mid-week dip.",
      uplifters: ["Evening walks", "Quiet mornings"],
      drainers: ["Late meetings"],
      turningPoint: "Thursday's walk reset the pace.",
      gentleNote: "Small pauses matter.",
      keyDates: [
        { date: "2026-09-04", label: "Reset walk" },
        { date: "2026-09-99", label: "Invalid date" },
        { date: "2026-08-01", label: "Out of range" },
      ],
    }) + "\n```";
    const parsed = parseAiMoodReflectionResponse(raw, new Set(["2026-09-04", "2026-09-05"]));
    assert.ok(parsed);
    assert.equal(parsed.keyDates.length, 1);
    assert.equal(parsed.keyDates[0]?.date, "2026-09-04");

    const md = renderMoodReflectionMarkdown(
      parsed,
      { start: "2026-09-01", end: "2026-09-07" },
      {
        title: "Mood review",
        periodLabel: "Period",
        overviewHeading: "Emotional arc",
        upliftersHeading: "Uplifters",
        drainersHeading: "Drainers",
        turningPointHeading: "Turning point",
        keyDatesHeading: "Key dates",
        gentleNoteHeading: "Note",
        generatedAtLabel: "Created",
      },
      "2026-09-07",
    );
    assert.match(md, /echo_review: mood/);
    assert.match(md, /\[\[2026-09-04\]\] - Reset walk/);
  });

  it("parses habit reflection JSON and preserves reflections in normalized AI cache", () => {
    const parsed = parseAiHabitReflectionResponse(JSON.stringify({
      rhythmSummary: "Steady on weekdays.",
      frictionPatterns: ["Late evenings"],
      tweakSuggestions: ["Keep book on pillow"],
      encouragement: "Minimal steps kept the streak alive.",
    }));
    assert.ok(parsed);
    assert.equal(parsed.tweakSuggestions[0], "Keep book on pillow");

    const normalized = normalizeAiMemoryCache({
      version: 1,
      memories: {},
      echoResults: {},
      habitReflections: {
        "2026-09-01:2026-09-30:en": {
          cacheKey: "2026-09-01:2026-09-30:en",
          updatedAt: 123456,
          data: parsed,
        },
      },
    });
    assert.equal(normalized.habitReflections?.["2026-09-01:2026-09-30:en"]?.data.rhythmSummary, "Steady on weekdays.");
  });
});
