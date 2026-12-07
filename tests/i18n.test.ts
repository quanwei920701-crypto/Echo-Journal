import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EN_MESSAGES, formatDisplayDate, formatTimelineMonth, getLocale, resolveLocale, setLocale, t, tn, ZH_CN_MESSAGES } from "../src/i18n";
import { defaultMoods, displayMoodLabel, localizeMoodLabel, moodById, normalizeMoods, sortedMoods } from "../src/domain/moods";
import { loadSettings } from "../src/services/settings";

describe("internationalization", () => {
  it("resolves Simplified Chinese and falls back to English", () => {
    assert.equal(resolveLocale("zh-CN"), "zh-CN");
    assert.equal(resolveLocale("zh-Hans"), "zh-CN");
    assert.equal(resolveLocale("fr"), "en");
    assert.equal(resolveLocale(undefined), "en");
  });

  it("keeps English and Chinese resources complete", () => {
    assert.deepEqual(Object.keys(ZH_CN_MESSAGES).sort(), Object.keys(EN_MESSAGES).sort());
  });

  it("interpolates variables, quantities and localized dates", () => {
    setLocale("en");
    assert.equal(t("settings.exported", { path: "Exports/a.csv" }), "Exported to Exports/a.csv");
    assert.equal(tn("common.entry", "common.entries", 1), "1 journal entry");
    assert.equal(tn("common.entry", "common.entries", 2), "2 journal entries");
    assert.equal(tn("import.startOne", "import.start", 1), "Import 1 entry");
    assert.equal(tn("import.startOne", "import.start", 2), "Import 2 entries");
    assert.match(tn("settings.confirmDeleteUsedDescOne", "settings.confirmDeleteUsedDesc", 1), /1 day of check-in records/);
    assert.match(tn("settings.confirmDeleteUsedDescOne", "settings.confirmDeleteUsedDesc", 3), /3 days of check-in records/);
    assert.equal(tn("settings.externalDailyNotesSavedSimpleOne", "settings.externalDailyNotesSavedSimple", 1), "Linked old notes folder (1 note indexed for echoes only)");
    assert.match(formatDisplayDate("2026-09-03"), /September 3, 2026/);
    assert.equal(formatTimelineMonth("2026-09-03"), "Sep");
    assert.equal(formatTimelineMonth("2026-09-03", true), "2026.09");
    setLocale("zh-CN");
    assert.equal(formatDisplayDate("2026-09-03"), "2026年9月3日");
    assert.equal(formatTimelineMonth("2026-09-03"), "9月");
  });

  it("uses locale only for new defaults and preserves saved custom mood labels while auto-translating built-in mood presets", () => {
    setLocale("en");
    assert.equal(defaultMoods()[0]?.label, "Excited");
    const saved = defaultMoods().map((mood) => ({ ...mood }));
    saved[0]!.label = "My own mood";
    saved[2]!.label = "Relaxed"; // Alternate built-in preset for "calm"
    setLocale("zh-CN");
    assert.equal(normalizeMoods(saved)[0]?.label, "My own mood");
    assert.equal(getLocale(), "zh-CN");

    // Built-in mood presets translate bidirectionally across Views & historical entries
    assert.equal(sortedMoods(saved)[0]?.label, "My own mood");
    assert.equal(sortedMoods(saved)[2]?.label, "放松");
    assert.equal(moodById(saved, "calm")?.label, "放松");
    assert.equal(displayMoodLabel(saved, "calm", "平静", "en"), "Calm");
    assert.equal(displayMoodLabel(saved, "calm", "Relaxed", "zh-CN"), "放松");
    assert.equal(displayMoodLabel(saved, "excited", "My own mood", "zh-CN"), "My own mood");
    assert.equal(localizeMoodLabel("tense", "焦虑", "en"), "Anxious");
  });

  it("preserves an explicit language choice and defaults upgrades to system", () => {
    assert.equal(loadSettings(undefined).language, "system");
    assert.equal(loadSettings({ language: "zh-CN" }).language, "zh-CN");
    assert.equal(loadSettings({ language: "en" }).language, "en");
    assert.equal(loadSettings({ language: "unsupported" }).language, "system");
  });
});
