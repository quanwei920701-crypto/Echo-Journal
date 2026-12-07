import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeHabitsOn, archiveHabit, checkableHabitsOn, createHabit, extendTrackingOrigin, habitIsTrackableOn, restoreHabit, validateNewHabitLabel } from "../src/domain/habits";
import { setLocale } from "../src/i18n";

setLocale("zh-CN");

describe("habit lifecycle", () => {
  it("keeps the stable id through rename, origin expansion and archive", () => {
    const created = createHabit("阅读", [], new Date("2026-09-01T04:00:00Z"));
    const expanded = extendTrackingOrigin({ ...created, label: "深度阅读" }, "2025-12-31");
    const archived = archiveHabit(expanded, new Date("2026-09-04T04:00:00Z"));
    assert.equal(archived.habitId, created.habitId);
    assert.equal(archived.trackingOrigin, "2025-12-31");
    assert.equal(habitIsTrackableOn(archived, "2026-09-04"), true);
    assert.equal(habitIsTrackableOn(archived, "2026-09-05"), false);
  });
  it("only expands tracking origin toward the past", () => {
    const habit = createHabit("阅读", [], new Date(2026, 8, 10, 12));
    assert.equal(extendTrackingOrigin(habit, "2026-09-12").trackingOrigin, "2026-09-10");
    assert.equal(extendTrackingOrigin(habit, "2024-02-29").trackingOrigin, "2024-02-29");
  });
  it("lists a habit only inside origin and archive boundaries", () => {
    const habit = archiveHabit(createHabit("阅读", [], new Date(2026, 8, 1, 12)), new Date(2026, 8, 3, 12));
    assert.equal(activeHabitsOn([habit], "2026-08-31").length, 0);
    assert.equal(activeHabitsOn([habit], "2026-09-03").length, 1);
    assert.equal(activeHabitsOn([habit], "2026-09-04").length, 0);
  });
  it("excludes already-archived habits from new entries on the archive day unless already recorded", () => {
    const day = new Date(2026, 11, 3, 12);
    const archivedSameDay = archiveHabit(createHabit("测试习惯1", [], day), day);
    const active = createHabit("阅读", [archivedSameDay], day);
    // New journal created after archiving: should only include active habit (not archivedSameDay)
    assert.deepEqual(checkableHabitsOn([archivedSameDay, active], "2026-12-03").map((h) => h.label), ["阅读"]);
    // Existing journal that already recorded archivedSameDay earlier today: preserves it
    assert.deepEqual(
      checkableHabitsOn([archivedSameDay, active], "2026-12-03", new Set([archivedSameDay.habitId])).map((h) => h.label),
      ["测试习惯1", "阅读"],
    );
  });
  it("enforces at most ten unarchived habits", () => {
    const habits = Array.from({ length: 10 }, (_, index) => createHabit(`习惯${index}`, [], new Date(2026, 8, index + 1, 12)));
    assert.throws(() => createHabit("第十一个", habits), /最多同时存在10个未归档习惯/);
    const withArchived = habits.map((habit, index) => index === 0 ? archiveHabit(habit, new Date(2026, 8, 15, 12)) : habit);
    assert.doesNotThrow(() => createHabit("新的第十个", withArchived));
  });
  it("restores archived habits unless 10 active habits already exist", () => {
    const day = new Date(2026, 8, 1, 12);
    const archived = archiveHabit(createHabit("冥想", [], day), new Date(2026, 8, 5, 12));
    const restored = restoreHabit(archived, [archived]);
    assert.equal(restored.status, "active");
    assert.equal(restored.archivedAt, null);

    const tenActive = Array.from({ length: 10 }, (_, i) => createHabit(`活跃${i}`, [], day));
    assert.throws(() => restoreHabit(archived, [...tenActive, archived]), /最多同时存在10个未归档习惯/);
  });
  it("trims names and rejects empty or duplicate onboarding habits", () => {
    assert.equal(validateNewHabitLabel("  阅读  ", []), "阅读");
    assert.throws(() => validateNewHabitLabel("   ", []), /请输入习惯名称/);
    assert.throws(() => validateNewHabitLabel(" 阅读 ", ["阅读"]), /已经添加过/);
  });
});
