import { ItemView, MarkdownRenderer, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { fullDate } from "../domain/date";
import { displayMoodLabel, moodById } from "../domain/moods";
import type { LocalDate, SourceRoute } from "../domain/models";
import type { EchoJournalPluginApi } from "../plugin-api";
import { DuplicateJournalDateError } from "../services/journal-service";
import { ChangeEntryDateModal } from "./modals";
import { actionButton, clear, renderHabitResults, restoreSource, showError } from "./ui";
import { ENTRY_VIEW } from "./view-constants";
import { t } from "../i18n";

interface EntryState { date?: LocalDate; source?: SourceRoute }

export class EntryView extends ItemView {
  private state: EntryState = {};

  constructor(leaf: WorkspaceLeaf, private readonly plugin: EchoJournalPluginApi) { super(leaf); }
  getViewType(): string { return ENTRY_VIEW; }
  getDisplayText(): string { return t("entry.title"); }
  getIcon(): string { return "book-open"; }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (state && typeof state === "object") this.state = state;
    await this.render();
  }

  async onOpen(): Promise<void> { await this.render(); }
  getState(): Record<string, unknown> { return { ...this.state }; }

  private async render(): Promise<void> {
    clear(this.contentEl);
    if (!this.state.date) {
      this.contentEl.createEl("p", { text: t("entry.noneToDisplay") });
      return;
    }
    try {
      const entry = await this.plugin.journals.entryByDate(this.state.date);
      if (!entry) {
        this.contentEl.createEl("p", { text: t("entry.missing") });
        return;
      }
      const header = this.contentEl.createDiv({ cls: "echo-journal__entry-header" });
      actionButton(header, t("common.back"), () => this.plugin.canGoBack() ? this.plugin.goBack() : restoreSource(this.plugin, this.state.source));
      header.createEl("h1", { text: fullDate(entry.date) });
      const headerActions = header.createDiv({ cls: "echo-journal__entry-header-actions" });
      actionButton(headerActions, t("entry.changeDate"), () => {
        const file = this.app.vault.getAbstractFileByPath(entry.path);
        if (!(file instanceof TFile)) {
          showError(new Error(t("entry.missing")), t("entry.changeDate"));
          return;
        }
        new ChangeEntryDateModal(this.plugin, file, entry.date, {
          onChanged: async (result) => {
            this.state.date = result.targetDate;
            await this.render();
          },
        }).open();
      });
      actionButton(headerActions, t("entry.edit"), () => this.plugin.openEditor(entry.date, this.state.source), true);
      const content = this.contentEl.createDiv({ cls: "echo-journal__entry-content" });
      const metadata = content.createDiv({ cls: "echo-journal__entry-meta" });
      const mood = moodById(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id);
      if (mood) metadata.createEl("p", { text: `${mood.icon} ${displayMoodLabel(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id, entry.frontmatter.mood_label)}` });
      const done = entry.frontmatter.habits_done ?? [];
      const notDone = entry.frontmatter.habits_not_done ?? [];
      const mini = entry.frontmatter.habits_mini ?? [];
      renderHabitResults(metadata, done, notDone, entry.frontmatter.habit_labels ?? [], mini);
      if (entry.tags.length) metadata.createEl("p", { text: entry.tags.map((tag) => `#${tag}`).join(" "), cls: "echo-journal__tags" });
      const body = content.createDiv({ cls: "echo-journal__rendered markdown-rendered" });
      if (entry.body.trim()) await MarkdownRenderer.render(this.app, entry.body, body, entry.path, this);
      else body.createEl("p", { text: t("common.noBody"), cls: "echo-journal__muted" });
    } catch (error) {
      if (error instanceof DuplicateJournalDateError) {
        this.contentEl.createEl("p", { text: t("entry.duplicateStopped"), cls: "echo-journal__error", attr: { role: "alert" } });
        this.plugin.showDuplicateFiles(error.files);
      } else {
        this.contentEl.createEl("p", { text: t("entry.loadFailed"), cls: "echo-journal__error", attr: { role: "alert" } });
        actionButton(this.contentEl, t("common.retry"), () => this.render());
        showError(error, t("entry.readFailed"));
      }
    }
  }
}
