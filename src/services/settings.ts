import type { EchoJournalSettings, HabitDefinition, LanguagePreference, LocalDate } from "../domain/models";
import { formatLocalDate, isLocalDate } from "../domain/date";
import { defaultMoods, normalizeMoods } from "../domain/moods";
import { t } from "../i18n";
import { defaultAiEchoSettings, normalizeAiEchoSettings } from "../domain/ai-providers";
import { isHexColor } from "../domain/report-colors";

export const CURRENT_SETTINGS_SCHEMA_VERSION = 3 as const;

type UnknownRecord = Record<string, unknown>;

export interface SettingsMigrationResult {
  settings: EchoJournalSettings;
  sourceVersion: number;
  migrated: boolean;
  recoverable: boolean;
  issues: string[];
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function createDefaultSettings(): EchoJournalSettings { return {
  settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
  language: "system",
  onboardingComplete: false,
  journalFolder: t("product.name"),
  externalDailyNotesFolder: "",
  useYearFolders: true,
  calendarMoodDisplay: "color",
  allowSaveWithoutMood: false,
  dailyPromptEnabled: true,
  anniversaryEchoEnabled: true,
  superEchoEnabled: true,
  aiEcho: defaultAiEchoSettings(),
  moodAppearance: defaultMoods(),
  reportMoodPalette: "default",
  habitReportColors: {},
  summaryLength: 120,
  habits: [],
}; }

export const DEFAULT_SETTINGS: EchoJournalSettings = createDefaultSettings();

function inferredTrackingOrigin(raw: UnknownRecord): LocalDate | null {
  if (isLocalDate(raw.trackingOrigin)) return raw.trackingOrigin;
  if (isLocalDate(raw.activeFrom)) return raw.activeFrom;
  if (typeof raw.createdAt === "string") {
    const created = new Date(raw.createdAt);
    if (!Number.isNaN(created.getTime())) return formatLocalDate(created);
  }
  return null;
}

function migrateHabit(value: unknown, index: number, issues: string[]): HabitDefinition | null {
  if (!isRecord(value)) { issues.push(`habit[${index}] is not an object`); return null; }
  if (typeof value.habitId !== "string" || !value.habitId.trim()) { issues.push(`habit[${index}] has no stable id`); return null; }
  if (typeof value.label !== "string" || !value.label.trim()) { issues.push(`habit ${value.habitId} has no label`); return null; }
  if (typeof value.createdAt !== "string" || Number.isNaN(new Date(value.createdAt).getTime())) {
    issues.push(`habit ${value.habitId} has no valid createdAt`); return null;
  }
  const trackingOrigin = inferredTrackingOrigin(value);
  if (!trackingOrigin) { issues.push(`habit ${value.habitId} has no tracking origin`); return null; }
  const status = value.status === "archived" ? "archived" : "active";
  const archivedAt = typeof value.archivedAt === "string" && !Number.isNaN(new Date(value.archivedAt).getTime())
    ? value.archivedAt : null;
  if (status === "archived" && !archivedAt) { issues.push(`habit ${value.habitId} has no valid archive date`); return null; }
  const miniGoal = typeof value.miniGoal === "string" && value.miniGoal.trim() ? value.miniGoal.trim().slice(0, 80) : undefined;
  const anchor = typeof value.anchor === "string" && value.anchor.trim() ? value.anchor.trim().slice(0, 120) : undefined;
  return {
    habitId: value.habitId,
    label: value.label.trim(),
    ...(miniGoal ? { miniGoal } : {}),
    ...(anchor ? { anchor } : {}),
    createdAt: value.createdAt,
    trackingOrigin,
    status,
    archivedAt,
    order: typeof value.order === "number" && Number.isFinite(value.order) ? value.order : index,
  };
}

function migrateV0ToV1(raw: UnknownRecord): UnknownRecord {
  const inferredComplete = typeof raw.onboardingComplete === "boolean"
    ? raw.onboardingComplete
    : (typeof raw.journalFolder === "string" && raw.journalFolder.trim().length > 0)
      || (Array.isArray(raw.habits) && raw.habits.length > 0);
  return { ...raw, settingsSchemaVersion: 1, onboardingComplete: inferredComplete };
}

function migrateV1ToV2(raw: UnknownRecord, issues: string[]): UnknownRecord {
  const habits = Array.isArray(raw.habits)
    ? raw.habits.map((habit, index) => migrateHabit(habit, index, issues)).filter((habit): habit is HabitDefinition => habit !== null)
    : [];
  const migrated: UnknownRecord = { ...raw, settingsSchemaVersion: 2, habits };
  delete migrated.habitsEnabled;
  delete migrated.habitMasterPeriods;
  return migrated;
}

function migrateV2ToV3(raw: UnknownRecord): UnknownRecord {
  return { ...raw, settingsSchemaVersion: 3, reportMoodPalette: "default", habitReportColors: {} };
}

function normalizeExternalFolder(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed.includes("..") || value.trim().startsWith("/")) return "";
  return trimmed;
}

function normalizeCurrent(raw: UnknownRecord, issues: string[]): EchoJournalSettings {
  const defaults = createDefaultSettings();
  const calendar = typeof raw.calendarMoodDisplay === "string" && ["none", "color", "icon"].includes(raw.calendarMoodDisplay)
    ? raw.calendarMoodDisplay as EchoJournalSettings["calendarMoodDisplay"]
    : defaults.calendarMoodDisplay;
  const summaryLength = Number.isInteger(raw.summaryLength) && Number(raw.summaryLength) >= 40 && Number(raw.summaryLength) <= 300
    ? Number(raw.summaryLength) : defaults.summaryLength;
  const language: LanguagePreference = raw.language === "en" || raw.language === "zh-CN" || raw.language === "system"
    ? raw.language : "system";
  const migratedHabits = Array.isArray(raw.habits)
    ? raw.habits.map((habit, index) => migrateHabit(habit, index, issues)).filter((habit): habit is HabitDefinition => habit !== null)
    : [];
  const ids = new Set<string>();
  for (const habit of migratedHabits) {
    if (ids.has(habit.habitId)) issues.push(`duplicate habit id ${habit.habitId}`);
    ids.add(habit.habitId);
  }
  const safeUnknown = { ...raw };
  delete safeUnknown.habitsEnabled;
  delete safeUnknown.habitMasterPeriods;
  const reportMoodPalette = raw.reportMoodPalette === "mood" ? "mood" : "default";
  const habitReportColors: Record<string, string> = {};
  if (isRecord(raw.habitReportColors)) {
    for (const [id, color] of Object.entries(raw.habitReportColors)) {
      if (id.length > 0 && isHexColor(color)) habitReportColors[id] = color;
    }
  }
  return {
    ...safeUnknown,
    settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
    language,
    onboardingComplete: raw.onboardingComplete === true,
    journalFolder: typeof raw.journalFolder === "string" && raw.journalFolder.trim() ? raw.journalFolder.trim() : defaults.journalFolder,
    externalDailyNotesFolder: normalizeExternalFolder(raw.externalDailyNotesFolder),
    reviewSaveFolder: normalizeExternalFolder(raw.reviewSaveFolder),
    useYearFolders: raw.useYearFolders !== false,
    calendarMoodDisplay: calendar,
    allowSaveWithoutMood: raw.allowSaveWithoutMood === true,
    dailyPromptEnabled: raw.dailyPromptEnabled !== false,
    anniversaryEchoEnabled: raw.anniversaryEchoEnabled !== false,
    superEchoEnabled: raw.superEchoEnabled !== false,
    aiEcho: normalizeAiEchoSettings(raw.aiEcho),
    moodAppearance: normalizeMoods(raw.moodAppearance),
    reportMoodPalette,
    habitReportColors,
    summaryLength,
    habits: migratedHabits,
  };
}

export function migrateSettings(value: unknown): SettingsMigrationResult {
  const issues: string[] = [];
  const supplied = isRecord(value);
  let raw: UnknownRecord = supplied ? { ...value } : {};
  const rawVersion = typeof raw.settingsSchemaVersion === "number" && Number.isInteger(raw.settingsSchemaVersion)
    ? raw.settingsSchemaVersion : 0;
  const sourceVersion = Math.max(0, rawVersion);
  if (sourceVersion > CURRENT_SETTINGS_SCHEMA_VERSION) issues.push(`unsupported settings schema ${sourceVersion}`);
  if (sourceVersion < 1) raw = migrateV0ToV1(raw);
  if (Number(raw.settingsSchemaVersion) < 2) raw = migrateV1ToV2(raw, issues);
  if (Number(raw.settingsSchemaVersion) < 3) raw = migrateV2ToV3(raw);
  const settings = normalizeCurrent(raw, issues);
  const hadCriticalShape = supplied && (
    typeof value.onboardingComplete === "boolean"
    || typeof value.journalFolder === "string"
    || (Array.isArray(value.habits) && value.habits.length > 0)
  );
  return {
    settings,
    sourceVersion,
    migrated: supplied && sourceVersion !== CURRENT_SETTINGS_SCHEMA_VERSION,
    recoverable: hadCriticalShape && issues.length === 0 && sourceVersion <= CURRENT_SETTINGS_SCHEMA_VERSION,
    issues,
  };
}

export function loadSettings(value: unknown): EchoJournalSettings {
  return migrateSettings(value).settings;
}
