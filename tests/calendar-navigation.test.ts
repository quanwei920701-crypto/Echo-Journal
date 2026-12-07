import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { monthGrid, monthKey, weekGrid, yearGrid, yearGridStart } from "../src/domain/calendar-navigation";

describe("calendar period navigation", () => {
  it("shows a twelve-year grid around the selected decade", () => {
    assert.deepEqual(yearGrid(yearGridStart(2026)), [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030]);
  });

  it("formats a selected month as YYYY-MM", () => {
    assert.equal(monthKey(2026, 3), "2026-03");
    assert.equal(monthKey(1998, 12), "1998-12");
  });
  it("keeps a stable six-week grid for 28, 29, 30 and 31 day months", () => {
    for (const [month, count] of [["2026-02", 28], ["2024-02", 29], ["2026-04", 30], ["2026-05", 31]] as const) {
      const grid = monthGrid(month);
      assert.equal(grid.length, 42);
      assert.equal(grid.filter(Boolean).length, count);
      assert.equal(grid.find((date) => date !== null), `${month}-01`);
      assert.equal([...grid].reverse().find((date) => date !== null), `${month}-${count}`);
    }
  });

  it("builds a seven-day Sunday-Saturday strip spanning cross-month, cross-year, and leap-day boundaries", () => {
    assert.deepEqual(weekGrid("2026-12-04"), [
      "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05",
    ]);
    assert.deepEqual(weekGrid("2026-01-01"), [
      "2025-12-28", "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03",
    ]);
    assert.deepEqual(weekGrid("2024-02-29"), [
      "2024-02-25", "2024-02-26", "2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02",
    ]);
    assert.deepEqual(weekGrid("2026-12-16"), [
      "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19",
    ]);
  });
});
