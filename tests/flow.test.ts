import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { echoIntro, finishOnboarding, heatmapDayAction, homePrimaryAction, resolveHomePrimaryAction } from "../src/domain/flow";
import { setLocale } from "../src/i18n";

setLocale("zh-CN");

describe("stage three flow decisions", () => {
  it("shows write only when today has no saved journal", () => {
    setLocale("zh-CN");
    assert.equal(homePrimaryAction(false), "写今日日记");
    assert.equal(homePrimaryAction(false, true), "继续写今日日记");
    assert.equal(homePrimaryAction(true), null);
  });
  it("resolves primary CTA for selected past dates, today, drafts, and cross-year dates", () => {
    setLocale("zh-CN");
    assert.deepEqual(
      resolveHomePrimaryAction({ today: "2026-12-25", hasTodayEntry: false, hasTodayDraft: false }),
      { label: "写今日日记", date: "2026-12-25", kind: "today-write" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({ today: "2026-12-25", hasTodayEntry: false, hasTodayDraft: true }),
      { label: "继续写今日日记", date: "2026-12-25", kind: "today-draft" },
    );
    assert.equal(
      resolveHomePrimaryAction({ today: "2026-12-25", hasTodayEntry: true, hasTodayDraft: false }),
      null,
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-25",
        hasTodayEntry: false,
        hasTodayDraft: false,
      }),
      { label: "写今日日记", date: "2026-12-25", kind: "today-write" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: false,
      }),
      { label: "补写 12月21日", date: "2026-12-21", kind: "past-backfill" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: true,
      }),
      { label: "继续补写 12月21日", date: "2026-12-21", kind: "past-draft" },
    );
    assert.equal(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: true,
        hasSelectedDraft: false,
      }),
      null,
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: false,
        hasTodayDraft: true,
        hasSelectedEntry: true,
        hasSelectedDraft: false,
      }),
      { label: "继续写今日日记", date: "2026-12-25", kind: "today-draft" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2025-12-31",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: false,
      }),
      { label: "补写 2025年12月31日", date: "2025-12-31", kind: "past-backfill" },
    );

    setLocale("en");
    assert.deepEqual(
      resolveHomePrimaryAction({ today: "2026-12-25", hasTodayEntry: false, hasTodayDraft: false }),
      { label: "Write today's entry", date: "2026-12-25", kind: "today-write" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({ today: "2026-12-25", hasTodayEntry: false, hasTodayDraft: true }),
      { label: "Continue today's entry", date: "2026-12-25", kind: "today-draft" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: false,
      }),
      { label: "Write for December 21", date: "2026-12-21", kind: "past-backfill" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2026-12-21",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: true,
      }),
      { label: "Continue December 21", date: "2026-12-21", kind: "past-draft" },
    );
    assert.deepEqual(
      resolveHomePrimaryAction({
        today: "2026-12-25",
        selected: "2025-12-31",
        hasTodayEntry: true,
        hasTodayDraft: false,
        hasSelectedEntry: false,
        hasSelectedDraft: false,
      }),
      { label: "Write for December 31, 2025", date: "2025-12-31", kind: "past-backfill" },
    );
    setLocale("zh-CN");
  });
  it("finishes onboarding on home", async () => {
    let destination = "";
    await finishOnboarding(async () => { destination = "home"; });
    assert.equal(destination, "home");
  });
  it("renders dynamic echo copy without a weekday", () => {
    assert.equal(echoIntro("mood", "2026-09-03"), "那些与2026年9月3日有着相同心情的日子。");
    assert.equal(echoIntro("anniversary", "2026-09-03"), "相同的9月3日，不同的经历与回忆。");
    assert.equal(echoIntro("super", "2026-09-03"), "那些与2026年9月3日有着千丝万缕联系的日子。");
  });
  it("opens only heatmap dates that already have a journal", () => {
    assert.equal(heatmapDayAction(true), "open-entry");
    assert.equal(heatmapDayAction(false), "notice-empty");
  });
});
