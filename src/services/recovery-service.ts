import type { App } from "obsidian";
import { sha256Hex } from "../domain/sha256";
import type { EchoJournalSettings, HabitDefinition } from "../domain/models";
import { migrateSettings } from "./settings";

export const RECOVERY_FORMAT_VERSION = 1 as const;
export const RECOVERY_FOLDER = ".echoed-days";
export const RECOVERY_PATH = `${RECOVERY_FOLDER}/recovery.json`;
export const RECOVERY_BACKUP_PATH = `${RECOVERY_FOLDER}/recovery.backup.json`;

interface RecoveryBody {
  recoveryFormatVersion: 1;
  pluginId: "echo-journal";
  settingsSchemaVersion: number;
  onboardingComplete: boolean;
  journalFolder: string;
  useYearFolders: boolean;
  language: EchoJournalSettings["language"];
  calendarMoodDisplay: EchoJournalSettings["calendarMoodDisplay"];
  anniversaryEchoEnabled: boolean;
  superEchoEnabled: boolean;
  moodAppearance: EchoJournalSettings["moodAppearance"];
  reportMoodPalette: EchoJournalSettings["reportMoodPalette"];
  habitReportColors: EchoJournalSettings["habitReportColors"];
  summaryLength: number;
  habits: HabitDefinition[];
  updatedAt: string;
}

export interface RecoveryDocument extends RecoveryBody {
  checksum: string;
}

export interface RecoveryLoadResult {
  settings: EchoJournalSettings | null;
  source: "main" | "backup" | null;
  issues: string[];
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function checksum(body: RecoveryBody): string {
  return `sha256:${sha256Hex(stableStringify(body))}`;
}

export function buildRecoveryDocument(settings: EchoJournalSettings, now = new Date()): RecoveryDocument {
  const body: RecoveryBody = {
    recoveryFormatVersion: RECOVERY_FORMAT_VERSION,
    pluginId: "echo-journal",
    settingsSchemaVersion: settings.settingsSchemaVersion,
    onboardingComplete: settings.onboardingComplete,
    journalFolder: settings.journalFolder,
    useYearFolders: settings.useYearFolders,
    language: settings.language,
    calendarMoodDisplay: settings.calendarMoodDisplay,
    anniversaryEchoEnabled: settings.anniversaryEchoEnabled,
    superEchoEnabled: settings.superEchoEnabled,
    moodAppearance: settings.moodAppearance.map((mood) => ({ ...mood })),
    reportMoodPalette: settings.reportMoodPalette,
    habitReportColors: { ...settings.habitReportColors },
    summaryLength: settings.summaryLength,
    habits: settings.habits.map((habit) => ({ ...habit })),
    updatedAt: now.toISOString(),
  };
  return { ...body, checksum: checksum(body) };
}

export function verifyRecoveryDocument(value: unknown): { valid: boolean; settings: EchoJournalSettings | null; issue?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { valid: false, settings: null, issue: "recovery is not an object" };
  const document = value as Partial<RecoveryDocument>;
  if (document.recoveryFormatVersion !== RECOVERY_FORMAT_VERSION || document.pluginId !== "echo-journal") {
    return { valid: false, settings: null, issue: "unsupported recovery format" };
  }
  if (typeof document.checksum !== "string") return { valid: false, settings: null, issue: "missing checksum" };
  const { checksum: actual, ...body } = document;
  if (checksum(body as RecoveryBody) !== actual) return { valid: false, settings: null, issue: "checksum mismatch" };
  // Recovery metadata belongs only to the legacy Vault-side envelope. Passing the
  // whole body through the forward-compatible settings migrator would retain
  // recoveryFormatVersion/pluginId/updatedAt as unknown data and later leak
  // those fields into Obsidian's data.json after a recovery.
  const {
    recoveryFormatVersion: _recoveryFormatVersion,
    pluginId: _pluginId,
    updatedAt: _updatedAt,
    ...settingsBody
  } = body as RecoveryBody;
  const migrated = migrateSettings(settingsBody);
  if (!migrated.recoverable || migrated.issues.length > 0) {
    return { valid: false, settings: null, issue: migrated.issues.join("; ") || "recovery settings are invalid" };
  }
  return { valid: true, settings: migrated.settings };
}

/**
 * Read-only legacy recovery loader for vaults upgraded from v0.4–v0.5.1.
 * Echoed Days no longer creates or writes hidden `.echoed-days/` files in the Vault root;
 * Obsidian's standard plugin `data.json` is the sole settings store.
 */
export class RecoveryService {
  constructor(private readonly app: App) {}

  async load(): Promise<RecoveryLoadResult> {
    const issues: string[] = [];
    for (const [source, path] of [["main", RECOVERY_PATH], ["backup", RECOVERY_BACKUP_PATH]] as const) {
      if (!await this.app.vault.adapter.exists(path)) continue;
      try {
        const raw = JSON.parse(await this.app.vault.adapter.read(path)) as unknown;
        const verified = verifyRecoveryDocument(raw);
        if (verified.valid && verified.settings) return { settings: verified.settings, source, issues };
        issues.push(`${path}: ${verified.issue ?? "invalid"}`);
      } catch (error) {
        issues.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { settings: null, source: null, issues };
  }
}
