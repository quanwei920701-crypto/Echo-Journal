import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { resolveStartupAction } from "../src/domain/startup";
import { buildMoodReport } from "../src/domain/stats";
import { buildMoodTimeline } from "../src/domain/mood-timeline";
import { defaultMoods } from "../src/domain/moods";
import { removeHabitFromRecordFields } from "../src/domain/habit-records";
import { createHabit, removeHabitDefinition } from "../src/domain/habits";
import { entry } from "./fixtures";

describe("QA regression tests (v0.8.0 real-device fixes)", () => {
  it("P1 #1: uses Obsidian ButtonComponent.setDisabled for habit save button instead of raw DOM .disabled", () => {
    const source = readFileSync("src/settings/settings-tab.ts", "utf8");
    assert.match(source, /let saveButton:\s*ButtonComponent\s*\|\s*undefined;/);
    assert.match(source, /saveButton\?\.setDisabled\(!value\.trim\(\)\);/);
    assert.doesNotMatch(source, /saveButton\s*=\s*button\.buttonEl;/);
    assert.doesNotMatch(source, /if\s*\(saveButton\)\s*saveButton\.disabled\s*=/);
  });

  it("P1 #2: keeps buildMoodReport and buildMoodTimeline in 100% agreement when duplicate formal dates exist", () => {
    const moods = defaultMoods();
    const range = { start: "2026-12-01", end: "2026-12-30" };
    const moodless = entry("2026-12-01");
    delete moodless.frontmatter.mood_id;
    const happy = entry("2026-12-02", "happy");
    const dupA = entry("2026-12-03", "calm", { path: "Echoed Days/2026/2026-12-03.md" });
    const dupB = entry("2026-12-03", "calm", { path: "Echoed Days/2026-12-03.md" });
    const records = [moodless, happy, dupA, dupB];

    const report = buildMoodReport(records, range, { moodAppearance: moods });
    const timeline = buildMoodTimeline(records, range, { moodAppearance: moods });
    const recordedPoints = timeline.points.filter((point) => point.recorded);

    assert.equal(report.current.moodCount, recordedPoints.length);
    assert.equal(timeline.points.find((point) => point.date === "2026-12-03")?.recorded, false);
    assert.equal(report.current.distribution.reduce((sum, item) => sum + item.count, 0), report.current.moodCount);
  });

  it("P2 #3: HomeView subscribes to activation/file/settings changes and reads allowSaveWithoutMood live on click", () => {
    const source = readFileSync("src/views/home-view.ts", "utf8");
    assert.match(source, /workspace\.on\("active-leaf-change"/);
    assert.match(source, /metadataCache\.on\("changed"/);
    assert.match(source, /plugin\.onSettingsChanged\(/);
    assert.match(source, /async onClose\(\)/);
    assert.match(source, /const moodOptionalNow = this\.plugin\.settings\.allowSaveWithoutMood === true;/);
  });

  it("P2 #5: opens onboarding on fresh install even when stray echo-journal files exist outside journalFolder", () => {
    const action = resolveStartupAction({
      settingsSourceValid: true,
      onboardingComplete: false,
      knownHabitIds: new Set(),
      managed: {
        count: 4,
        inFolderCount: 0,
        habitIds: ["old-archive-habit"],
        inFolderHabitIds: [],
      },
    });
    assert.deepEqual(action, { kind: "onboarding" });
  });

  it("P2 #5: converges onboardingComplete when journalFolder already has valid entries with known habits", () => {
    const action = resolveStartupAction({
      settingsSourceValid: true,
      onboardingComplete: false,
      knownHabitIds: new Set(["reading"]),
      managed: {
        count: 3,
        inFolderCount: 3,
        habitIds: ["reading"],
        inFolderHabitIds: ["reading"],
      },
    });
    assert.deepEqual(action, { kind: "converge-onboarding" });
  });

  it("P2 #5: triggers recovery when journalFolder has unknown habit IDs or settings are unrecoverable", () => {
    const unknownInFolder = resolveStartupAction({
      settingsSourceValid: true,
      onboardingComplete: false,
      knownHabitIds: new Set(),
      managed: {
        count: 2,
        inFolderCount: 2,
        habitIds: ["lost-habit"],
        inFolderHabitIds: ["lost-habit"],
      },
    });
    assert.equal(unknownInFolder.kind, "recovery");
    if (unknownInFolder.kind === "recovery") {
      assert.deepEqual(unknownInFolder.missingHabitIds, ["lost-habit"]);
    }

    const corruptSettings = resolveStartupAction({
      settingsSourceValid: false,
      onboardingComplete: false,
      knownHabitIds: new Set(),
      managed: {
        count: 2,
        inFolderCount: 0,
        habitIds: [],
        inFolderHabitIds: [],
      },
    });
    assert.equal(corruptSettings.kind, "recovery");

    const alreadyReady = resolveStartupAction({
      settingsSourceValid: true,
      onboardingComplete: true,
      knownHabitIds: new Set(),
      managed: {
        count: 1,
        inFolderCount: 1,
        habitIds: [],
        inFolderHabitIds: [],
      },
    });
    assert.deepEqual(alreadyReady, { kind: "ready" });
  });

  it("P3 #1 & #2: reuses existing Markdown leaf for same file and refreshes open view headers on language change", () => {
    const journalSource = readFileSync("src/services/journal-service.ts", "utf8");
    const mainSource = readFileSync("src/main.ts", "utf8");
    assert.match(journalSource, /getLeavesOfType\("markdown"\)\.find/);
    assert.match(mainSource, /headerLeaf\.updateHeader\?\.\(\)/);
    assert.match(mainSource, /\.view-header-title/);
  });

  it("v0.9.0: prevents Save button hang on re-edit, keeps EchoView non-blocking, enforces AI timeout, and omits inline reply composer", () => {
    const editorSource = readFileSync("src/services/editor-controls.ts", "utf8");
    const echoViewSource = readFileSync("src/views/echo-view.ts", "utf8");
    const aiServiceSource = readFileSync("src/services/ai-echo-service.ts", "utf8");

    assert.match(editorSource, /save\.disabled = false;\s*save\.setText\(t\("editor\.save"\)\);/);
    assert.match(echoViewSource, /void this\.render\(\);/);
    assert.equal(echoViewSource.includes("toggleReplyComposer"), false);
    assert.match(aiServiceSource, /requestUrlWithTimeout/);
  });

  it("UI/UX audit (P0-P2): enforces semantic nav, ConfirmActionModal, MarkdownRenderer expand, AI error fallback, tokens, and reduced-motion dot fix", () => {
    const uiSource = readFileSync("src/views/ui.ts", "utf8");
    const echoSource = readFileSync("src/views/echo-view.ts", "utf8");
    const habitSource = readFileSync("src/views/habit-view.ts", "utf8");
    const reportSource = readFileSync("src/views/report-view.ts", "utf8");
    const settingsSource = readFileSync("src/settings/settings-tab.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // P0-2: HabitView subtitle via pageHeader title group + aligned pill
    assert.match(uiSource, /echo-journal__page-title-group/);
    assert.match(habitSource, /pageHeader\(this\.contentEl, t\("habit\.title"\), t\("habit\.subtitle"\)\)/);
    assert.doesNotMatch(habitSource, /querySelector\("h1"\)\?\.parentElement/);

    // P0-3: EchoView AI refinement failure alert & retry (no silent blank)
    assert.match(echoSource, /echo\.aiRefineError/);
    assert.match(echoSource, /echo\.checkAiSettings/);

    // P0-4: Destructive action confirmation modals
    assert.match(settingsSource, /ConfirmActionModal[\s\S]*confirmArchiveTitle/);
    assert.match(settingsSource, /ConfirmActionModal[\s\S]*confirmClearAiTitle/);

    // P0-5: Full-body expand uses Obsidian MarkdownRenderer
    assert.match(echoSource, /MarkdownRenderer\.render\(this\.app, rawBody, fullBodyEl, entry\.path, this\)/);

    // P1-3: Semantic <nav>, Post-Save <h1>, API key show/hide toggle, accessible Mood Spectrum
    assert.match(uiSource, /createEl\("nav"/);
    assert.match(echoSource, /createEl\("h1",\s*\{\s*cls:\s*"echo-journal__post-save-title/);
    assert.match(settingsSource, /settings\.aiApiKeyShow/);
    assert.match(reportSource, /echo-journal__spectrum-ribbon/);

    // P1-4 & P1-5: Semantic chart/tooltip tokens, dark-mode select, touch-action, reduced-motion dot, auto-refresh
    assert.match(styles, /--echo-chart-current:/);
    assert.match(styles, /--echo-tooltip-fg:\s*var\(--background-primary\)/);
    assert.match(styles, /\.echo-journal select option/);
    assert.match(styles, /touch-action:\s*manipulation/);
    assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.echo-journal__echo-refining-dot\s*\{[^}]*opacity:\s*1/);
    assert.match(habitSource, /onSettingsChanged/);
    assert.match(reportSource, /onSettingsChanged/);
    assert.match(echoSource, /onSettingsChanged/);
  });

  it("desktop editor bugfix: pins editor controls inside flex-column .echo-journal-editor-view and prevents host scrollTop drift", () => {
    const editorSource = readFileSync("src/services/editor-controls.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    assert.match(editorSource, /view\.contentEl\.classList\.add\("echo-journal-editor-view"\)/);
    assert.match(editorSource, /view\.contentEl\.scrollTop\s*=\s*0/);
    assert.match(editorSource, /refreshSequence/);
    assert.match(editorSource, /unmountFromView\(view\)/);
    assert.match(styles, /\.view-content\.echo-journal-editor-view\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;[\s\S]*?overflow:\s*hidden;/);
    assert.match(styles, /\.view-content\.echo-journal-editor-view\s*>\s*\.markdown-source-view[\s\S]*?flex:\s*1 1 0%;[\s\S]*?min-height:\s*0;[\s\S]*?height:\s*auto;/);
    assert.match(styles, /\.echo-journal__mood-panels\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
    const reportSource = readFileSync("src/views/report-view.ts", "utf8");
    assert.doesNotMatch(reportSource, /echo-journal__mood-grid/);
  });

  it("deduplicates concurrent AiEchoService.ensureLoaded() calls and aligns EchoView post-save count with rendered cards", () => {
    const aiServiceSource = readFileSync("src/services/ai-echo-service.ts", "utf8");
    const echoViewSource = readFileSync("src/views/echo-view.ts", "utf8");

    assert.match(aiServiceSource, /private loadPromise\?: Promise<void>;/);
    assert.match(aiServiceSource, /finally\s*\{\s*this\.loaded = true;\s*this\.loadPromise = undefined;\s*\}/);
    assert.doesNotMatch(aiServiceSource, /if \(this\.loaded\) return;\s*this\.loaded = true;/);

    assert.match(echoViewSource, /private visibleMatches\(curated: CuratedEchoResult\)/);
    assert.match(echoViewSource, /const \{ total \} = this\.visibleMatches\(curated\);/);
    assert.match(echoViewSource, /const \{ anniversaries, visibleResonances, hiddenResonanceCount \} = this\.visibleMatches\(curated\);/);
    assert.doesNotMatch(echoViewSource, /curated\.anniversaries\.length \+ Math\.min\(curated\.resonances\.length, 2\)/);
  });

  it("wires per-feature AI toggles, removes echo trapezoid indicator, and enforces mobile settings/radio/calendar CSS fixes", () => {
    const calendarGridSource = readFileSync("src/views/calendar-grid.ts", "utf8");
    const homeViewSource = readFileSync("src/views/home-view.ts", "utf8");
    const echoViewSource = readFileSync("src/views/echo-view.ts", "utf8");
    const reportViewSource = readFileSync("src/views/report-view.ts", "utf8");
    const habitViewSource = readFileSync("src/views/habit-view.ts", "utf8");
    const settingsSource = readFileSync("src/settings/settings-tab.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // Item 6: no trapezoid entry indicator in Echo calendar grid or CSS
    assert.doesNotMatch(calendarGridSource, /▱|echo-journal__entry-indicator/);
    assert.doesNotMatch(styles, /\.echo-journal__entry-indicator/);

    // Item 1: independent AI feature toggles & view guards
    assert.match(settingsSource, /settings\.aiFeatureEcho/);
    assert.match(settingsSource, /settings\.aiFeatureMood/);
    assert.match(settingsSource, /settings\.aiFeatureHabit/);
    assert.match(echoViewSource, /isEchoEnabled\(\)/);
    assert.match(reportViewSource, /isMoodReflectionEnabled\(\)/);
    assert.match(habitViewSource, /isHabitReflectionEnabled\(\)/);

    // Item 3: custom appearance:none centered radio dot
    assert.match(styles, /\.echo-journal__mood-grid\s+label\s+input\[type="radio"\]\s*\{[^}]*appearance:\s*none;/);
    assert.match(styles, /\.echo-journal__mood-grid\s+label\s+input\[type="radio"\]:checked\s*\{[^}]*border:\s*5px solid/);

    // Item 4: mobile calendar subbar & nowrap controls
    assert.match(homeViewSource, /echo-journal__calendar-subbar/);
    assert.match(homeViewSource, /echo-journal__calendar-today-btn/);
    assert.match(styles, /\.echo-journal__grid-dropdown\s*>\s*summary\s*\{[^}]*white-space:\s*nowrap/);
    assert.match(styles, /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.echo-journal__calendar-subbar/);

    // Item 2: mobile settings overflow clip & vertical control stacking
    assert.match(styles, /\.echo-journal\.echo-journal__settings\s*\{[^}]*overflow-x:\s*clip/);
    assert.match(styles, /\.echo-journal__settings\s+\.setting-item\.echo-journal__setting-stacked\s*\{/);
  });

  it("supports Home calendar week-strip collapse, keeps Echo calendar 1-tap instant switch, and gates mobile Mood Spectrum clicks", () => {
    const homeViewSource = readFileSync("src/views/home-view.ts", "utf8");
    const gridSource = readFileSync("src/views/calendar-grid.ts", "utf8");
    const echoViewSource = readFileSync("src/views/echo-view.ts", "utf8");
    const reportViewSource = readFileSync("src/views/report-view.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // Item 5 (Plan B): week-strip collapse toggle & week navigation
    assert.match(homeViewSource, /echo-journal__calendar-collapse-btn/);
    assert.match(homeViewSource, /moveWeek/);
    assert.match(homeViewSource, /viewMode:\s*collapsed\s*\?\s*"week"\s*:\s*"month"/);
    assert.match(homeViewSource, /calendar\.collapseWeek/);
    assert.match(homeViewSource, /calendar\.expandMonth/);
    assert.match(gridSource, /weekGrid\(/);
    assert.match(gridSource, /is-week-strip/);
    assert.match(styles, /\.echo-journal button\.echo-journal__calendar-collapse-btn/);
    assert.match(styles, /\.echo-journal__calendar-card\.is-collapsed\s+\.echo-journal__calendar-collapse-btn/);
    assert.match(styles, /@media\s*\(max-width:\s*900px\)\s*\{[\s\S]*?\.echo-journal button\.echo-journal__calendar-collapse-btn\s*\{\s*display:\s*inline-flex;/);

    // Item 7 (Option 1): Echo calendar stays crisp 1-tap switch without extra in-drawer preview modal
    assert.match(echoViewSource, /context:\s*"echo",\s*onSelect:\s*async \(date\)\s*=>\s*\{\s*this\.calendarOpen\s*=\s*false;\s*await this\.selectBrowseDate\(date\);/s);

    // Items 8 & 9: continuous gradient Mood Spectrum stays static (no tap jump) on mobile
    assert.match(reportViewSource, /if\s*\(!isMobile\)/);
    assert.match(reportViewSource, /lastPointerType === "touch"/);
    assert.match(reportViewSource, /report\.spectrumMobileHint/);
  });

  it("styles Home echo button, preserves last Echo date across tab switches, and fixes Habit QA P2-1 and P3-1..P3-4", () => {
    const homeViewSource = readFileSync("src/views/home-view.ts", "utf8");
    const habitViewSource = readFileSync("src/views/habit-view.ts", "utf8");
    const mainSource = readFileSync("src/main.ts", "utf8");
    const aiServiceSource = readFileSync("src/services/ai-echo-service.ts", "utf8");
    const zhSource = readFileSync("src/i18n/zh-cn.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // Item 1: Home echo button copy & distinct accent-tinted styling
    assert.match(zhSource, /"home\.viewEchoes":"查看回响"/);
    assert.match(homeViewSource, /echo-journal__summary-echo-btn/);
    assert.match(styles, /\.echo-journal button\.echo-journal__summary-echo-btn\s*\{[^}]*--interactive-accent/s);

    // Item 2: Echo date persistence across tab switches + in-flight AI deduplication
    assert.match(mainSource, /lastEchoBrowseState/);
    assert.match(mainSource, /rememberEchoFromState/);
    assert.match(aiServiceSource, /inFlightEchoRequests/);

    // Item 3 (P2-1): compact 4-column phone mood grid + expanded non-keyboard mobile docked panel
    assert.match(styles, /@media\s*\(max-width:\s*480px\)[\s\S]*?\.echo-journal__mood-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(styles, /\.echo-journal-editor-controls\.is-mobile-docked\s*\{[^}]*max-height:\s*min\(62dvh/);

    // Item 3 (P3-1): habit card header stays horizontal on mobile & streak badge sits in cues row
    assert.match(styles, /@media\s*\(max-width:\s*480px\)[\s\S]*?\.echo-journal__habit-card-header\s*\{\s*flex-direction:\s*row;/);
    assert.match(habitViewSource, /if \(insight\.currentStreak > 0 \|\| habit\.miniGoal \|\| habit\.anchor\)/);

    // Item 3 (P3-2): mobile bottom clearance above floating pill navbar
    assert.match(styles, /body\.is-mobile \.echo-journal__habit-view[\s\S]*?padding-bottom:\s*calc\(88px/);

    // Item 3 (P3-3): minimal-step corner badge ◐ in HabitHistoryModal
    assert.match(styles, /\.echo-journal__habit-history-day\.is-mini::after\s*\{\s*content:\s*"◐";\s*\}/);

    // Item 3 (P3-4): clip long multi-month habit ranges to active habit window
    assert.match(habitViewSource, /allDates\.length > 62 && firstValid && lastValid/);
    assert.match(habitViewSource, /buildContributionMatrix\(visibleDates\)/);

    // Item 5 & 6: English edition branded as Echo-Journal with bilingual READMEs
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as { id: string; name: string };
    const enSource = readFileSync("src/i18n/en.ts", "utf8");
    const readmeEn = readFileSync("README.md", "utf8");
    const readmeZh = readFileSync("README.zh-CN.md", "utf8");
    assert.equal(manifest.id, "echo-journal");
    assert.equal(manifest.name, "Echo-Journal");
    assert.match(enSource, /"product\.name":\s*"Echo-Journal"/);
    assert.doesNotMatch(enSource, /Echoed Days/);
    assert.match(readmeEn, /^# Echo-Journal/m);
    assert.match(readmeZh, /^# 回响日记（Echo-Journal）/m);
  });

  it("removes deleted habit definitions and frontmatter check-in references cleanly", () => {
    const h1 = createHabit("Read", []);
    const h2 = createHabit("Walk", [h1]);
    assert.deepEqual(removeHabitDefinition([h1, h2], h1.habitId).map((h) => h.label), ["Walk"]);

    const cleanedFormal = removeHabitFromRecordFields({
      habitsDone: [h1.habitId, h2.habitId],
      habitsMini: [h1.habitId],
      habitsNotDone: [],
      habitLabels: [`${h1.habitId}:Read`, `${h2.habitId}:Walk`],
    }, h1.habitId);
    assert.equal(cleanedFormal.changed, true);
    assert.equal(cleanedFormal.isEmpty, false);
    assert.deepEqual(cleanedFormal.next.habitsDone, [h2.habitId]);
    assert.deepEqual(cleanedFormal.next.habitsMini, []);
    assert.deepEqual(cleanedFormal.next.habitLabels, [`${h2.habitId}:Walk`]);

    const emptyRecordOnly = removeHabitFromRecordFields({
      habitsDone: [h1.habitId],
      habitsMini: [],
      habitsNotDone: [],
      habitLabels: [`${h1.habitId}:Read`],
    }, h1.habitId);
    assert.equal(emptyRecordOnly.changed, true);
    assert.equal(emptyRecordOnly.isEmpty, true);
  });

  it("enforces folder button layout, habit info tooltips, two-tier delete/archive, Option A copy-import, and mood localization", () => {
    const settingsSource = readFileSync("src/settings/settings-tab.ts", "utf8");
    const modalsSource = readFileSync("src/views/modals.ts", "utf8");
    const journalServiceSource = readFileSync("src/services/journal-service.ts", "utf8");
    const mainSource = readFileSync("src/main.ts", "utf8");
    const enSource = readFileSync("src/i18n/en.ts", "utf8");
    const zhSource = readFileSync("src/i18n/zh-cn.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // Folder button clipping fix + SaveReviewNoteModal folder row
    assert.match(settingsSource, /folderRow\.settingEl\.addClass\("echo-journal__folder-setting"\)/);
    assert.match(settingsSource, /externalRow\.settingEl\.addClass\("echo-journal__folder-setting"\)/);
    assert.match(modalsSource, /folderSetting\.settingEl\.addClass\("echo-journal__folder-setting"\)/);
    assert.match(styles, /\.echo-journal__folder-setting \.setting-item-control button\s*\{[^}]*white-space:\s*nowrap/s);

    // Habit micro-step & daily trigger tooltips (preserving concise placeholders)
    assert.match(settingsSource, /renderHabitMicroField/);
    assert.match(settingsSource, /echo-journal__info-tip-btn/);
    assert.match(settingsSource, /echo-journal__info-tip-popover/);
    assert.match(enSource, /"settings\.habitMiniPlaceholder":\s*"Minimal step \(optional, e\.g\. 1 page\)"/);
    assert.match(zhSource, /"settings\.habitMiniPlaceholder":"微保底（可选，如：读 1 页）"/);

    // Two-tier habit Delete & Archive with record purging
    assert.match(settingsSource, /countHabitCheckIns/);
    assert.match(settingsSource, /archiveInsteadAction/);
    assert.match(modalsSource, /secondaryAction\?:/);
    assert.match(journalServiceSource, /async purgeHabitRecords\(/);
    assert.match(mainSource, /async deleteHabit\(/);

    // Option A Copy-Import + Read-only Echo link (Onboarding prefers "import")
    assert.match(modalsSource, /export class ImportHistoricalModal/);
    assert.match(modalsSource, /this\.historicalMode = this\.externalFolder\.trim\(\) \? "link" : "import"/);
    assert.match(settingsSource, /new ImportHistoricalModal\(/);

    // Display localized historical moods across all 5 views + live editor refresh
    for (const file of [
      "src/views/home-view.ts",
      "src/views/entry-view.ts",
      "src/views/echo-view.ts",
      "src/views/habit-view.ts",
      "src/views/report-view.ts",
    ]) {
      assert.match(readFileSync(file, "utf8"), /displayMoodLabel\(/, file);
    }
    assert.match(mainSource, /editorControls\?\.refresh\(true\)/);
  });

  it("enforces v0.9.0 QA audit fixes (desktop folder wrap, mobile 18px tip btn, left-aligned tip popover, archived restore, closed dropdown hide, and Echo-Journal banner)", () => {
    const settingsSource = readFileSync("src/settings/settings-tab.ts", "utf8");
    const modalsSource = readFileSync("src/views/modals.ts", "utf8");
    const reportViewSource = readFileSync("src/views/report-view.ts", "utf8");
    const editorControlsSource = readFileSync("src/services/editor-controls.ts", "utf8");
    const esbuildConfig = readFileSync("esbuild.config.mjs", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    // Settings desktop anti-overlap flex rules & folder width cap
    assert.match(styles, /\.echo-journal__settings \.setting-item:not\(\.setting-item-heading,[\s\S]*?\.setting-item-info\s*\{[\s\S]*?flex:\s*1 1 220px;/);
    assert.match(styles, /\.echo-journal \.echo-journal__folder-setting\s*\{\s*flex-wrap:\s*wrap;/);

    // P1-1 & P2-1: mobile 18x18 circular ! button and left-aligned tooltip text
    assert.match(styles, /body\.is-mobile \.echo-journal\.echo-journal__settings \.setting-item-control button\.echo-journal__info-tip-btn\s*\{[\s\S]*?flex:\s*0 0 18px;[\s\S]*?width:\s*18px;/);
    assert.match(styles, /\.echo-journal__habit-micro-label\s*\{[^}]*white-space:\s*nowrap/);
    assert.match(styles, /\.echo-journal__info-tip-popover\s*\{[^}]*text-align:\s*left/);

    // P2-3, P2-5, P3-2, P3-4: mobile keyboard fallback, dark echo contrast, hidden closed dropdowns, mousemove spectrum hover
    assert.match(editorControlsSource, /availableHeight <= 560/);
    assert.match(styles, /\.theme-dark \.echo-journal button\.echo-journal__summary-echo-btn\s*\{/);
    assert.match(styles, /\.echo-journal__grid-dropdown:not\(\[open\]\)\s*>\s*\.echo-journal__dropdown-panel\s*\{\s*display:\s*none;\s*\}/);
    assert.match(reportViewSource, /ribbon\.addEventListener\("mousemove"/);

    // P2-4 & Sec 6.3/6.4: restoreHabit button, deletingHabitIds re-entrancy guard, sourceInputEl sync, Echo-Journal banner
    assert.match(settingsSource, /restoreHabitDirectly\(/);
    assert.match(settingsSource, /deletingHabitIds/);
    assert.match(settingsSource, /settings\.deletingHabit/);
    assert.match(modalsSource, /this\.sourceInputEl\.value/);
    assert.match(esbuildConfig, /Generated bundle for the Echo-Journal Obsidian plugin\./);
  });

  it("enforces Obsidian community directory review compliance (manifest wording, CSS hygiene, strict frontmatter typing, and release attestations)", () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as { description: string };
    const styles = readFileSync("styles.css", "utf8");
    const settingsSource = readFileSync("src/settings/settings-tab.ts", "utf8");
    const editorControlsSource = readFileSync("src/services/editor-controls.ts", "utf8");
    const journalServiceSource = readFileSync("src/services/journal-service.ts", "utf8");
    const eslintConfig = readFileSync("eslint.config.mts", "utf8");
    const releaseWorkflow = readFileSync(".github/workflows/release.yml", "utf8");

    assert.doesNotMatch(manifest.description, /\bobsidian\b/i);
    assert.doesNotMatch(styles, /:has\(/);
    assert.doesNotMatch(styles, /display:\s*contents\b/);
    assert.doesNotMatch(styles, /\bcolumn-gap\b/);
    assert.doesNotMatch(settingsSource, /\.setWarning\(/);
    assert.match(settingsSource, /syncSettingLayoutClasses\(/);
    assert.match(settingsSource, /echo-journal__apikey-control/);
    assert.match(editorControlsSource, /classList\.toggle\("is-checked"/);
    assert.doesNotMatch(eslintConfig, /@typescript-eslint\/no-unsafe-member-access/);
    assert.doesNotMatch(eslintConfig, /prefer-setting-definitions/);
    assert.doesNotMatch(eslintConfig, /@typescript-eslint\/no-deprecated/);
    assert.doesNotMatch(journalServiceSource, /processFrontMatter\(file,\s*\(frontmatter\)\s*=>/);
    assert.match(settingsSource, /getSettingDefinitions\(\):\s*SettingDefinitionItem\[\]/);
    assert.match(settingsSource, /getControlValue\(/);
    assert.match(settingsSource, /setControlValue\(/);
    assert.match(settingsSource, /requireApiVersion\("1\.13\.0"\)/);
    assert.doesNotMatch(settingsSource, /this\.display\(/);
    assert.match(readFileSync("CONTRIBUTING.md", "utf8"), /# Contributing to Echo-Journal/);
    assert.match(releaseWorkflow, /actions\/attest-build-provenance@v2/);
  });

  it("wires selected-date home CTA, editor today/backfill badge, stale-cache guard, and ChangeEntryDateModal", () => {
    const editorControlsSource = readFileSync("src/services/editor-controls.ts", "utf8");
    const entryViewSource = readFileSync("src/views/entry-view.ts", "utf8");
    const homeViewSource = readFileSync("src/views/home-view.ts", "utf8");
    const styles = readFileSync("styles.css", "utf8");

    assert.match(editorControlsSource, /t\("editor\.badgeToday"\)/);
    assert.match(editorControlsSource, /t\("editor\.badgeBackfill"\)/);
    assert.match(editorControlsSource, /new ChangeEntryDateModal\(/);
    assert.match(editorControlsSource, /private async readDate\(file: TFile, expectedDate\?: LocalDate\)/);
    assert.match(editorControlsSource, /this\.plugin\.app\.vault\.read\(file\)/);
    assert.match(entryViewSource, /new ChangeEntryDateModal\(/);
    assert.match(homeViewSource, /resolveHomePrimaryAction\(/);
    assert.match(homeViewSource, /new ChangeEntryDateModal\(/);
    assert.match(styles, /\.echo-journal__editor-date-badge\b/);
    assert.match(styles, /\.echo-journal__change-date-modal\b/);
  });
});
