import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
  analyzeHealthSnapshot, canceledHealthResult, failedHealthResult, isHealthScanExcludedPath, isManagedCandidate,
  type HealthRecoverySnapshot, type HealthScanSnapshot, type ManagedFileSnapshot,
} from "../src/domain/health";
import { buildDiagnosticReport, nextDiagnosticPath } from "../src/domain/diagnostic-report";
import type { EchoJournalSettings, HabitDefinition } from "../src/domain/models";

const habit = (id = "habit-reading", overrides: Partial<HabitDefinition> = {}): HabitDefinition => ({
  habitId: id, label: "Synthetic habit", createdAt: "2026-01-01T00:00:00.000Z", trackingOrigin: "2026-01-01",
  status: "active", archivedAt: null, order: 0, ...overrides,
});
const settings = (habits: HabitDefinition[] = [habit()]): EchoJournalSettings => ({
  settingsSchemaVersion: 3, language: "en", onboardingComplete: true, journalFolder: "Synthetic journal",
  useYearFolders: true, calendarMoodDisplay: "color", anniversaryEchoEnabled: true, superEchoEnabled: true,
  moodAppearance: [], reportMoodPalette: "default", habitReportColors: {}, summaryLength: 120, habits,
});
const noRecovery: HealthRecoverySnapshot = { exists: false, valid: false, settings: null };
const file = (date: string, path = `Synthetic journal/2026/${date}.md`, raw: Record<string, unknown> = {}, extra: Partial<ManagedFileSnapshot> = {}): ManagedFileSnapshot => ({
  path, basename: path.split("/").pop()!.replace(/\.md$/, ""), bodyHasContent: false, links: [],
  frontmatter: {
    echo_schema_version: 1, journal: "echo-journal", journal_date: date, entry_type: "journal",
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", backfilled: true,
    habits_done: [], habits_not_done: [], habit_labels: [], ...raw,
  }, ...extra,
});
const snapshot = (files: ManagedFileSnapshot[] = [], overrides: Partial<HealthScanSnapshot> = {}): HealthScanSnapshot => {
  const current = settings();
  return {
    settingsExists: true, settingsRecoverable: true, settings: current,
    rawHabitDefinitions: current.habits, recoveryMain: noRecovery, recoveryBackup: noRecovery, files, ...overrides,
  };
};
const analyze = (value: HealthScanSnapshot) => analyzeHealthSnapshot(value, "2026-09-21T00:00:00.000Z", "2026-09-21T00:00:01.000Z");
const codes = (value: HealthScanSnapshot) => analyze(value).issues.map((issue) => issue.code);

describe("managed file recognition", () => {
  it("does not classify an ordinary Markdown file outside the managed folder", () => {
    assert.equal(isManagedCandidate(false, "ordinary-note", { title: "ordinary" }), false);
  });
  it("recognizes stable markers and damaged canonical candidates", () => {
    assert.equal(isManagedCandidate(false, "note", { journal: "echo-journal" }), true);
    assert.equal(isManagedCandidate(true, "2026-09-21", {}), true);
  });
  it("excludes configured read-only externalDailyNotesFolder from managed health scans", () => {
    assert.equal(isHealthScanExcludedPath("Legacy Daily Notes/2026-12-03.md", "Echoed Days", "Legacy Daily Notes"), true);
    assert.equal(isHealthScanExcludedPath("Legacy Daily Notes/2026/2026-12-03.md", "Echoed Days", "Legacy Daily Notes"), true);
    assert.equal(isHealthScanExcludedPath("Echoed Days/2026/2026-12-03.md", "Echoed Days", "Legacy Daily Notes"), false);
    assert.equal(isHealthScanExcludedPath("Other/2026-12-03.md", "Echoed Days", "Legacy Daily Notes"), false);
    assert.equal(isHealthScanExcludedPath("Legacy Daily Notes/2026-12-03.md", "Echoed Days", ""), false);
    assert.equal(isHealthScanExcludedPath("Echoed Days/Sub/2026-12-03.md", "Echoed Days", "Echoed Days/Sub"), false);
  });
});

describe("health scan rules", () => {
  it("reports a completely healthy Vault", () => assert.deepEqual(analyze(snapshot([file("2026-09-20")])).issues, []));
  it("reports an empty Vault as healthy", () => assert.deepEqual(analyze(snapshot()).issues, []));
  it("treats a normal unconfirmed draft as healthy while still flagging duplicate dates", () => {
    const draftFile: ManagedFileSnapshot = {
      path: "Synthetic journal/2026/2026-09-21.md",
      basename: "2026-09-21",
      bodyHasContent: true,
      links: [],
      frontmatter: {
        echo_schema_version: 1,
        journal_draft: true,
        journal_date: "2026-09-21",
        created_at: "2026-09-21T08:00:00.000Z",
        updated_at: "2026-09-21T08:00:00.000Z",
        backfilled: false,
      },
    };
    assert.deepEqual(analyze(snapshot([draftFile])).issues, []);
    assert.ok(codes(snapshot([draftFile, file("2026-09-21", "Synthetic journal/duplicate.md")])).includes("DUPLICATE_JOURNAL_DATE"));
  });
  it("detects two formal journals on one date", () => assert.ok(codes(snapshot([file("2026-09-20"), file("2026-09-20", "Synthetic journal/duplicate.md")])).includes("DUPLICATE_JOURNAL_DATE")));
  it("detects a formal journal and record-only duplicate", () => assert.ok(codes(snapshot([file("2026-09-20"), file("2026-09-20", "Synthetic journal/record.md", { entry_type: "record-only" })])).includes("DUPLICATE_JOURNAL_DATE")));
  it("detects a missing schema", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { echo_schema_version: undefined })])).includes("MISSING_ENTRY_SCHEMA")));
  it("detects a future schema", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { echo_schema_version: 99 })])).includes("UNSUPPORTED_ENTRY_SCHEMA")));
  it("detects an invalid date", () => assert.ok(codes(snapshot([file("not-a-date", "Synthetic journal/not-a-date.md")])).includes("INVALID_JOURNAL_DATE")));
  it("detects an invalid entry type", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { entry_type: "private-value" })])).includes("INVALID_ENTRY_TYPE")));
  it("detects a journal date that conflicts with its rule-derived file name", () => assert.ok(codes(snapshot([file("2026-09-20", "Synthetic journal/2026-09-19.md")])).includes("JOURNAL_DATE_PATH_MISMATCH")));
  it("detects formal journal state in a record-only entry", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { entry_type: "record-only", mood_id: "happy" }, { bodyHasContent: true })])).includes("RECORD_ONLY_HAS_JOURNAL_STATE")));
  it("detects an invalid date-time field without exporting its value", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { created_at: "private-invalid-date" })])).includes("INVALID_FIELD_TYPE")));
  it("detects a habit in both states", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { habits_done: ["habit-reading"], habits_not_done: ["habit-reading"] })])).includes("HABIT_ID_IN_BOTH_STATES")));
  it("detects repeated check-in IDs", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { habits_done: ["habit-reading", "habit-reading"] })])).includes("DUPLICATE_CHECKIN_ID")));
  it("detects unknown habit IDs", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { habits_done: ["unknown-id"] })])).includes("UNKNOWN_HABIT_ID")));
  it("detects duplicate and empty habit definitions", () => {
    const current = settings([habit("same"), habit("same"), habit("")]);
    const result = codes(snapshot([], { settings: current, rawHabitDefinitions: current.habits }));
    assert.ok(result.includes("DUPLICATE_HABIT_ID")); assert.ok(result.includes("EMPTY_HABIT_ID"));
  });
  it("detects a habit label snapshot without a matching check-in", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, { habit_labels: ["habit-reading:Renamed"] })])).includes("UNMATCHED_HABIT_SNAPSHOT")));
  it("detects check-ins after archive", () => {
    const archived = habit("habit-reading", { status: "archived", archivedAt: "2026-09-10T12:00:00.000Z" });
    assert.ok(codes(snapshot([file("2026-09-20", undefined, { habits_done: ["habit-reading"] })], { settings: settings([archived]), rawHabitDefinitions: [archived] })).includes("CHECKIN_AFTER_ARCHIVE"));
  });
  it("detects a tracking origin after the earliest check-in", () => {
    const late = habit("habit-reading", { trackingOrigin: "2026-09-21" });
    assert.ok(codes(snapshot([file("2026-09-20", undefined, { habits_done: ["habit-reading"] })], { settings: settings([late]), rawHabitDefinitions: [late] })).includes("TRACKING_ORIGIN_AFTER_CHECKIN"));
  });
  it("does not mistake a valid ordinary-note link for a broken journal link", () => assert.ok(!codes(snapshot([file("2026-09-20", undefined, {}, { links: [{ key: "ordinary", state: "ordinary" }] })])).includes("BROKEN_JOURNAL_LINK")));
  it("detects a missing managed journal link", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, {}, { links: [{ key: "missing", state: "missing" }] })])).includes("BROKEN_JOURNAL_LINK")));
  it("accepts a resolved managed journal link", () => assert.ok(!codes(snapshot([file("2026-09-20", undefined, {}, { links: [{ key: "managed", state: "managed" }] })])).includes("BROKEN_JOURNAL_LINK")));
  it("detects an ambiguous managed journal link", () => assert.ok(codes(snapshot([file("2026-09-20", undefined, {}, { links: [{ key: "ambiguous", state: "ambiguous", candidatePaths: ["a.md", "b.md"] }] })])).includes("AMBIGUOUS_JOURNAL_LINK")));
  it("downgrades unavailable metadata to information", () => {
    const result = analyze(snapshot([file("2026-09-20", undefined, {}, { links: [{ key: "pending", state: "metadata-pending" }] })]));
    assert.equal(result.issues.find((item) => item.code === "METADATA_NOT_READY")?.severity, "info");
  });
  it("reports a damaged primary recovery while retaining a valid backup", () => {
    const valid: HealthRecoverySnapshot = { exists: true, valid: true, settings: settings() };
    const damaged: HealthRecoverySnapshot = { exists: true, valid: false, settings: null, errorCategory: "checksum" };
    const result = codes(snapshot([], { recoveryMain: damaged, recoveryBackup: valid }));
    assert.ok(result.includes("RECOVERY_CHECKSUM_FAILED")); assert.ok(result.includes("RECOVERY_PRIMARY_FAILED_BACKUP_VALID"));
  });
  it("detects settings and recovery habit mismatches", () => {
    const valid: HealthRecoverySnapshot = { exists: true, valid: true, settings: settings([habit("other")]) };
    assert.ok(codes(snapshot([], { recoveryMain: valid })).includes("SETTINGS_RECOVERY_MISMATCH"));
  });
  it("detects conflicting recovery copies and a stale effective copy", () => {
    const main: HealthRecoverySnapshot = { exists: true, valid: true, settings: settings(), updatedAt: "2026-09-20T00:00:00.000Z" };
    const backup: HealthRecoverySnapshot = { exists: true, valid: true, settings: settings([habit("other")]), updatedAt: "2026-09-19T00:00:00.000Z" };
    const result = codes(snapshot([], { recoveryMain: main, recoveryBackup: backup, settingsMtime: new Date("2026-09-21T00:00:00.000Z").getTime() }));
    assert.ok(result.includes("SETTINGS_RECOVERY_MISMATCH")); assert.ok(result.includes("RECOVERY_STALE"));
  });
  it("detects recoverable missing settings without rewriting it", () => {
    const valid: HealthRecoverySnapshot = { exists: true, valid: true, settings: settings() };
    assert.ok(codes(snapshot([], { settingsExists: false, recoveryMain: valid })).includes("SETTINGS_MISSING_RECOVERY_AVAILABLE"));
  });
  it("detects unrecoverable settings and onboarding mismatch", () => {
    const result = codes(snapshot([file("2026-09-20")], { settingsRecoverable: false, settings: settings(), rawHabitDefinitions: [], settingsExists: true }));
    assert.ok(result.includes("SETTINGS_UNRECOVERABLE"));
    const incomplete = settings(); incomplete.onboardingComplete = false;
    assert.ok(codes(snapshot([file("2026-09-20")], { settings: incomplete })).includes("ONBOARDING_STATE_MISMATCH"));
  });
  it("keeps a single file read failure without discarding the result", () => {
    const result = analyze(snapshot([file("2026-09-20", undefined, {}, { readErrorCategory: "access_error" }), file("2026-09-21")]));
    assert.equal(result.status, "completed"); assert.ok(result.issues.some((item) => item.code === "FILE_READ_FAILED"));
  });
  it("represents user cancellation without a health conclusion", () => assert.equal(canceledHealthResult("a", "b", 12).status, "canceled"));
  it("represents a sanitized scan failure without a stack or raw message", () => {
    const result = failedHealthResult("a", "b", "files", "access_error");
    assert.equal(result.status, "failed");
    assert.equal(result.issues[0]?.code, "SCAN_FAILED");
    assert.deepEqual(result.issues[0]?.flags, ["files", "access_error"]);
  });
  it("deduplicates the same path before reporting a duplicate date", () => {
    const same = file("2026-09-20");
    assert.ok(!codes(snapshot([same, { ...same }])).includes("DUPLICATE_JOURNAL_DATE"));
  });
  it("does not mutate scan input", () => {
    const input = snapshot([file("2026-09-20", undefined, { habits_done: ["habit-reading"] })]);
    const before = JSON.stringify(input); analyze(input); assert.equal(JSON.stringify(input), before);
  });
  it("analyzes thousands of synthetic records", () => {
    const files = Array.from({ length: 3000 }, (_, index) => {
      const date = new Date(Date.UTC(2010, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
      return file(date, `Synthetic journal/${date}.md`);
    });
    const started = performance.now();
    const result = analyze(snapshot(files));
    assert.equal(result.managedFileCount, 3000);
    assert.ok(performance.now() - started < 3000);
  });
  it("keeps the scanner source free of mutation, network, Node, and Electron APIs", () => {
    const source = readFileSync(new URL("../src/services/health-check-service.ts", import.meta.url), "utf8");
    for (const forbidden of ["vault.create(", "vault.modify(", "processFrontMatter(", "saveSettings(", "fetch(", "XMLHttpRequest", "electron", "node:"]) {
      assert.equal(source.includes(forbidden), false, forbidden);
    }
  });
});

describe("redacted diagnostics", () => {
  it("uses a collision-free report file name", () => {
    const occupied = new Set(["folder/echoed-days-diagnostic-20260921-120000.json"]);
    assert.equal(nextDiagnosticPath("folder", "20260921-120000", (path) => occupied.has(path)), "folder/echoed-days-diagnostic-20260921-120000-1.json");
  });
  it("removes every privacy sentinel from the full JSON string", () => {
    const sentinels = ["PRIVATE_BODY_SENTINEL", "SecretVault", "C:\\Users\\real-person", "/private/var/mobile/iphone", "Morning pages", "private-tag", "Visible link text", "Very happy", "sk-secret-api-key"];
    const result = analyze(snapshot([file("2026-09-20", `C:\\Users\\real-person\\SecretVault\\PRIVATE_BODY_SENTINEL.md`, {
      habits_done: ["Morning pages"], mood_label: "Very happy", tags: ["private-tag"],
    }, { links: [{ key: "Visible link text sk-secret-api-key", state: "missing" }] })]));
    const report = buildDiagnosticReport(result, {
      pluginVersion: "0.4.1-rc1", environment: { obsidianVersion: "1.13.7", platform: "ios" }, random: () => 0.25,
    });
    const serialized = JSON.stringify(report);
    for (const sentinel of sentinels) assert.equal(serialized.includes(sentinel), false, sentinel);
    assert.equal(serialized.includes("2026-09-20"), false);
  });
  it("renumbers the same objects across separate exports", () => {
    const base = analyze(snapshot([
      file("2026-09-20", "Synthetic journal/a.md", { habits_done: ["unknown-a"] }),
      file("2026-09-21", "Synthetic journal/b.md", { habits_done: ["unknown-b"] }),
      file("2026-09-22", "Synthetic journal/c.md", { habits_done: ["unknown-c"] }),
    ]));
    const sequence = (values: number[]) => { let index = 0; return () => values[index++ % values.length]!; };
    const one = buildDiagnosticReport(base, { pluginVersion: "x", environment: { obsidianVersion: "x", platform: "desktop" }, random: sequence([0.1, 0.2, 0.3]) });
    const two = buildDiagnosticReport(base, { pluginVersion: "x", environment: { obsidianVersion: "x", platform: "desktop" }, random: sequence([0.9, 0.8, 0.7]) });
    assert.notDeepEqual(one.issues, two.issues);
  });
});
