import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { echoIntro, finishOnboarding, heatmapDayAction, homePrimaryAction } from "../src/domain/flow";
import { setLocale } from "../src/i18n";

setLocale("zh-CN");

describe("stage three flow decisions", () => {
  it("shows write only when today has no saved journal", () => {
    assert.equal(homePrimaryAction(false), "写日记");
    assert.equal(homePrimaryAction(true), null);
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
