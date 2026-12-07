import type { HealthIssue, HealthScanResult, HealthSeverity } from "./health";

export const DIAGNOSTIC_SCHEMA_VERSION = 1 as const;

export interface DiagnosticEnvironment {
  obsidianVersion: string;
  platform: "desktop" | "ios" | "android";
}

export interface DiagnosticIssue {
  code: string;
  severity: HealthSeverity;
  objectCount: number;
  candidateCount?: number;
  dateRefs?: string[];
  journalRefs?: string[];
  habitRefs?: string[];
  linkRefs?: string[];
  entryTypes?: string[];
  field?: { category: string; expectedType: string; actualType: string; missing: boolean };
  flags?: string[];
}

export interface DiagnosticReport {
  diagnosticSchemaVersion: 1;
  plugin: { id: "echo-journal"; version: string };
  environment: DiagnosticEnvironment;
  scan: {
    startedAt: string;
    completedAt: string;
    managedFileCount: number;
    recordOnlyCount: number;
    issueCounts: Record<"info" | "warning" | "error" | "blocked" | "scan_failed", number>;
    status: HealthScanResult["status"];
    failedStage?: string;
    errorCategory?: string;
  };
  schemas: { settingsSchemaVersion: number; entrySchemaVersions: number[]; recoveryFormatVersion: number };
  issues: DiagnosticIssue[];
}

export interface DiagnosticBuildOptions {
  pluginVersion: string;
  environment: DiagnosticEnvironment;
  random?: () => number;
}

function unique(values: readonly string[]): string[] { return [...new Set(values)]; }

function shuffled(values: string[], random: () => number): string[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

function secureRandom(): number {
  const values = new Uint32Array(1);
  window.crypto.getRandomValues(values);
  return (values[0] ?? 0) / 0x1_0000_0000;
}

function referenceMap(values: string[], prefix: string, random: () => number): Map<string, string> {
  return new Map(shuffled(unique(values), random).map((value, index) => [value, `${prefix}${String(index + 1).padStart(3, "0")}`]));
}

function refs(values: string[] | undefined, map: Map<string, string>): string[] | undefined {
  if (!values?.length) return undefined;
  return unique(values).map((value) => map.get(value)).filter((value): value is string => Boolean(value)).sort();
}

function sanitizeEntryTypes(values: string[] | undefined): string[] | undefined {
  if (!values?.length) return undefined;
  return unique(values.map((value) => value === "journal" || value === "record-only" ? value : "invalid")).sort();
}

const SAFE_FLAGS = new Set([
  "settings", "main", "backup", "invalid", "checksum", "invalid_format", "habit_ids", "schema",
  "journal_folder", "future", "unsupported", "filename_rule", "mood", "mood_label", "body",
  "no_auto_merge_or_delete", "managed_files_present", "parse_error", "access_error", "missing",
  "read_error", "settings", "recovery", "files", "links", "analysis", "recovery_copies", "recovery_older_than_settings",
]);
const SAFE_FIELD_CATEGORIES = new Set([
  "entry_schema", "journal_marker", "journal_date", "entry_type", "habits_done", "habits_not_done",
  "habit_labels", "tags", "created_at", "updated_at", "mood_recorded_at", "habits_recorded_at", "backfilled",
]);
const SAFE_TYPES = new Set([
  "number", "undefined", "supported_number", "echo-journal", "local_date", "journal_or_record_only",
  "string_array", "string", "boolean", "array", "null", "object", "invalid", "missing", "iso_datetime", "invalid_date_string",
]);

function safeToken(value: string, allow: Set<string>): string { return allow.has(value) ? value : "other"; }

function diagnosticIssue(
  item: HealthIssue,
  maps: { dates: Map<string, string>; journals: Map<string, string>; habits: Map<string, string>; links: Map<string, string> },
): DiagnosticIssue {
  const value: DiagnosticIssue = {
    code: item.code,
    severity: item.severity,
    objectCount: item.objectCount,
  };
  const dateRefs = refs(item.dates, maps.dates);
  const journalRefs = refs(item.paths, maps.journals);
  const habitRefs = refs(item.habitIds, maps.habits);
  const linkRefs = refs(item.linkKeys, maps.links);
  if (dateRefs) value.dateRefs = dateRefs;
  if (journalRefs) value.journalRefs = journalRefs;
  if (habitRefs) value.habitRefs = habitRefs;
  if (linkRefs) value.linkRefs = linkRefs;
  if (item.code === "DUPLICATE_JOURNAL_DATE") value.candidateCount = item.paths?.length ?? item.objectCount;
  const entryTypes = sanitizeEntryTypes(item.entryTypes);
  if (entryTypes) value.entryTypes = entryTypes;
  if (item.field) value.field = {
    category: safeToken(item.field.category, SAFE_FIELD_CATEGORIES),
    expectedType: safeToken(item.field.expectedType, SAFE_TYPES),
    actualType: safeToken(item.field.actualType, SAFE_TYPES),
    missing: item.field.missing,
  };
  if (item.flags?.length) value.flags = unique(item.flags.map((flag) => safeToken(flag, SAFE_FLAGS))).sort();
  return value;
}

export function nextDiagnosticPath(folder: string, stamp: string, exists: (path: string) => boolean): string {
  const base = `${folder}/echoed-days-diagnostic-${stamp}`;
  let path = `${base}.json`;
  let suffix = 1;
  while (exists(path)) {
    path = `${base}-${suffix}.json`;
    suffix += 1;
  }
  return path;
}

export function buildDiagnosticReport(result: HealthScanResult, options: DiagnosticBuildOptions): DiagnosticReport {
  const random = options.random ?? secureRandom;
  const exportable = result.issues.filter((item) => item.exportable);
  const maps = {
    dates: referenceMap(exportable.flatMap((item) => item.dates ?? []), "D", random),
    journals: referenceMap(exportable.flatMap((item) => item.paths ?? []), "J", random),
    habits: referenceMap(exportable.flatMap((item) => item.habitIds ?? []), "H", random),
    links: referenceMap(exportable.flatMap((item) => item.linkKeys ?? []), "L", random),
  };
  return {
    diagnosticSchemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    plugin: { id: "echo-journal", version: options.pluginVersion },
    environment: { ...options.environment },
    scan: {
      startedAt: result.startedAt,
      completedAt: result.completedAt,
      managedFileCount: result.managedFileCount,
      recordOnlyCount: result.recordOnlyCount,
      issueCounts: { ...result.issueCounts },
      status: result.status,
      ...(result.failedStage ? { failedStage: result.failedStage } : {}),
      ...(result.errorCategory ? { errorCategory: result.errorCategory } : {}),
    },
    schemas: {
      settingsSchemaVersion: result.settingsSchemaVersion,
      entrySchemaVersions: [...result.entrySchemaVersions],
      recoveryFormatVersion: result.recoveryFormatVersion,
    },
    issues: exportable.map((item) => diagnosticIssue(item, maps)),
  };
}
