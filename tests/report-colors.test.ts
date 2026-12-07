import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultHabitReportColor, habitReportColor } from "../src/domain/report-colors";

describe("stable report colors", () => {
  it("derives a deterministic color from the stable habit ID", () => {
    assert.equal(defaultHabitReportColor("habit-reading"), defaultHabitReportColor("habit-reading"));
    assert.match(defaultHabitReportColor("habit-reading"), /^#[0-9a-f]{6}$/i);
  });

  it("uses an override without depending on label, order, or archive state", () => {
    const overrides = { "habit-reading": "#123456" };
    assert.equal(habitReportColor("habit-reading", overrides), "#123456");
    assert.equal(habitReportColor("habit-other", overrides), defaultHabitReportColor("habit-other"));
  });
});
