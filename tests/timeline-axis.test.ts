import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  timelineAxisTicks,
  timelineDensity,
  timelinePointSpacing,
  timelinePosition,
  timelineTickIndices,
} from "../src/domain/timeline-axis";

describe("dynamic timeline axis", () => {
  it("centers a single day and spans multiple days from edge to edge", () => {
    assert.equal(timelinePosition(0, 1), 50);
    assert.equal(timelinePosition(0, 7), 0);
    assert.equal(timelinePosition(3, 7), 50);
    assert.equal(timelinePosition(6, 7), 100);
  });

  it("always includes first and last while limiting and evenly sampling ticks", () => {
    for (const count of [1, 7, 24, 30, 267, 366]) {
      const ticks = timelineTickIndices(count);
      assert.equal(ticks[0], 0);
      assert.equal(ticks.at(-1), count - 1);
      assert.ok(ticks.length <= 7);
      assert.equal(new Set(ticks).size, ticks.length);
    }
    assert.deepEqual(timelineTickIndices(30), [0, 5, 10, 15, 19, 24, 29]);
  });

  it("switches marker density at the exact ten pixel threshold", () => {
    assert.equal(timelinePointSpacing(600, 1), Infinity);
    assert.equal(timelineDensity(600, 1), "roomy");
    assert.equal(timelineDensity(600, 30), "roomy");
    assert.equal(timelineDensity(300, 30), "roomy");
    assert.equal(timelinePointSpacing(290, 30), 10);
    assert.equal(timelineDensity(290, 30), "roomy");
    assert.equal(timelineDensity(280, 30), "dense");
    assert.equal(timelineDensity(1200, 365), "dense");
    assert.equal(timelineDensity(350, 365), "dense");
  });

  it("uses readable month labels for year and cross-year custom ranges", () => {
    const dates = Array.from({ length: 365 }, (_, index) => {
      const date = new Date(2025, 0, index + 1, 12);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    });
    const yearTicks = timelineAxisTicks(dates, "year", 12);
    assert.equal(yearTicks.length, 12);
    assert.ok(yearTicks.every((tick) => tick.granularity === "month"));
    assert.equal(yearTicks[0]!.date.slice(0, 7), "2025-01");
    assert.equal(yearTicks.at(-1)!.date.slice(0, 7), "2025-12");

    const crossYear = ["2025-10-01", "2025-10-31", "2025-11-30", "2025-12-31", "2026-01-31", "2026-02-28"];
    const crossYearTicks = timelineAxisTicks(crossYear, "custom", 4);
    assert.ok(crossYearTicks.every((tick) => tick.granularity === "year-month"));
    assert.equal(crossYearTicks[0]!.date.slice(0, 7), "2025-10");
    assert.equal(crossYearTicks.at(-1)!.date.slice(0, 7), "2026-02");
  });
});
