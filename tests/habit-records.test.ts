import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeHabitRecord, mergeHabitRecordFields } from "../src/domain/habit-records";

describe("historical habit record merging", () => {
  it("checks in one habit without overwriting another habit", () => {
    const result = mergeHabitRecord({
      habitsDone: ["water"],
      habitsNotDone: ["reading"],
      habitLabels: ["water:Drink water", "reading:Read"],
    }, "reading", "Read every day", true);
    assert.deepEqual(result.habitsDone, ["water", "reading"]);
    assert.deepEqual(result.habitsNotDone, []);
    assert.deepEqual(result.habitLabels, ["water:Drink water", "reading:Read every day"]);
  });

  it("marks only the selected habit not done and de-duplicates old values", () => {
    const result = mergeHabitRecord({
      habitsDone: ["walk", "walk", "water"],
      habitsNotDone: ["reading"],
      habitLabels: ["walk:Walk", "water:Water", "reading:Read"],
    }, "walk", "Evening walk", false);
    assert.deepEqual(result.habitsDone, ["water"]);
    assert.deepEqual(result.habitsNotDone, ["reading", "walk"]);
    assert.deepEqual(result.habitLabels, ["walk:Evening walk", "water:Water", "reading:Read"]);
  });

  it("merges source and target habit fields with priority done > mini > not_done and filters labels", () => {
    const result = mergeHabitRecordFields(
      {
        habitsDone: ["read", "stretch"],
        habitsMini: ["read"],
        habitsNotDone: ["walk", "late-habit"],
        habitLabels: [
          "read:Read 20m",
          "stretch:Stretch",
          "walk:Walk",
          "late-habit:Late Habit",
        ],
      },
      {
        habitsDone: ["read", "walk"],
        habitsMini: ["walk"],
        habitsNotDone: ["journal", "stretch"],
        habitLabels: [
          "read:Read Old",
          "walk:Walk Old",
          "journal:Journal",
          "stretch:Stretch Old",
        ],
      },
      { keepNotDone: (id) => id !== "late-habit" },
    );

    assert.deepEqual(result.habitsDone, ["stretch", "read", "walk"]);
    assert.deepEqual(result.habitsMini, ["walk"]);
    assert.deepEqual(result.habitsNotDone, ["journal"]);
    assert.deepEqual(result.habitLabels, [
      "read:Read 20m",
      "walk:Walk",
      "journal:Journal",
      "stretch:Stretch",
    ]);
  });

  it("keeps target not_done entries even when keepNotDone returns false", () => {
    const result = mergeHabitRecordFields(
      {
        habitsDone: [],
        habitsMini: [],
        habitsNotDone: ["src-drop"],
        habitLabels: ["src-drop:Source Drop"],
      },
      {
        habitsDone: [],
        habitsMini: [],
        habitsNotDone: ["tgt-keep"],
        habitLabels: ["tgt-keep:Target Keep"],
      },
      { keepNotDone: () => false },
    );

    assert.deepEqual(result.habitsDone, []);
    assert.deepEqual(result.habitsMini, []);
    assert.deepEqual(result.habitsNotDone, ["tgt-keep"]);
    assert.deepEqual(result.habitLabels, ["tgt-keep:Target Keep"]);
  });
});
