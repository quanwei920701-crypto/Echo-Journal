import { normalizePath } from "obsidian";
import type { App } from "obsidian";
import type { EchoJournalSettings, JournalEntry } from "../domain/models";
import { JournalService } from "./journal-service";
import { t } from "../i18n";

function csvCell(value: unknown): string {
  let text = "";
  if (Array.isArray(value)) text = value.filter((item): item is string => typeof item === "string").join("|");
  else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") text = String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export class ExportService {
  constructor(
    private readonly app: App,
    private readonly journals: JournalService,
    private readonly getSettings: () => EchoJournalSettings,
  ) {}

  private serializeCsv(entries: JournalEntry[]): string {
    const columns = ["journal_date", "entry_type", "mood_id", "mood_label", "habits_done", "habits_not_done", "tags", "body"];
    const rows = entries.map((entry) => [
      entry.date, entry.frontmatter.entry_type, entry.frontmatter.mood_id, entry.frontmatter.mood_label,
      entry.frontmatter.habits_done, entry.frontmatter.habits_not_done, entry.tags, entry.body,
    ].map(csvCell).join(","));
    return `\uFEFF${columns.join(",")}\n${rows.join("\n")}`;
  }

  async export(format: "csv" | "json", now = new Date()): Promise<string> {
    const entries = await this.journals.listEntries({ includeBody: true });
    const folder = normalizePath(`${this.getSettings().journalFolder}/${t("settings.exportFolder")}`);
    await this.journals.ensureFolder(folder);
    const stamp = now.toISOString().replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");
    const baseName = t("settings.exportFile", { stamp });
    let path = normalizePath(`${folder}/${baseName}.${format}`);
    let suffix = 1;
    while (this.app.vault.getAbstractFileByPath(path)) {
      path = normalizePath(`${folder}/${baseName}-${suffix}.${format}`);
      suffix += 1;
    }
    const content = format === "json"
      ? JSON.stringify(entries.map((entry) => ({ ...entry.frontmatter, tags: entry.tags, body: entry.body })), null, 2)
      : this.serializeCsv(entries);
    await this.app.vault.create(path, content);
    return path;
  }
}
