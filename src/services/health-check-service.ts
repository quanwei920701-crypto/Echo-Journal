import { normalizePath, parseYaml, TFile, type App } from "obsidian";
import type { EchoJournalSettings } from "../domain/models";
import {
  analyzeHealthSnapshot, canceledHealthResult, failedHealthResult,
  isHealthScanExcludedPath, isManagedCandidate,
  type HealthLinkSnapshot, type HealthRecoverySnapshot, type HealthScanResult,
  type HealthScanSnapshot, type HealthScanStage, type ManagedFileSnapshot,
} from "../domain/health";
import { migrateSettings } from "./settings";
import { wikiTargets } from "../domain/wiki-links";

const NO_RECOVERY: HealthRecoverySnapshot = { exists: false, valid: false, settings: null };

export interface HealthScanProgress {
  stage: HealthScanStage;
  checked: number;
  total: number;
}

export class HealthScanController {
  private canceled = false;
  cancel(): void { this.canceled = true; }
  get isCanceled(): boolean { return this.canceled; }
}

interface ParsedCandidate {
  file: TFile;
  content: string;
  snapshot: ManagedFileSnapshot;
}

function yamlAndBody(content: string): { frontmatter: Record<string, unknown>; bodyHasContent: boolean } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (!match) return { frontmatter: {}, bodyHasContent: content.trim().length > 0 };
  let parsed: unknown = {};
  try { parsed = parseYaml(match[1] ?? ""); } catch { parsed = {}; }
  return {
    frontmatter: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {},
    bodyHasContent: content.slice(match[0].length).trim().length > 0,
  };
}

function errorCategory(error: unknown): string {
  if (error instanceof SyntaxError) return "parse_error";
  if (error instanceof Error && /permission|access|denied/i.test(error.message)) return "access_error";
  if (error instanceof Error && /not found|missing|enoent/i.test(error.message)) return "missing";
  return "read_error";
}

export class HealthCheckService {
  constructor(private readonly app: App, private readonly getSettings: () => EchoJournalSettings) {}

  createController(): HealthScanController { return new HealthScanController(); }

  async scan(controller = new HealthScanController(), onProgress?: (progress: HealthScanProgress) => void): Promise<HealthScanResult> {
    const startedAt = new Date().toISOString();
    let stage: HealthScanStage = "settings";
    let checked = 0;
    try {
      const rawSettings = await this.readJson(`${this.app.vault.configDir}/plugins/echo-journal/data.json`);
      const migration = migrateSettings(rawSettings.value);
      onProgress?.({ stage, checked: 1, total: 1 });
      if (controller.isCanceled) return canceledHealthResult(startedAt, new Date().toISOString(), checked);

      const recoveryMain = NO_RECOVERY;
      const recoveryBackup = NO_RECOVERY;

      stage = "files";
      const settings = this.getSettings();
      const folder = normalizePath(settings.journalFolder).replace(/\/$/, "");
      const markdown = this.app.vault.getMarkdownFiles();
      const eligible = [...new Map(markdown.filter((file) => {
        const inFolder = file.path === folder || file.path.startsWith(`${folder}/`);
        if (inFolder) return true;
        if (isHealthScanExcludedPath(file.path, folder, settings.externalDailyNotesFolder)) return false;
        const cached = this.app.metadataCache.getFileCache(file)?.frontmatter;
        return cached?.journal === "echo-journal" || cached?.echo_schema_version !== undefined;
      }).map((file) => [file.path, file])).values()];
      const parsed: ParsedCandidate[] = [];
      for (const [index, file] of eligible.entries()) {
        const inFolder = file.path === folder || file.path.startsWith(`${folder}/`);
        try {
          const content = await this.app.vault.cachedRead(file);
          const result = yamlAndBody(content);
          if (isManagedCandidate(inFolder, file.basename, result.frontmatter)) parsed.push({
            file, content,
            snapshot: { path: file.path, basename: file.basename, frontmatter: result.frontmatter, bodyHasContent: result.bodyHasContent, links: [] },
          });
        } catch (error) {
          if (inFolder || /^\d{4}-\d{2}-\d{2}$/.test(file.basename)) parsed.push({
            file, content: "",
            snapshot: { path: file.path, basename: file.basename, frontmatter: {}, bodyHasContent: false, links: [], readErrorCategory: errorCategory(error) },
          });
        }
        checked = index + 1;
        onProgress?.({ stage, checked, total: eligible.length });
        if (controller.isCanceled) return canceledHealthResult(startedAt, new Date().toISOString(), checked);
        if ((index + 1) % 40 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }

      stage = "links";
      const managedPaths = new Set(parsed.map((item) => item.file.path));
      const pathsByBasename = new Map<string, string[]>();
      for (const item of parsed) {
        const list = pathsByBasename.get(item.file.basename) ?? [];
        list.push(item.file.path);
        pathsByBasename.set(item.file.basename, list);
      }
      for (const [index, item] of parsed.entries()) {
        const cache = this.app.metadataCache.getFileCache(item.file);
        const targets = wikiTargets(item.content);
        const links: HealthLinkSnapshot[] = [];
        if (!cache && targets.length > 0) links.push({ key: `${item.file.path}:metadata`, state: "metadata-pending" });
        else for (const [linkIndex, target] of targets.entries()) {
          const basename = target.split("/").pop() ?? target;
          const sameName = pathsByBasename.get(basename) ?? [];
          const key = `${item.file.path}:link:${linkIndex + 1}`;
          if (!target.includes("/") && sameName.length > 1) {
            links.push({ key, state: "ambiguous", candidatePaths: sameName });
            continue;
          }
          const resolved = this.app.metadataCache.getFirstLinkpathDest(target, item.file.path);
          if (resolved) links.push({ key, state: managedPaths.has(resolved.path) ? "managed" : "ordinary" });
          else if (/^\d{4}-\d{2}-\d{2}$/.test(basename) || target === folder || target.startsWith(`${folder}/`)) links.push({ key, state: "missing" });
        }
        item.snapshot.links = links;
        onProgress?.({ stage, checked: index + 1, total: parsed.length });
        if (controller.isCanceled) return canceledHealthResult(startedAt, new Date().toISOString(), checked);
        if ((index + 1) % 80 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }

      stage = "analysis";
      const rawRecord = rawSettings.value && typeof rawSettings.value === "object" && !Array.isArray(rawSettings.value)
        ? rawSettings.value as Record<string, unknown> : {};
      const snapshot: HealthScanSnapshot = {
        settingsExists: rawSettings.exists,
        settingsMtime: rawSettings.mtime,
        settingsRecoverable: migration.recoverable,
        settings,
        rawHabitDefinitions: Array.isArray(rawRecord.habits) ? rawRecord.habits : [],
        recoveryMain,
        recoveryBackup,
        files: parsed.map((item) => item.snapshot),
      };
      onProgress?.({ stage, checked: parsed.length, total: parsed.length });
      return analyzeHealthSnapshot(snapshot, startedAt, new Date().toISOString());
    } catch (error) {
      return failedHealthResult(startedAt, new Date().toISOString(), stage, errorCategory(error));
    }
  }

  private async readJson(path: string): Promise<{ exists: boolean; value?: unknown; errorCategory?: string; mtime?: number }> {
    const adapter = this.app.vault.adapter;
    if (!await adapter.exists(path)) return { exists: false };
    try {
      const stat = await adapter.stat(path);
      return { exists: true, value: JSON.parse(await adapter.read(path)) as unknown, mtime: stat?.mtime };
    }
    catch (error) { return { exists: true, errorCategory: errorCategory(error) }; }
  }
}
