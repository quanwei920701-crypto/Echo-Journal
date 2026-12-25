import type { MarkdownView, Plugin, TFile } from "obsidian";
import type { EchoJournalSettings, LocalDate, SourceRoute } from "./domain/models";
import type { HabitCheckValue } from "./domain/habit-records";
import type { AiEchoService } from "./services/ai-echo-service";
import type { EchoKind } from "./services/echo-service";
import type { EchoService } from "./services/echo-service";
import type { ExportService } from "./services/export-service";
import type { ChangeEntryDateResult, JournalService } from "./services/journal-service";
import type { HealthCheckService } from "./services/health-check-service";
import type { DiagnosticExportService } from "./services/diagnostic-export-service";

export interface EchoJournalPluginApi extends Plugin {
  settings: EchoJournalSettings;
  journals: JournalService;
  echoes: EchoService;
  aiEchoes: AiEchoService;
  exporter: ExportService;
  health: HealthCheckService;
  diagnosticExporter: DiagnosticExportService;
  saveSettings(): Promise<void>;
  onSettingsChanged(listener: () => void): () => void;
  saveHabitHistory(habitId: string, changes: ReadonlyMap<LocalDate, HabitCheckValue>): Promise<void>;
  deleteHabit(habitId: string): Promise<void>;
  changeEntryDate(file: TFile, fromDate: LocalDate, targetDate: LocalDate, options?: { view?: MarkdownView }): Promise<ChangeEntryDateResult>;
  applyLanguagePreference(): void;
  refreshOpenViews(): void;
  showDuplicateFiles(files: TFile[]): void;
  canGoBack(): boolean;
  goBack(): Promise<void>;
  openHome(state?: Record<string, unknown>): Promise<void>;
  openEcho(state?: { arrival?: "post-save" | "browse"; mode?: "today" | "past"; date?: LocalDate; tab?: EchoKind }): Promise<void>;
  openReport(state?: Record<string, unknown>): Promise<void>;
  openHabitStats(state?: Record<string, unknown>): Promise<void>;
  openEntry(date: LocalDate, source?: SourceRoute): Promise<void>;
  openExternalNote(path: string): Promise<void>;
  openEditor(date: LocalDate, source?: SourceRoute): Promise<void>;
}
