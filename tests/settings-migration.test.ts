import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { migrateSettings } from "../src/services/settings";
import { buildRecoveryDocument, RECOVERY_BACKUP_PATH, RECOVERY_PATH, RecoveryService, verifyRecoveryDocument } from "../src/services/recovery-service";

const legacy = {
  settingsSchemaVersion: 1,
  onboardingComplete: true,
  journalFolder: "回响日记",
  habitsEnabled: false,
  habitMasterPeriods: [{ start: "2026-09-01", end: "2026-09-02" }],
  habits: [
    { habitId: "stable-reading", label: "阅读", createdAt: "2026-09-01T04:00:00.000Z", activeFrom: "2026-09-01", status: "paused", activePeriods: [{ start: "2026-09-01" }], archivedAt: null, order: 0 },
    { habitId: "stable-walk", label: "散步", createdAt: "2026-09-02T04:00:00.000Z", activeFrom: "2026-09-02", status: "archived", activePeriods: [{ start: "2026-09-02", end: "2026-09-05" }], archivedAt: "2026-09-05T04:00:00.000Z", order: 1 },
  ],
};

describe("settings migration", () => {
  it("migrates paused and archived habits without changing stable IDs", () => {
    const result = migrateSettings(legacy);
    assert.equal(result.recoverable, true);
    assert.equal(result.settings.settingsSchemaVersion, 3);
    assert.equal(result.settings.reportMoodPalette, "default");
    assert.deepEqual(result.settings.habitReportColors, {});
    assert.deepEqual(result.settings.habits.map((habit) => [habit.habitId, habit.status, habit.trackingOrigin]), [
      ["stable-reading", "active", "2026-09-01"], ["stable-walk", "archived", "2026-09-02"],
    ]);
    assert.equal("habitMasterPeriods" in result.settings, false);
    assert.equal("habitsEnabled" in result.settings, false);
  });
  it("is idempotent when run repeatedly", () => {
    const once = migrateSettings(legacy).settings;
    const twice = migrateSettings(once).settings;
    assert.deepEqual(twice, once);
  });
  it("does not reset an explicit completed onboarding state", () => {
    assert.equal(migrateSettings({ ...legacy, settingsSchemaVersion: undefined }).settings.onboardingComplete, true);
    assert.equal(migrateSettings({ language: "en" }).settings.onboardingComplete, false);
  });
  it("migrates 0.4.1 report settings without changing IDs or onboarding state", () => {
    const v2 = migrateSettings(legacy).settings;
    const older = { ...v2, settingsSchemaVersion: 2, reportMoodPalette: undefined, habitReportColors: undefined };
    const migrated = migrateSettings(older);
    assert.equal(migrated.settings.settingsSchemaVersion, 3);
    assert.equal(migrated.settings.onboardingComplete, true);
    assert.deepEqual(migrated.settings.habits.map((item) => item.habitId), ["stable-reading", "stable-walk"]);
    assert.equal(migrated.settings.reportMoodPalette, "default");
  });
  it("preserves report colors across repeated loads and habit lifecycle changes", () => {
    const upgraded = migrateSettings({ ...legacy, settingsSchemaVersion: 2 }).settings;
    upgraded.reportMoodPalette = "mood";
    upgraded.habitReportColors["stable-reading"] = "#123456";
    upgraded.habits[0]!.label = "深度阅读";
    upgraded.habits[0]!.order = 9;
    upgraded.habits[0]!.status = "archived";
    upgraded.habits[0]!.archivedAt = "2026-09-20T04:00:00.000Z";
    const reloaded = migrateSettings(upgraded).settings;
    assert.equal(reloaded.reportMoodPalette, "mood");
    assert.equal(reloaded.habitReportColors["stable-reading"], "#123456");
    assert.equal(reloaded.habits[0]!.habitId, "stable-reading");
  });
  it("rejects duplicate or missing stable IDs instead of manufacturing replacements", () => {
    const duplicate = { ...legacy, habits: [legacy.habits[0], { ...legacy.habits[0] }] };
    assert.equal(migrateSettings(duplicate).recoverable, false);
    const missing = { ...legacy, habits: [{ ...legacy.habits[0], habitId: undefined }] };
    assert.equal(migrateSettings(missing).recoverable, false);
  });
});

describe("Vault recovery format", () => {
  it("round-trips valid settings and detects corruption", () => {
    const settings = migrateSettings(legacy).settings;
    const document = buildRecoveryDocument(settings, new Date("2026-09-18T04:00:00.000Z"));
    const verified = verifyRecoveryDocument(document);
    assert.equal(verified.valid, true);
    assert.deepEqual(verified.settings?.habits.map((habit) => habit.habitId), ["stable-reading", "stable-walk"]);
    assert.equal(verified.settings?.reportMoodPalette, "default");
    assert.deepEqual(verified.settings?.habitReportColors, {});
    assert.equal("recoveryFormatVersion" in (verified.settings as unknown as Record<string, unknown>), false);
    assert.equal("pluginId" in (verified.settings as unknown as Record<string, unknown>), false);
    assert.equal("updatedAt" in (verified.settings as unknown as Record<string, unknown>), false);
    assert.equal(verifyRecoveryDocument({ ...document, journalFolder: "tampered" }).valid, false);
  });
  it("falls back to the last valid legacy backup when the main copy is corrupt and never writes", async () => {
    const settings = migrateSettings(legacy).settings;
    const validDocument = `${JSON.stringify(buildRecoveryDocument(settings, new Date("2026-09-18T04:00:00.000Z")), null, 2)}\n`;
    const files = new Map<string, string>([
      [RECOVERY_PATH, "{broken"],
      [RECOVERY_BACKUP_PATH, validDocument],
    ]);
    const adapter = {
      exists: async (path: string) => files.has(path),
      read: async (path: string) => { const value = files.get(path); if (value === undefined) throw new Error("missing"); return value; },
    };
    const service = new RecoveryService({ vault: { adapter } } as never);
    assert.equal("save" in service, false);
    const recovered = await service.load();
    assert.equal(recovered.source, "backup");
    assert.deepEqual(recovered.settings?.habits.map((habit) => habit.habitId), ["stable-reading", "stable-walk"]);
    assert.ok(recovered.issues.some((issue) => issue.includes(RECOVERY_PATH)));
  });
});
