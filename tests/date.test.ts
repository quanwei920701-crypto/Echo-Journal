import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, dateRange, datesBetween, fullDate, isLocalDate, previousEqualRange, rangeDayCount } from "../src/domain/date";
import { setLocale } from "../src/i18n";

setLocale("zh-CN");

describe("local date ranges", () => {
  it("formats plugin dates without zero padding or weekdays", () => {
    assert.equal(fullDate("2026-09-03"), "2026年9月3日");
    assert.doesNotMatch(fullDate("2026-09-03"), /周|星期/);
  });
  it("uses today and six preceding natural days across years", () => {
    assert.deepEqual(dateRange("last7", "2026-01-03"), { start: "2025-12-28", end: "2026-01-03" });
    assert.equal(datesBetween(dateRange("last7", "2026-01-03")).length, 7);
  });
  it("uses exactly thirty natural days across years and leap day", () => {
    assert.deepEqual(dateRange("last30", "2026-01-03"), { start: "2025-12-05", end: "2026-01-03" });
    assert.equal(datesBetween(dateRange("last30", "2026-01-03")).length, 30);
    assert.deepEqual(dateRange("last30", "2024-03-01"), { start: "2024-02-01", end: "2024-03-01" });
    assert.equal(datesBetween(dateRange("last30", "2024-03-01")).includes("2024-02-29"), true);
  });
  it("uses month and year boundaries at their first day", () => {
    assert.deepEqual(dateRange("month", "2026-09-01"), { start: "2026-09-01", end: "2026-09-01" });
    assert.deepEqual(dateRange("year", "2026-01-01"), { start: "2026-01-01", end: "2026-01-01" });
  });
  it("includes custom endpoints and clips future dates", () => {
    assert.deepEqual(dateRange("custom", "2026-09-12", { start: "2026-09-01", end: "2026-09-30" }),
      { start: "2026-09-01", end: "2026-09-12" });
  });
  it("builds an immediately preceding equal-length range across month and year boundaries", () => {
    assert.deepEqual(previousEqualRange({ start: "2026-01-01", end: "2026-01-07" }), { start: "2025-12-25", end: "2025-12-31" });
    assert.deepEqual(previousEqualRange({ start: "2024-02-28", end: "2024-03-01" }), { start: "2024-02-25", end: "2024-02-27" });
    assert.equal(rangeDayCount({ start: "2024-02-28", end: "2024-03-01" }), 3);
  });
  it("rejects inverted and invalid dates", () => {
    assert.throws(() => dateRange("custom", "2026-09-12", { start: "2026-09-10", end: "2026-09-01" }));
    assert.throws(() => dateRange("custom", "2026-09-12", { start: "2026-09-20", end: "2026-09-30" }));
    assert.equal(isLocalDate("2026-02-29"), false);
    assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  });
});
