import { normalizePath, Platform, type App } from "obsidian";
import { buildDiagnosticReport, nextDiagnosticPath, type DiagnosticEnvironment, type DiagnosticReport } from "../domain/diagnostic-report";
import type { HealthScanResult } from "../domain/health";
import type { EchoJournalSettings } from "../domain/models";
import type { JournalService } from "./journal-service";

export class DiagnosticExportService {
  constructor(
    private readonly app: App,
    private readonly journals: JournalService,
    private readonly getSettings: () => EchoJournalSettings,
    private readonly pluginVersion: string,
  ) {}

  build(result: HealthScanResult, obsidianVersion: string): DiagnosticReport {
    const environment: DiagnosticEnvironment = {
      obsidianVersion,
      platform: Platform.isIosApp ? "ios" : Platform.isAndroidApp ? "android" : "desktop",
    };
    return buildDiagnosticReport(result, { pluginVersion: this.pluginVersion, environment });
  }

  async export(result: HealthScanResult, obsidianVersion: string, now = new Date()): Promise<string> {
    const folder = normalizePath(`${this.getSettings().journalFolder}/Echo-Journal diagnostics`);
    await this.journals.ensureFolder(folder);
    const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\.\d{3}Z$/, "");
    const path = normalizePath(nextDiagnosticPath(folder, stamp, (candidate) => Boolean(this.app.vault.getAbstractFileByPath(candidate))));
    const serialized = `${JSON.stringify(this.build(result, obsidianVersion), null, 2)}\n`;
    await this.app.vault.create(path, serialized);
    return path;
  }
}
