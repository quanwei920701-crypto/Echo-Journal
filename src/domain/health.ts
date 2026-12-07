import type { EchoJournalSettings, HabitDefinition, LocalDate } from "./models";
import { isLocalDate } from "./date";
import { validateExternalDailyNotesFolder } from "./external-daily-notes";

export const HEALTH_ISSUE_CODES = [
  "DUPLICATE_JOURNAL_DATE",
  "MISSING_ENTRY_SCHEMA",
  "UNSUPPORTED_ENTRY_SCHEMA",
  "MISSING_JOURNAL_MARKER",
  "INVALID_JOURNAL_DATE",
  "JOURNAL_DATE_PATH_MISMATCH",
  "INVALID_ENTRY_TYPE",
  "INVALID_FIELD_TYPE",
  "HABIT_ID_IN_BOTH_STATES",
  "RECORD_ONLY_HAS_JOURNAL_STATE",
  "UNKNOWN_HABIT_ID",
  "EMPTY_HABIT_ID",
  "DUPLICATE_HABIT_ID",
  "DUPLICATE_CHECKIN_ID",
  "CHECKIN_AFTER_ARCHIVE",
  "TRACKING_ORIGIN_AFTER_CHECKIN",
  "UNMATCHED_HABIT_SNAPSHOT",
  "BROKEN_JOURNAL_LINK",
  "AMBIGUOUS_JOURNAL_LINK",
  "METADATA_NOT_READY",
  "RECOVERY_CHECKSUM_FAILED",
  "SETTINGS_UNRECOVERABLE",
  "SETTINGS_RECOVERY_MISMATCH",
  "SETTINGS_MISSING_RECOVERY_AVAILABLE",
  "RECOVERY_PRIMARY_FAILED_BACKUP_VALID",
  "ONBOARDING_STATE_MISMATCH",
  "RECOVERY_STALE",
  "FILE_READ_FAILED",
  "SCAN_FAILED",
] as const;

export type HealthIssueCode = (typeof HEALTH_ISSUE_CODES)[number];
export type HealthSeverity = "info" | "warning" | "error" | "blocked" | "scan_failed";
export type HealthScanStatus = "completed" | "canceled" | "failed";
export type HealthScanStage = "settings" | "recovery" | "files" | "links" | "analysis";

export interface HealthIssue {
  id: string;
  code: HealthIssueCode;
  severity: HealthSeverity;
  objectCount: number;
  paths?: string[];
  dates?: LocalDate[];
  habitIds?: string[];
  linkKeys?: string[];
  entryTypes?: string[];
  candidates?: Array<{ path: string; entryType: string; hasBody: boolean; hasMood: boolean; hasHabits: boolean }>;
  field?: { category: string; expectedType: string; actualType: string; missing: boolean };
  flags?: string[];
  exportable: boolean;
}

export interface HealthLinkSnapshot {
  key: string;
  state: "managed" | "ordinary" | "missing" | "ambiguous" | "metadata-pending";
  candidatePaths?: string[];
}

export interface ManagedFileSnapshot {
  path: string;
  basename: string;
  frontmatter: Record<string, unknown>;
  bodyHasContent: boolean;
  links: HealthLinkSnapshot[];
  readErrorCategory?: string;
}

export interface HealthRecoverySnapshot {
  exists: boolean;
  valid: boolean;
  settings: EchoJournalSettings | null;
  errorCategory?: string;
  updatedAt?: string;
}

export interface HealthScanSnapshot {
  settingsExists: boolean;
  settingsMtime?: number;
  settingsRecoverable: boolean;
  settings: EchoJournalSettings;
  rawHabitDefinitions: unknown[];
  recoveryMain: HealthRecoverySnapshot;
  recoveryBackup: HealthRecoverySnapshot;
  files: ManagedFileSnapshot[];
}

export interface HealthScanResult {
  status: HealthScanStatus;
  startedAt: string;
  completedAt: string;
  managedFileCount: number;
  recordOnlyCount: number;
  checkedFileCount: number;
  issues: HealthIssue[];
  issueCounts: Record<HealthSeverity, number>;
  settingsSchemaVersion: number;
  entrySchemaVersions: number[];
  recoveryFormatVersion: number;
  failedStage?: HealthScanStage;
  errorCategory?: string;
}

export function isManagedCandidate(pathInFolder: boolean, basename: string, raw: Record<string, unknown>): boolean {
  const hasStableField = raw.journal !== undefined || raw.echo_schema_version !== undefined
    || raw.entry_type !== undefined || raw.journal_date !== undefined || raw.journal_draft !== undefined;
  return hasStableField || (pathInFolder && /^\d{4}-\d{2}-\d{2}$/.test(basename));
}

function cleanRelativePath(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/$/, "");
}

export function isHealthScanExcludedPath(
  path: string,
  journalFolder: string,
  externalDailyNotesFolder?: string,
): boolean {
  const normalizedPath = cleanRelativePath(path);
  const managedFolder = cleanRelativePath(journalFolder);
  if (normalizedPath === managedFolder || normalizedPath.startsWith(`${managedFolder}/`)) return false;
  if (!externalDailyNotesFolder?.trim()) return false;
  const externalCheck = validateExternalDailyNotesFolder(externalDailyNotesFolder, managedFolder);
  if (!externalCheck.ok || !externalCheck.normalized) return false;
  return normalizedPath === externalCheck.normalized || normalizedPath.startsWith(`${externalCheck.normalized}/`);
}

const ISSUE_SEVERITY: Record<HealthIssueCode, HealthSeverity> = {
  DUPLICATE_JOURNAL_DATE: "error",
  MISSING_ENTRY_SCHEMA: "warning",
  UNSUPPORTED_ENTRY_SCHEMA: "error",
  MISSING_JOURNAL_MARKER: "error",
  INVALID_JOURNAL_DATE: "error",
  JOURNAL_DATE_PATH_MISMATCH: "warning",
  INVALID_ENTRY_TYPE: "error",
  INVALID_FIELD_TYPE: "error",
  HABIT_ID_IN_BOTH_STATES: "error",
  RECORD_ONLY_HAS_JOURNAL_STATE: "warning",
  UNKNOWN_HABIT_ID: "warning",
  EMPTY_HABIT_ID: "error",
  DUPLICATE_HABIT_ID: "error",
  DUPLICATE_CHECKIN_ID: "warning",
  CHECKIN_AFTER_ARCHIVE: "warning",
  TRACKING_ORIGIN_AFTER_CHECKIN: "warning",
  UNMATCHED_HABIT_SNAPSHOT: "info",
  BROKEN_JOURNAL_LINK: "warning",
  AMBIGUOUS_JOURNAL_LINK: "warning",
  METADATA_NOT_READY: "info",
  RECOVERY_CHECKSUM_FAILED: "error",
  SETTINGS_UNRECOVERABLE: "blocked",
  SETTINGS_RECOVERY_MISMATCH: "warning",
  SETTINGS_MISSING_RECOVERY_AVAILABLE: "info",
  RECOVERY_PRIMARY_FAILED_BACKUP_VALID: "warning",
  ONBOARDING_STATE_MISMATCH: "warning",
  RECOVERY_STALE: "info",
  FILE_READ_FAILED: "warning",
  SCAN_FAILED: "scan_failed",
};

function actualType(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

function issue(code: HealthIssueCode, details: Omit<HealthIssue, "id" | "code" | "severity" | "exportable">): HealthIssue {
  return { id: "", code, severity: ISSUE_SEVERITY[code], exportable: code !== "METADATA_NOT_READY", ...details };
}

function habitIdsFromRaw(raw: unknown[]): string[] {
  return raw.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const id = (value as Record<string, unknown>).habitId;
    return typeof id === "string" ? [id] : [];
  });
}

function validateHabitDefinitions(raw: unknown[], sourceFlag: string): HealthIssue[] {
  const issues: HealthIssue[] = [];
  const ids = habitIdsFromRaw(raw);
  const empty = ids.filter((id) => !id.trim());
  if (empty.length) issues.push(issue("EMPTY_HABIT_ID", { objectCount: empty.length, habitIds: empty, flags: [sourceFlag] }));
  const duplicates = [...new Set(ids.filter((id, index) => id && ids.indexOf(id) !== index))];
  if (duplicates.length) issues.push(issue("DUPLICATE_HABIT_ID", { objectCount: duplicates.length, habitIds: duplicates, flags: [sourceFlag] }));
  return issues;
}

function sameSet(left: string[], right: string[]): boolean {
  return [...new Set(left)].sort().join("\u0000") === [...new Set(right)].sort().join("\u0000");
}

function recoveryHabitIds(snapshot: HealthRecoverySnapshot): string[] {
  return snapshot.valid && snapshot.settings ? snapshot.settings.habits.map((habit) => habit.habitId) : [];
}

function archiveDate(habit: HabitDefinition): LocalDate | null {
  if (habit.status !== "archived" || !habit.archivedAt) return null;
  return habit.archivedAt.slice(0, 10);
}

function finalizeIssues(issues: HealthIssue[]): HealthIssue[] {
  return issues
    .sort((left, right) => {
      const rank: Record<HealthSeverity, number> = { scan_failed: 0, blocked: 1, error: 2, warning: 3, info: 4 };
      return rank[left.severity] - rank[right.severity] || left.code.localeCompare(right.code)
        || (left.paths?.[0] ?? "").localeCompare(right.paths?.[0] ?? "");
    })
    .map((item, index) => ({ ...item, id: `${item.code}-${String(index + 1).padStart(3, "0")}` }));
}

export function analyzeHealthSnapshot(snapshot: HealthScanSnapshot, startedAt: string, completedAt: string): HealthScanResult {
  const issues: HealthIssue[] = [];
  issues.push(...validateHabitDefinitions(snapshot.rawHabitDefinitions, "settings"));
  if (!snapshot.settingsRecoverable && snapshot.settingsExists) {
    issues.push(issue("SETTINGS_UNRECOVERABLE", { objectCount: 1, flags: ["settings"] }));
  }
  if (!snapshot.settingsExists && (snapshot.recoveryMain.valid || snapshot.recoveryBackup.valid)) {
    issues.push(issue("SETTINGS_MISSING_RECOVERY_AVAILABLE", { objectCount: 1, flags: [snapshot.recoveryMain.valid ? "main" : "backup"] }));
  }
  if (snapshot.recoveryMain.exists && !snapshot.recoveryMain.valid) {
    issues.push(issue("RECOVERY_CHECKSUM_FAILED", { objectCount: 1, flags: ["main", snapshot.recoveryMain.errorCategory ?? "invalid"] }));
    if (snapshot.recoveryBackup.valid) issues.push(issue("RECOVERY_PRIMARY_FAILED_BACKUP_VALID", { objectCount: 2, flags: ["main", "backup"] }));
  }
  if (snapshot.recoveryBackup.exists && !snapshot.recoveryBackup.valid) {
    issues.push(issue("RECOVERY_CHECKSUM_FAILED", { objectCount: 1, flags: ["backup", snapshot.recoveryBackup.errorCategory ?? "invalid"] }));
  }

  const effectiveRecovery = snapshot.recoveryMain.valid ? snapshot.recoveryMain : snapshot.recoveryBackup;
  if (effectiveRecovery.valid && effectiveRecovery.settings) {
    const settingsIds = snapshot.settings.habits.map((habit) => habit.habitId);
    const recoveryIds = recoveryHabitIds(effectiveRecovery);
    const mismatchFlags: string[] = [];
    if (!sameSet(settingsIds, recoveryIds)) mismatchFlags.push("habit_ids");
    if (snapshot.settings.settingsSchemaVersion !== effectiveRecovery.settings.settingsSchemaVersion) mismatchFlags.push("schema");
    if (snapshot.settings.journalFolder !== effectiveRecovery.settings.journalFolder) mismatchFlags.push("journal_folder");
    if (mismatchFlags.length) issues.push(issue("SETTINGS_RECOVERY_MISMATCH", {
      objectCount: mismatchFlags.length, habitIds: [...new Set([...settingsIds, ...recoveryIds])], flags: mismatchFlags,
    }));
  }
  if (snapshot.recoveryMain.valid && snapshot.recoveryMain.settings && snapshot.recoveryBackup.valid && snapshot.recoveryBackup.settings) {
    const main = snapshot.recoveryMain.settings;
    const backup = snapshot.recoveryBackup.settings;
    if (!sameSet(main.habits.map((habit) => habit.habitId), backup.habits.map((habit) => habit.habitId))
      || main.journalFolder !== backup.journalFolder || main.settingsSchemaVersion !== backup.settingsSchemaVersion) {
      issues.push(issue("SETTINGS_RECOVERY_MISMATCH", { objectCount: 2, flags: ["recovery_copies"] }));
    }
  }
  if (snapshot.settingsMtime && effectiveRecovery.valid && effectiveRecovery.updatedAt) {
    const recoveryTime = new Date(effectiveRecovery.updatedAt).getTime();
    if (Number.isFinite(recoveryTime) && recoveryTime + 5000 < snapshot.settingsMtime) {
      issues.push(issue("RECOVERY_STALE", { objectCount: 1, flags: ["recovery_older_than_settings"] }));
    }
  }

  const currentHabitIds = snapshot.settings.habits.map((habit) => habit.habitId);
  const knownHabitIds = new Set([...currentHabitIds, ...recoveryHabitIds(snapshot.recoveryMain), ...recoveryHabitIds(snapshot.recoveryBackup)]);
  const habitById = new Map(snapshot.settings.habits.map((habit) => [habit.habitId, habit]));
  const earliestCheckIn = new Map<string, LocalDate>();
  const pathsByDate = new Map<LocalDate, Array<{ path: string; entryType: string; hasBody: boolean; hasMood: boolean; hasHabits: boolean }>>();
  const schemaVersions = new Set<number>();
  let recordOnlyCount = 0;

  for (const file of snapshot.files) {
    if (file.readErrorCategory) {
      issues.push(issue("FILE_READ_FAILED", { objectCount: 1, paths: [file.path], flags: [file.readErrorCategory] }));
      continue;
    }
    const raw = file.frontmatter;
    const schema = raw.echo_schema_version;
    if (schema === undefined) issues.push(issue("MISSING_ENTRY_SCHEMA", {
      objectCount: 1, paths: [file.path], field: { category: "entry_schema", expectedType: "number", actualType: "undefined", missing: true },
    }));
    else if (typeof schema !== "number" || schema !== 1) issues.push(issue("UNSUPPORTED_ENTRY_SCHEMA", {
      objectCount: 1, paths: [file.path], field: { category: "entry_schema", expectedType: "supported_number", actualType: actualType(schema), missing: false }, flags: [typeof schema === "number" && schema > 1 ? "future" : "unsupported"],
    }));
    if (typeof schema === "number") schemaVersions.add(schema);
    const isUnconfirmedDraft = raw.journal_draft === true && raw.journal === undefined && raw.entry_type === undefined;
    if (!isUnconfirmedDraft && raw.journal !== "echo-journal") issues.push(issue("MISSING_JOURNAL_MARKER", {
      objectCount: 1, paths: [file.path], field: { category: "journal_marker", expectedType: "echo-journal", actualType: actualType(raw.journal), missing: raw.journal === undefined },
    }));

    const date = raw.journal_date;
    if (!isLocalDate(date)) {
      issues.push(issue("INVALID_JOURNAL_DATE", {
        objectCount: 1, paths: [file.path], field: { category: "journal_date", expectedType: "local_date", actualType: actualType(date), missing: date === undefined },
      }));
    } else {
      const inferred = /^\d{4}-\d{2}-\d{2}$/.test(file.basename) ? file.basename : null;
      if (inferred && inferred !== date) issues.push(issue("JOURNAL_DATE_PATH_MISMATCH", { objectCount: 1, paths: [file.path], dates: [date], flags: ["filename_rule"] }));
      const entryType = isUnconfirmedDraft
        ? "draft"
        : typeof raw.entry_type === "string" ? raw.entry_type : actualType(raw.entry_type);
      const group = pathsByDate.get(date) ?? [];
      group.push({
        path: file.path,
        entryType,
        hasBody: file.bodyHasContent,
        hasMood: raw.mood_id !== undefined || raw.mood_label !== undefined,
        hasHabits: (stringArray(raw.habits_done)?.length ?? 0) > 0 || (stringArray(raw.habits_not_done)?.length ?? 0) > 0,
      });
      pathsByDate.set(date, group);
    }

    if (!isUnconfirmedDraft && raw.entry_type !== "journal" && raw.entry_type !== "record-only") issues.push(issue("INVALID_ENTRY_TYPE", {
      objectCount: 1, paths: [file.path], field: { category: "entry_type", expectedType: "journal_or_record_only", actualType: actualType(raw.entry_type), missing: raw.entry_type === undefined },
    }));
    if (raw.entry_type === "record-only") {
      recordOnlyCount += 1;
      const formalFlags = [raw.mood_id !== undefined && "mood", raw.mood_label !== undefined && "mood_label", file.bodyHasContent && "body"].filter((value): value is string => Boolean(value));
      if (formalFlags.length) issues.push(issue("RECORD_ONLY_HAS_JOURNAL_STATE", { objectCount: formalFlags.length, paths: [file.path], dates: isLocalDate(date) ? [date] : undefined, flags: formalFlags }));
    }

    for (const [fieldName, value] of [["habits_done", raw.habits_done], ["habits_not_done", raw.habits_not_done], ["habit_labels", raw.habit_labels], ["tags", raw.tags]] as const) {
      if (value !== undefined && stringArray(value) === null) issues.push(issue("INVALID_FIELD_TYPE", {
        objectCount: 1, paths: [file.path], field: { category: fieldName, expectedType: "string_array", actualType: actualType(value), missing: false },
      }));
    }
    for (const [fieldName, value] of [["created_at", raw.created_at], ["updated_at", raw.updated_at], ["mood_recorded_at", raw.mood_recorded_at], ["habits_recorded_at", raw.habits_recorded_at]] as const) {
      if (value !== undefined && (typeof value !== "string" || Number.isNaN(new Date(value).getTime()))) issues.push(issue("INVALID_FIELD_TYPE", {
        objectCount: 1, paths: [file.path], field: { category: fieldName, expectedType: "iso_datetime", actualType: typeof value === "string" ? "invalid_date_string" : actualType(value), missing: false },
      }));
    }
    if (raw.backfilled !== undefined && typeof raw.backfilled !== "boolean") issues.push(issue("INVALID_FIELD_TYPE", {
      objectCount: 1, paths: [file.path], field: { category: "backfilled", expectedType: "boolean", actualType: actualType(raw.backfilled), missing: false },
    }));

    const done = stringArray(raw.habits_done) ?? [];
    const notDone = stringArray(raw.habits_not_done) ?? [];
    const both = [...new Set(done.filter((id) => notDone.includes(id)))];
    if (both.length) issues.push(issue("HABIT_ID_IN_BOTH_STATES", { objectCount: both.length, paths: [file.path], dates: isLocalDate(date) ? [date] : undefined, habitIds: both }));
    const duplicateIds = [...new Set([...done, ...notDone].filter((id, index, all) => all.indexOf(id) !== index && !both.includes(id)))];
    if (duplicateIds.length) issues.push(issue("DUPLICATE_CHECKIN_ID", { objectCount: duplicateIds.length, paths: [file.path], habitIds: duplicateIds }));
    const unknown = [...new Set([...done, ...notDone].filter((id) => !knownHabitIds.has(id)))];
    if (unknown.length) issues.push(issue("UNKNOWN_HABIT_ID", { objectCount: unknown.length, paths: [file.path], dates: isLocalDate(date) ? [date] : undefined, habitIds: unknown }));
    if (isLocalDate(date)) {
      for (const id of [...new Set([...done, ...notDone])]) {
        const earliest = earliestCheckIn.get(id);
        if (!earliest || date < earliest) earliestCheckIn.set(id, date);
        const archived = habitById.get(id);
        const boundary = archived ? archiveDate(archived) : null;
        if (boundary && date > boundary) issues.push(issue("CHECKIN_AFTER_ARCHIVE", { objectCount: 1, paths: [file.path], dates: [date], habitIds: [id] }));
      }
    }
    const labels = stringArray(raw.habit_labels) ?? [];
    const labelIds = labels.map((label) => label.split(":", 1)[0] ?? "").filter(Boolean);
    const unmatched = [...new Set(labelIds.filter((id) => !done.includes(id) && !notDone.includes(id)))];
    if (unmatched.length) issues.push(issue("UNMATCHED_HABIT_SNAPSHOT", { objectCount: unmatched.length, paths: [file.path], habitIds: unmatched }));

    for (const link of file.links) {
      if (link.state === "metadata-pending") issues.push(issue("METADATA_NOT_READY", { objectCount: 1, paths: [file.path], linkKeys: [link.key] }));
      else if (link.state === "missing") issues.push(issue("BROKEN_JOURNAL_LINK", { objectCount: 1, paths: [file.path], linkKeys: [link.key] }));
      else if (link.state === "ambiguous") issues.push(issue("AMBIGUOUS_JOURNAL_LINK", { objectCount: link.candidatePaths?.length ?? 2, paths: [file.path, ...(link.candidatePaths ?? [])], linkKeys: [link.key] }));
    }
  }

  for (const [date, candidates] of pathsByDate) {
    const unique = [...new Map(candidates.map((candidate) => [candidate.path, candidate])).values()];
    if (unique.length > 1) issues.push(issue("DUPLICATE_JOURNAL_DATE", {
      objectCount: unique.length, dates: [date], paths: unique.map((candidate) => candidate.path), entryTypes: unique.map((candidate) => candidate.entryType),
      candidates: unique, flags: ["no_auto_merge_or_delete"],
    }));
  }
  for (const habit of snapshot.settings.habits) {
    const earliest = earliestCheckIn.get(habit.habitId);
    if (earliest && habit.trackingOrigin > earliest) issues.push(issue("TRACKING_ORIGIN_AFTER_CHECKIN", { objectCount: 1, dates: [earliest], habitIds: [habit.habitId] }));
  }
  if (!snapshot.settings.onboardingComplete && snapshot.files.length > 0) issues.push(issue("ONBOARDING_STATE_MISMATCH", { objectCount: snapshot.files.length, flags: ["managed_files_present"] }));

  const finalized = finalizeIssues(issues);
  const counts: Record<HealthSeverity, number> = { info: 0, warning: 0, error: 0, blocked: 0, scan_failed: 0 };
  for (const item of finalized) counts[item.severity] += 1;
  return {
    status: "completed", startedAt, completedAt, managedFileCount: snapshot.files.length, recordOnlyCount,
    checkedFileCount: snapshot.files.length, issues: finalized, issueCounts: counts,
    settingsSchemaVersion: snapshot.settings.settingsSchemaVersion,
    entrySchemaVersions: [...schemaVersions].sort((a, b) => a - b), recoveryFormatVersion: 1,
  };
}

export function canceledHealthResult(startedAt: string, completedAt: string, checkedFileCount: number): HealthScanResult {
  return {
    status: "canceled", startedAt, completedAt, managedFileCount: 0, recordOnlyCount: 0, checkedFileCount,
    issues: [], issueCounts: { info: 0, warning: 0, error: 0, blocked: 0, scan_failed: 0 },
    settingsSchemaVersion: 0, entrySchemaVersions: [], recoveryFormatVersion: 1,
  };
}

export function failedHealthResult(startedAt: string, completedAt: string, stage: HealthScanStage, errorCategory: string): HealthScanResult {
  const failed = finalizeIssues([issue("SCAN_FAILED", { objectCount: 1, flags: [stage, errorCategory] })]);
  return {
    status: "failed", startedAt, completedAt, managedFileCount: 0, recordOnlyCount: 0, checkedFileCount: 0,
    issues: failed, issueCounts: { info: 0, warning: 0, error: 0, blocked: 0, scan_failed: 1 },
    settingsSchemaVersion: 0, entrySchemaVersions: [], recoveryFormatVersion: 1, failedStage: stage, errorCategory,
  };
}
