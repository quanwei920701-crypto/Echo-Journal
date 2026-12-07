import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeHabitRecord } from "../src/domain/habit-records";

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
});
