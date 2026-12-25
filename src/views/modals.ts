import { ItemView, MarkdownView, Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import { addDays, formatLocalDate, fullDate, parseLocalDate, todayLocal } from "../domain/date";
import { monthGrid } from "../domain/calendar-navigation";
import { validateExternalDailyNotesFolder } from "../domain/external-daily-notes";
import type { HistoricalImportPlan, HistoricalImportResult } from "../domain/journal-import";
import { finishOnboarding } from "../domain/flow";
import { createHabit, MAX_ACTIVE_HABITS, validateNewHabitLabel } from "../domain/habits";
import type { HabitCheckState } from "../domain/habit-records";
import { habitDayState } from "../domain/reflections";
import { moodLabelChoices, sortedMoods } from "../domain/moods";
import type { HabitDefinition, LocalDate, MoodAppearance } from "../domain/models";
import type { EchoJournalPluginApi } from "../plugin-api";
import { DuplicateJournalDateError, type ChangeEntryDateInspection, type ChangeEntryDateResult } from "../services/journal-service";
import { createMoodColorPicker, createMoodIconPicker } from "./mood-pickers";
import { HOME_VIEW } from "./view-constants";
import { VaultFolderPickerModal } from "./folder-picker";
import { joinLocalized, t, tn } from "../i18n";

export class OnboardingModal extends Modal {
  private step = 1;
  private folder: string;
  private historicalMode: "import" | "link";
  private externalFolder: string;
  private folderError = "";
  private externalFolderError = "";
  private previewText = "";
  private previewSequence = 0;
  private yearFolders: boolean;
  private habitNames: string[] = [];
  private habitDraft = "";
  private habitError = "";
  private submitting = false;
  private confirmError = "";
  private moods: MoodAppearance[];

  constructor(private readonly plugin: EchoJournalPluginApi) {
    super(plugin.app);
    this.folder = plugin.settings.journalFolder;
    this.externalFolder = plugin.settings.externalDailyNotesFolder ?? "";
    this.historicalMode = this.externalFolder.trim() ? "link" : "import";
    this.yearFolders = plugin.settings.useYearFolders;
    this.moods = sortedMoods(plugin.settings.moodAppearance).map((mood) => ({ ...mood }));
    this.setTitle(t("onboarding.title"));
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__onboarding-modal");
    this.render();
  }
  close(): void {
    if (this.submitting) return;
    super.close();
  }
  onClose(): void { this.contentEl.empty(); }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("echo-journal", "echo-journal__onboarding");
    const steps = this.contentEl.createDiv({ cls: "echo-journal__steps", attr: { "aria-label": t("onboarding.progress") } });
    t("onboarding.steps").split(",").forEach((label, index) => {
      steps.createSpan({ text: label, cls: index + 1 === this.step ? "is-active" : "" });
    });
    if (this.step === 1) this.renderFolder();
    else if (this.step === 2) this.renderFileRule();
    else if (this.step === 3) this.renderMoods();
    else if (this.step === 4) this.renderHabits();
    else this.renderConfirm();
  }

  private renderFolder(): void {
    this.contentEl.createEl("h2", { text: t("onboarding.storageTitle") });
    this.contentEl.createEl("p", { text: t("onboarding.storageIntro") });
    const errorId = "echo-onboarding-folder-error";
    let folderInput!: HTMLInputElement;
    const folderSetting = new Setting(this.contentEl).setName(t("onboarding.folderLabel"))
      .setDesc(t("onboarding.folderDesc"))
      .addText((text) => {
        folderInput = text.inputEl;
        folderInput.id = "echo-onboarding-folder";
        folderInput.autocomplete = "off";
        folderInput.spellcheck = false;
        folderInput.setAttribute("aria-describedby", errorId);
        text.setValue(this.folder).setPlaceholder(t("onboarding.folderPlaceholder")).onChange((value) => {
          this.folder = value;
          this.folderError = this.folderValidationMessage(value);
          this.externalFolderError = this.externalFolderValidationMessage(this.externalFolder);
          updateError();
          updateExternalError();
          void refreshHistoricalPreview();
        });
      })
      .addButton((button) => button
        .setButtonText(t("settings.chooseFolder"))
        .setTooltip(t("settings.browseFolder"))
        .onClick(() => new VaultFolderPickerModal(this.plugin.app, (folder) => {
          this.folder = folder.path;
          this.folderError = "";
          this.externalFolderError = this.externalFolderValidationMessage(this.externalFolder);
          folderInput.value = folder.path;
          updateError();
          updateExternalError();
          void refreshHistoricalPreview();
          folderInput.focus();
        }).open()));
    folderSetting.settingEl.addClass("echo-journal__folder-setting");
    const error = this.contentEl.createDiv({
      cls: "echo-journal__field-error echo-journal__folder-error",
      attr: { id: errorId, role: "alert", "aria-live": "assertive" },
    });
    const errorIcon = error.createSpan({ cls: "echo-journal__field-error-icon", attr: { "aria-hidden": "true" } });
    setIcon(errorIcon, "circle-alert");
    const errorText = error.createSpan();
    const updateError = (): void => {
      const hasError = Boolean(this.folderError);
      error.hidden = !hasError;
      errorText.setText(this.folderError);
      folderInput.setAttribute("aria-invalid", String(hasError));
    };
    updateError();

    const historicalBox = this.contentEl.createDiv({ cls: "echo-journal__onboarding-historical" });
    historicalBox.createEl("h3", { text: t("onboarding.historicalTitle") });
    historicalBox.createEl("p", { text: t("onboarding.externalFolderDesc"), cls: "echo-journal__muted" });

    const modeCards = historicalBox.createDiv({ cls: "echo-journal__mode-cards", attr: { role: "radiogroup", "aria-label": t("onboarding.historicalTitle") } });
    const renderModeCard = (mode: "import" | "link", title: string, desc: string): void => {
      const card = modeCards.createEl("label", {
        cls: `echo-journal__mode-card${this.historicalMode === mode ? " is-selected" : ""}`,
      });
      const radio = card.createEl("input", {
        type: "radio",
        attr: { name: "echo-onboarding-historical-mode", value: mode },
      });
      radio.checked = this.historicalMode === mode;
      const body = card.createDiv({ cls: "echo-journal__mode-card-body" });
      body.createEl("strong", { text: title });
      body.createSpan({ text: desc, cls: "echo-journal__muted" });
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        this.historicalMode = mode;
        for (const el of Array.from(modeCards.querySelectorAll(".echo-journal__mode-card"))) {
          el.classList.remove("is-selected");
        }
        card.classList.add("is-selected");
        void refreshHistoricalPreview();
      });
    };
    renderModeCard("import", t("onboarding.historicalModeImport"), t("onboarding.historicalModeImportDesc"));
    renderModeCard("link", t("onboarding.historicalModeLink"), t("onboarding.historicalModeLinkDesc"));

    const externalErrorId = "echo-onboarding-external-folder-error";
    let externalInput!: HTMLInputElement;
    const externalSetting = new Setting(historicalBox)
      .setName(t("onboarding.historicalFolderLabel"))
      .addText((text) => {
        externalInput = text.inputEl;
        externalInput.id = "echo-onboarding-external-folder";
        externalInput.autocomplete = "off";
        externalInput.spellcheck = false;
        externalInput.setAttribute("aria-describedby", externalErrorId);
        text.setValue(this.externalFolder).setPlaceholder(t("settings.externalDailyNotesPlaceholder")).onChange((value) => {
          this.externalFolder = value;
          this.externalFolderError = this.externalFolderValidationMessage(value);
          updateExternalError();
          void refreshHistoricalPreview();
        });
        externalInput.addEventListener("change", () => {
          this.externalFolder = externalInput.value;
          this.externalFolderError = this.externalFolderValidationMessage(externalInput.value);
          updateExternalError();
          void refreshHistoricalPreview();
        });
      })
      .addButton((button) => button
        .setButtonText(t("settings.chooseFolder"))
        .setTooltip(t("settings.browseFolder"))
        .onClick(() => new VaultFolderPickerModal(this.plugin.app, (folder) => {
          this.externalFolder = folder.path;
          this.externalFolderError = this.externalFolderValidationMessage(folder.path);
          externalInput.value = folder.path;
          updateExternalError();
          void refreshHistoricalPreview();
          externalInput.focus();
        }).open()));
    if (this.externalFolder.trim()) {
      externalSetting.addButton((button) => button
        .setButtonText(t("settings.externalDailyNotesClear"))
        .onClick(() => {
          this.externalFolder = "";
          this.externalFolderError = "";
          this.previewText = "";
          this.render();
        }));
    }
    externalSetting.settingEl.addClass("echo-journal__folder-setting");
    const externalError = historicalBox.createDiv({
      cls: "echo-journal__field-error echo-journal__folder-error",
      attr: { id: externalErrorId, role: "alert", "aria-live": "assertive" },
    });
    const externalErrorIcon = externalError.createSpan({ cls: "echo-journal__field-error-icon", attr: { "aria-hidden": "true" } });
    setIcon(externalErrorIcon, "circle-alert");
    const externalErrorText = externalError.createSpan();
    const updateExternalError = (): void => {
      const hasError = Boolean(this.externalFolderError);
      externalError.hidden = !hasError;
      externalErrorText.setText(this.externalFolderError);
      externalInput.setAttribute("aria-invalid", String(hasError));
    };
    updateExternalError();

    const previewEl = historicalBox.createEl("p", {
      text: this.previewText,
      cls: "echo-journal__muted echo-journal__onboarding-preview",
      attr: { "aria-live": "polite" },
    });
    previewEl.hidden = !this.previewText;

    const refreshHistoricalPreview = async (): Promise<void> => {
      const seq = ++this.previewSequence;
      const cleanSource = this.externalFolder.trim();
      if (!cleanSource || this.externalFolderError || this.folderError) {
        this.previewText = "";
        previewEl.setText("");
        previewEl.hidden = true;
        return;
      }
      try {
        const plan = await this.plugin.journals.planHistoricalImport(cleanSource, new Date(), {
          journalFolder: this.folder,
          useYearFolders: this.yearFolders,
        });
        if (seq !== this.previewSequence || !previewEl.isConnected) return;
        const nextText = this.historicalMode === "import"
          ? t("onboarding.historicalPreviewImport", {
            ready: plan.importable.length,
            duplicates: plan.duplicateSkipped.length,
            unrecognized: plan.unrecognized.length,
          })
          : tn(
            "onboarding.historicalPreviewLinkOne",
            "onboarding.historicalPreviewLink",
            plan.importable.length + plan.existingSkipped.length,
          );
        this.previewText = nextText;
        previewEl.setText(nextText);
        previewEl.hidden = false;
      } catch {
        if (seq !== this.previewSequence || !previewEl.isConnected) return;
        this.previewText = "";
        previewEl.setText("");
        previewEl.hidden = true;
      }
    };
    if (this.externalFolder.trim() && !this.externalFolderError && !this.folderError) {
      void refreshHistoricalPreview();
    }

    this.contentEl.createEl("p", { text: t("onboarding.folderNote"), cls: "echo-journal__muted" });
    this.actions(false, t("onboarding.next"), () => {
      this.folder = folderInput.value;
      this.externalFolder = externalInput.value;
      this.folderError = this.folderValidationMessage(this.folder);
      this.externalFolderError = this.externalFolderValidationMessage(this.externalFolder);
      updateError();
      updateExternalError();
      if (this.folderError) {
        new Notice(this.folderError);
        folderInput.focus();
        folderInput.scrollIntoView({ block: "nearest" });
        return;
      }
      if (this.externalFolderError) {
        new Notice(this.externalFolderError);
        externalInput.focus();
        externalInput.scrollIntoView({ block: "nearest" });
        return;
      }
      this.step += 1; this.render();
    });
  }

  private folderValidationMessage(value: string): string {
    return !value.trim() || value.includes("..") || value.startsWith("/")
      ? t("settings.safeFolder")
      : "";
  }

  private externalFolderValidationMessage(value: string): string {
    const result = validateExternalDailyNotesFolder(value, this.folder);
    if (result.ok) return "";
    return result.reason === "overlap" ? t("settings.externalDailyNotesOverlap") : t("settings.safeFolder");
  }

  private renderFileRule(): void {
    this.contentEl.createEl("h2", { text: t("onboarding.fileRules") });
    new Setting(this.contentEl).setName(t("settings.yearFolders")).setDesc(t("onboarding.yearRuleDesc"))
      .addToggle((toggle) => toggle.setValue(this.yearFolders).onChange((value) => { this.yearFolders = value; this.render(); }));
    const example = this.yearFolders ? `${this.folder}/2026/2026-09-12.md` : `${this.folder}/2026-09-12.md`;
    this.contentEl.createEl("p", { text: t("onboarding.fileExample", { path: example }), cls: "echo-journal__path" });
    this.contentEl.createEl("p", { text: t("onboarding.onePerDay") });
    this.actions(true, t("onboarding.next"), () => { this.step += 1; this.render(); });
  }

  private renderMoods(): void {
    this.contentEl.createEl("h2", { text: t("onboarding.moodsTitle") });
    this.contentEl.createEl("p", { text: t("onboarding.moodsIntro") });
    const list = this.contentEl.createDiv({ cls: "echo-journal__mood-settings" });
    const header = list.createDiv({ cls: "echo-journal__mood-setting-header", attr: { "aria-hidden": "true" } });
    for (const title of t("onboarding.moodColumns").split(",")) header.createSpan({ text: title });
    this.moods.forEach((mood) => {
      const row = list.createDiv({ cls: "echo-journal__mood-setting-row" });
      const select = row.createEl("select", { attr: { "aria-label": t("onboarding.moodLabelAria", { mood: mood.label }) } });
      const choices = [...moodLabelChoices()[mood.id]];
      if (!choices.includes(mood.label)) choices.unshift(mood.label);
      for (const choice of choices) {
        const option = select.createEl("option", { text: choice }); option.value = choice; option.selected = choice === mood.label;
      }
      select.addEventListener("change", () => { mood.label = select.value; });
      createMoodIconPicker(row, mood.icon, (value) => { mood.icon = value; });
      createMoodColorPicker(row, mood.color, (value) => { mood.color = value; });
    });
    this.actions(true, t("onboarding.next"), () => { this.step += 1; this.render(); });
  }

  private renderHabits(): void {
    this.contentEl.createEl("h2", { text: t("onboarding.habitsTitle") });
    this.contentEl.createEl("p", { text: t("onboarding.habitsOptional"), cls: "echo-journal__muted" });
    const form = this.contentEl.createDiv({ cls: "echo-journal__onboarding-habit-form" });
      form.createEl("label", { text: t("onboarding.habitName"), attr: { for: "echo-onboarding-habit" } });
      const inputRow = form.createDiv({ cls: "echo-journal__onboarding-habit-input" });
      const input = inputRow.createEl("input", { type: "text", value: this.habitDraft, attr: { id: "echo-onboarding-habit", placeholder: t("onboarding.habitPlaceholder"), maxlength: "120" } });
      const add = inputRow.createEl("button", { text: t("onboarding.add"), attr: { type: "button" } });
      const atLimit = this.habitNames.length >= MAX_ACTIVE_HABITS;
      input.disabled = atLimit;
      add.disabled = atLimit || !this.habitDraft.trim();
      input.addEventListener("input", () => { this.habitDraft = input.value; add.disabled = atLimit || !input.value.trim(); this.habitError = ""; error.setText(""); });
      const submit = (): void => {
        try {
          const normalized = validateNewHabitLabel(this.habitDraft, this.habitNames);
          this.habitNames.push(normalized);
          this.habitDraft = "";
          this.habitError = "";
          this.render();
          window.setTimeout(() => this.contentEl.querySelector<HTMLInputElement>("#echo-onboarding-habit")?.focus(), 0);
        } catch (caught) {
          this.habitError = caught instanceof Error ? caught.message : String(caught);
          error.setText(this.habitError);
          input.focus();
        }
      };
      add.addEventListener("click", submit);
      input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); submit(); } });
      const error = form.createDiv({ text: this.habitError, cls: "echo-journal__field-error", attr: { role: "alert" } });
      const cards = this.contentEl.createDiv({ cls: "echo-journal__onboarding-habit-list", attr: { "aria-label": t("onboarding.addedHabits") } });
      this.habitNames.forEach((name, index) => {
        const card = cards.createDiv({ cls: "echo-journal__onboarding-habit-card" });
        card.createSpan({ text: name });
        const remove = card.createEl("button", { text: "×", attr: { type: "button", "aria-label": t("onboarding.removeHabit", { habit: name }), "data-habit-remove": String(index) } });
        remove.addEventListener("click", () => {
          this.habitNames.splice(index, 1);
          this.render();
          window.setTimeout(() => {
            const target = this.contentEl.querySelector<HTMLButtonElement>(`[data-habit-remove="${Math.min(index, this.habitNames.length - 1)}"]`);
            (target ?? this.contentEl.querySelector<HTMLInputElement>("#echo-onboarding-habit"))?.focus();
          }, 0);
        });
      });
    this.contentEl.createEl("p", { text: atLimit ? t("onboarding.maxHabits") : t("onboarding.habitCount", { count: this.habitNames.length }), cls: "echo-journal__muted", attr: { "aria-live": "polite" } });
    this.actions(true, t("onboarding.next"), () => { this.step += 1; this.render(); });
  }

  private renderConfirm(): void {
    this.contentEl.createEl("h2", { text: t("onboarding.confirmTitle") });
    const list = this.contentEl.createEl("dl", { cls: "echo-journal__confirm-list" });
    list.createEl("dt", { text: t("onboarding.folderLabel") }); list.createEl("dd", { text: this.folder });
    const trimmedExternal = this.externalFolder.trim();
    if (trimmedExternal) {
      list.createEl("dt", { text: t("onboarding.externalFolderLabel") });
      list.createEl("dd", {
        text: this.historicalMode === "import"
          ? t("onboarding.confirmImport", { folder: trimmedExternal })
          : t("onboarding.confirmLink", { folder: trimmedExternal }),
      });
    }
    list.createEl("dt", { text: t("onboarding.fileRuleLabel") }); list.createEl("dd", { text: this.yearFolders ? t("onboarding.yearRule") : t("onboarding.flatRule") });
    list.createEl("dt", { text: t("onboarding.dailyMoods") }); list.createEl("dd", { text: joinLocalized(this.moods.map((mood) => mood.label)) });
    list.createEl("dt", { text: t("onboarding.habitsTitle") }); list.createEl("dd", { text: this.habitNames.length ? joinLocalized(this.habitNames) : t("onboarding.notEnabled") });
    if (this.confirmError) this.contentEl.createDiv({ text: this.confirmError, cls: "echo-journal__field-error", attr: { role: "alert" } });
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const back = actions.createEl("button", { text: t("common.back"), attr: { type: "button" } });
    back.disabled = this.submitting;
    back.addEventListener("click", () => { this.step -= 1; this.render(); });
    const confirm = actions.createEl("button", { text: this.submitting ? t("editor.saving") : this.confirmError ? t("onboarding.confirmRetry") : t("onboarding.confirm"), cls: "mod-cta", attr: { type: "button" } });
    confirm.disabled = this.submitting;
    confirm.addEventListener("click", () => void this.finish());
  }

  private async finish(): Promise<void> {
    if (this.submitting) return;
    this.submitting = true; this.confirmError = ""; this.render();
    const previous = {
      journalFolder: this.plugin.settings.journalFolder,
      externalDailyNotesFolder: this.plugin.settings.externalDailyNotesFolder,
      useYearFolders: this.plugin.settings.useYearFolders,
      moodAppearance: this.plugin.settings.moodAppearance.map((mood) => ({ ...mood })),
      habits: this.plugin.settings.habits.map((habit) => ({ ...habit })),
      onboardingComplete: this.plugin.settings.onboardingComplete,
    };
    try {
      const onboardingWindow = this.modalEl.ownerDocument.defaultView;
      await this.plugin.journals.ensureFolder(this.folder);
      const externalCheck = validateExternalDailyNotesFolder(this.externalFolder, this.folder);
      const cleanExternal = externalCheck.ok ? externalCheck.normalized : "";
      this.plugin.settings.journalFolder = this.folder;
      this.plugin.settings.externalDailyNotesFolder = this.historicalMode === "link" ? cleanExternal : "";
      this.plugin.settings.useYearFolders = this.yearFolders;
      this.plugin.settings.moodAppearance = this.moods;
      if (!this.plugin.settings.habits.length) {
        for (const name of this.habitNames) this.plugin.settings.habits.push(createHabit(name, this.plugin.settings.habits));
      }
      this.plugin.settings.onboardingComplete = true;
      await this.plugin.saveSettings();

      let importedCount = 0;
      if (this.historicalMode === "import" && cleanExternal) {
        try {
          const plan = await this.plugin.journals.planHistoricalImport(cleanExternal);
          if (plan.importable.length > 0) {
            const result = await this.plugin.journals.executeHistoricalImport(plan);
            importedCount = result.imported;
          }
        } catch (importErr) {
          new Notice(t("common.loadFailed", {
            item: t("import.title"),
            error: importErr instanceof Error ? importErr.message : String(importErr),
          }), 8000);
        }
      }

      new Notice(importedCount > 0 ? tn("onboarding.savedWithImportOne", "onboarding.savedWithImport", importedCount) : t("onboarding.saved"));
      this.submitting = false;
      super.close();
      await finishOnboarding(() => this.plugin.openHome());
      const homeLeaf = this.plugin.app.workspace.getLeavesOfType(HOME_VIEW)[0];
      const homeView = homeLeaf?.view instanceof ItemView ? homeLeaf.view : null;
      const homeWindow = homeView?.contentEl.ownerDocument.defaultView;
      if (onboardingWindow && homeWindow && onboardingWindow !== homeWindow) onboardingWindow.close();
      homeWindow?.focus();
      homeWindow?.setTimeout(() => homeView?.contentEl.querySelector<HTMLElement>("h1")?.focus(), 0);
    } catch (error) {
      Object.assign(this.plugin.settings, previous);
      this.submitting = false;
      this.confirmError = t("onboarding.saveFailed", { error: error instanceof Error ? error.message : String(error) });
      this.render();
    }
  }

  private actions(showBack: boolean, nextLabel: string, next: () => void): void {
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    if (showBack) {
      const back = actions.createEl("button", { text: t("common.back"), attr: { type: "button" } }); back.addEventListener("click", () => { this.step -= 1; this.render(); });
    }
    const forward = actions.createEl("button", { text: nextLabel, cls: "mod-cta", attr: { type: "button" } }); forward.addEventListener("click", next);
  }
}

export class DiagnosticExportConfirmModal extends Modal {
  private settled = false;

  constructor(app: EchoJournalPluginApi["app"], private readonly resolve: (confirmed: boolean) => void) {
    super(app);
    this.setTitle(t("health.exportConfirmTitle"));
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__diagnostic-confirm-modal");
    this.contentEl.addClass("echo-journal", "echo-journal__diagnostic-confirm");
    this.contentEl.createEl("p", { text: t("health.exportConfirmIntro") });
    this.contentEl.createEl("h3", { text: t("health.exportIncludes") });
    const included = this.contentEl.createEl("ul");
    for (const item of t("health.exportIncludesList").split("|")) included.createEl("li", { text: item });
    this.contentEl.createEl("h3", { text: t("health.exportExcludes") });
    const excluded = this.contentEl.createEl("ul");
    for (const item of t("health.exportExcludesList").split("|")) excluded.createEl("li", { text: item });
    this.contentEl.createEl("p", { text: t("health.reviewBeforeSharing"), cls: "echo-journal__muted" });
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.addEventListener("click", () => this.finish(false));
    const confirm = actions.createEl("button", { text: t("health.exportReport"), cls: "mod-cta", attr: { type: "button" } });
    confirm.addEventListener("click", () => this.finish(true));
    window.requestAnimationFrame(() => cancel.focus());
  }

  private finish(value: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(value);
    super.close();
  }

  onClose(): void {
    if (!this.settled) {
      this.settled = true;
      this.resolve(false);
    }
    this.contentEl.empty();
  }
}

export class DuplicateModal extends Modal {
  constructor(app: EchoJournalPluginApi["app"], private readonly files: TFile[]) { super(app); this.setTitle(t("duplicate.title")); }
  onOpen(): void {
    this.contentEl.addClass("echo-journal", "echo-journal__duplicate-modal");
    const files = [...new Map(this.files.map((file) => [file.path, file])).values()].sort((a, b) => a.path.localeCompare(b.path));
    this.contentEl.createEl("p", { text: t("duplicate.count", { count: files.length }) });
    this.contentEl.createEl("p", { text: t("duplicate.guidance") });
    const list = this.contentEl.createEl("ul", { cls: "echo-journal__duplicate-list" });
    for (const file of files) {
      const item = list.createEl("li");
      item.createEl("code", { text: file.path });
      const open = item.createEl("button", { text: t("duplicate.open"), attr: { type: "button" } });
      open.addEventListener("click", () => void (async () => {
        await this.app.workspace.getLeaf("tab").openFile(file); this.close();
      })());
    }
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const close = actions.createEl("button", { text: t("common.close"), attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }
  onClose(): void { this.contentEl.empty(); }
}

export class RecoveryRequiredModal extends Modal {
  constructor(app: EchoJournalPluginApi["app"], private readonly recordCount: number, private readonly issues: string[]) {
    super(app);
    this.setTitle(t("recovery.title"));
  }

  onOpen(): void {
    this.contentEl.addClass("echo-journal", "echo-journal__recovery-modal");
    this.contentEl.createEl("p", { text: t("recovery.historicalData", { count: this.recordCount }) });
    this.contentEl.createEl("p", { text: t("recovery.nonDestructive") });
    if (this.issues.length) {
      const list = this.contentEl.createEl("ul");
      for (const issue of this.issues) list.createEl("li", { text: issue });
    }
    this.contentEl.createEl("p", { text: t("recovery.guidance"), cls: "echo-journal__muted" });
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const close = actions.createEl("button", { text: t("common.close"), attr: { type: "button" } });
    close.addEventListener("click", () => this.close());
  }

  onClose(): void { this.contentEl.empty(); }
}

export class HabitHistoryModal extends Modal {
  private month: string;
  private readonly original = new Map<LocalDate, HabitCheckState>();
  private readonly changes = new Map<LocalDate, HabitCheckState>();
  private saving = false;
  private error = "";

  constructor(
    private readonly plugin: EchoJournalPluginApi,
    private readonly habit: HabitDefinition,
    private readonly onSaved: () => void | Promise<void>,
  ) {
    super(plugin.app);
    const today = todayLocal();
    const archived = habit.archivedAt ? formatLocalDate(new Date(habit.archivedAt)) : today;
    this.month = (archived < today ? archived : today).slice(0, 7);
    this.setTitle(t("habitHistory.title", { habit: habit.label }));
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("echo-journal__habit-history-modal");
    const records = await this.plugin.journals.listRecords();
    for (const record of records) this.original.set(record.date, habitDayState(record, this.habit.habitId));
    this.render();
  }

  private maxDate(): LocalDate {
    if (!this.habit.archivedAt) return todayLocal();
    const archived = formatLocalDate(new Date(this.habit.archivedAt));
    return archived < todayLocal() ? archived : todayLocal();
  }

  private stateLabel(state: HabitCheckState): string {
    if (state === "done") return t("common.fullDone");
    if (state === "mini") return t("common.miniDone");
    return t("habit.notChecked");
  }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("echo-journal", "echo-journal__habit-history");
    this.contentEl.createEl("p", { text: t("habitHistory.intro3") });
    const legend = this.contentEl.createDiv({ cls: "echo-journal__habit-legend" });
    legend.createSpan({ text: t("habit.legendFull"), cls: "echo-journal__legend-chip is-done" });
    legend.createSpan({ text: t("habit.legendMini"), cls: "echo-journal__legend-chip is-mini" });
    legend.createSpan({ text: t("habit.legendMissed"), cls: "echo-journal__legend-chip is-not-done" });

    const controls = this.contentEl.createDiv({ cls: "echo-journal__habit-history-controls" });
    const previous = controls.createEl("button", { text: "‹", attr: { type: "button", "aria-label": t("common.previousMonth") } });
    previous.addEventListener("click", () => this.moveMonth(-1));
    const picker = controls.createEl("input", { type: "month", value: this.month, attr: { "aria-label": t("habitHistory.chooseMonth") } });
    picker.max = this.maxDate().slice(0, 7);
    picker.addEventListener("change", () => { if (picker.value) { this.month = picker.value; this.render(); } });
    const next = controls.createEl("button", { text: "›", attr: { type: "button", "aria-label": t("common.nextMonth") } });
    const nextMonth = parseLocalDate(`${this.month}-01`); nextMonth.setMonth(nextMonth.getMonth() + 1);
    next.disabled = formatLocalDate(nextMonth).slice(0, 7) > this.maxDate().slice(0, 7);
    next.addEventListener("click", () => this.moveMonth(1));

    const grid = this.contentEl.createDiv({ cls: "echo-journal__habit-history-grid", attr: { role: "grid", "aria-label": t("habitHistory.grid", { month: this.month }) } });
    for (const weekday of t("calendar.weekdays").split(",")) grid.createSpan({ text: weekday, cls: "echo-journal__habit-history-weekday", attr: { role: "columnheader" } });
    const buttons: HTMLButtonElement[] = [];
    for (const date of monthGrid(this.month)) {
      if (!date) { grid.createSpan({ cls: "echo-journal__habit-history-spacer", attr: { "aria-hidden": "true" } }); continue; }
      const allowed = date <= this.maxDate();
      const state = this.changes.get(date) ?? this.original.get(date) ?? "not_done";
      const stateCls = state === "done" ? " is-checked" : state === "mini" ? " is-mini" : " is-not-checked";
      const button = grid.createEl("button", {
        text: String(Number(date.slice(-2))),
        cls: `echo-journal__habit-history-day${stateCls}`,
        attr: {
          type: "button",
          role: "gridcell",
          "aria-pressed": state === "done" ? "true" : state === "mini" ? "mixed" : "false",
          "aria-label": t("habitHistory.dayLabel", { date: fullDate(date), state: this.stateLabel(state) }),
        },
      });
      button.disabled = !allowed || this.saving;
      button.dataset.date = date;
      button.dataset.state = state;
      if (allowed) button.addEventListener("click", () => this.toggle(date));
      button.addEventListener("keydown", (event) => this.moveFocus(event, buttons, button));
      buttons.push(button);
    }
    if (this.error) this.contentEl.createDiv({ text: this.error, cls: "echo-journal__field-error", attr: { role: "alert" } });
    const status = this.contentEl.createEl("p", { text: t("habitHistory.pending", { count: this.changes.size }), cls: "echo-journal__muted", attr: { "aria-live": "polite" } });
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.disabled = this.saving; cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", { text: this.saving ? t("editor.saving") : t("habitHistory.save"), cls: "mod-cta", attr: { type: "button" } });
    save.disabled = this.saving || this.changes.size === 0;
    save.addEventListener("click", () => void this.save());
    status.dataset.pendingChanges = String(this.changes.size);
  }

  private toggle(date: LocalDate): void {
    const original = this.original.get(date) ?? "not_done";
    const current = this.changes.get(date) ?? original;
    const next: HabitCheckState = current === "not_done" ? "done" : current === "done" ? "mini" : "not_done";
    if (next === original) this.changes.delete(date); else this.changes.set(date, next);
    this.render();
    window.requestAnimationFrame(() => this.contentEl.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)?.focus());
  }

  private moveMonth(offset: number): void {
    const date = parseLocalDate(`${this.month}-01`);
    date.setMonth(date.getMonth() + offset);
    const next = formatLocalDate(date).slice(0, 7);
    if (next <= this.maxDate().slice(0, 7)) { this.month = next; this.render(); }
  }

  private moveFocus(event: KeyboardEvent, cells: HTMLButtonElement[], current: HTMLButtonElement): void {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -cells.indexOf(current), End: cells.length - 1 - cells.indexOf(current) };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    let index = Math.max(0, Math.min(cells.length - 1, cells.indexOf(current) + offsets[event.key]!));
    const direction = offsets[event.key]! >= 0 ? 1 : -1;
    while (cells[index]?.disabled && index + direction >= 0 && index + direction < cells.length) index += direction;
    cells[index]?.focus();
  }

  private async save(): Promise<void> {
    if (this.saving || !this.changes.size) return;
    this.saving = true; this.error = ""; this.render();
    try {
      await this.plugin.saveHabitHistory(this.habit.habitId, this.changes);
      new Notice(t("habitHistory.saved"));
      await this.onSaved();
      this.saving = false;
      this.close();
    } catch (error) {
      this.saving = false;
      this.error = t("habitHistory.saveFailed", { error: error instanceof Error ? error.message : String(error) });
      this.render();
    }
  }

  onClose(): void { this.contentEl.empty(); }
}

export class CreateHabitModal extends Modal {
  private name = "";
  private miniGoal = "";
  private anchor = "";
  private error = "";
  private saving = false;

  constructor(
    private readonly plugin: EchoJournalPluginApi,
    private readonly onCreated: () => void | Promise<void>,
  ) {
    super(plugin.app);
    this.setTitle(t("createHabit.title"));
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__create-habit-modal");
    this.render();
  }

  onClose(): void { this.contentEl.empty(); }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("echo-journal", "echo-journal__create-habit");
    const activeCount = this.plugin.settings.habits.filter((h) => h.status === "active").length;
    const atLimit = activeCount >= MAX_ACTIVE_HABITS;
    let nameInput!: HTMLInputElement;

    new Setting(this.contentEl)
      .setName(t("createHabit.name"))
      .addText((text) => {
        nameInput = text.inputEl;
        text.setValue(this.name).setPlaceholder(t("createHabit.namePlaceholder")).onChange((val) => {
          this.name = val;
          this.error = "";
        });
        text.inputEl.maxLength = 120;
        text.inputEl.disabled = atLimit || this.saving;
        text.inputEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter") { event.preventDefault(); void this.submit(); }
        });
      });

    new Setting(this.contentEl)
      .setName(t("createHabit.miniGoal"))
      .setDesc(t("createHabit.miniGoalDesc"))
      .addText((text) => {
        text.setValue(this.miniGoal).setPlaceholder(t("createHabit.miniGoalPlaceholder")).onChange((val) => {
          this.miniGoal = val;
        });
        text.inputEl.maxLength = 80;
        text.inputEl.disabled = atLimit || this.saving;
      });

    new Setting(this.contentEl)
      .setName(t("createHabit.anchor"))
      .setDesc(t("createHabit.anchorDesc"))
      .addText((text) => {
        text.setValue(this.anchor).setPlaceholder(t("createHabit.anchorPlaceholder")).onChange((val) => {
          this.anchor = val;
        });
        text.inputEl.maxLength = 120;
        text.inputEl.disabled = atLimit || this.saving;
      });

    if (atLimit) {
      this.contentEl.createDiv({ text: t("error.habitLimit"), cls: "echo-journal__field-error", attr: { role: "alert" } });
    } else if (this.error) {
      this.contentEl.createDiv({ text: this.error, cls: "echo-journal__field-error", attr: { role: "alert" } });
    }

    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.disabled = this.saving;
    cancel.addEventListener("click", () => this.close());
    const createBtn = actions.createEl("button", {
      text: this.saving ? t("editor.saving") : t("createHabit.create"),
      cls: "mod-cta",
      attr: { type: "button" },
    });
    createBtn.disabled = atLimit || this.saving;
    createBtn.addEventListener("click", () => void this.submit());

    window.requestAnimationFrame(() => nameInput?.focus());
  }

  private async submit(): Promise<void> {
    if (this.saving) return;
    try {
      const existingNames = this.plugin.settings.habits
        .filter((h) => h.status === "active")
        .map((h) => h.label);
      const label = validateNewHabitLabel(this.name, existingNames);
      const habit = createHabit(label, this.plugin.settings.habits, new Date(), {
        miniGoal: this.miniGoal,
        anchor: this.anchor,
      });
      this.saving = true;
      this.plugin.settings.habits.push(habit);
      await this.plugin.saveSettings();
      new Notice(t("settings.habitAdded"));
      await this.onCreated();
      this.saving = false;
      this.close();
    } catch (caught) {
      this.saving = false;
      this.error = caught instanceof Error ? caught.message : String(caught);
      this.render();
    }
  }
}

export class SaveReviewNoteModal extends Modal {
  private folder: string;
  private fileName: string;
  private saving = false;
  private savedPath = "";
  private error = "";

  constructor(
    private readonly plugin: EchoJournalPluginApi,
    defaultFileName: string,
    private readonly markdownContent: string,
  ) {
    super(plugin.app);
    this.folder = plugin.settings.reviewSaveFolder
      ?? `${plugin.settings.journalFolder.replace(/\/$/, "")}/${t("report.saveReviewDefaultFolder")}`;
    this.fileName = defaultFileName;
    this.setTitle(t("report.saveReviewTitle"));
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__save-review-modal");
    this.render();
  }

  onClose(): void { this.contentEl.empty(); }

  private previewPath(): string {
    const cleanFolder = this.folder.trim().replace(/^\/+|\/+$/g, "");
    const cleanName = (this.fileName.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\.md$/i, "").trim() || "mood-review");
    return cleanFolder ? `${cleanFolder}/${cleanName}.md` : `${cleanName}.md`;
  }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("echo-journal", "echo-journal__save-review");

    if (this.savedPath) {
      this.contentEl.createEl("p", { text: t("report.saveReviewSaved", { path: this.savedPath }) });
      const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
      const closeBtn = actions.createEl("button", { text: t("common.close"), attr: { type: "button" } });
      closeBtn.addEventListener("click", () => this.close());
      const openBtn = actions.createEl("button", { text: t("common.openNote"), cls: "mod-cta", attr: { type: "button" } });
      openBtn.addEventListener("click", () => {
        const path = this.savedPath;
        this.close();
        void this.plugin.openExternalNote(path);
      });
      return;
    }

    let folderInput!: HTMLInputElement;
    const previewEl = this.contentEl.createEl("p", { cls: "echo-journal__muted echo-journal__save-review-preview" });
    const refreshPreview = (): void => {
      previewEl.setText(t("report.saveReviewPreview", { path: this.previewPath() }));
    };

    const folderSetting = new Setting(this.contentEl)
      .setName(t("report.saveReviewFolder"))
      .setDesc(t("report.saveReviewFolderDesc"))
      .addText((text) => {
        folderInput = text.inputEl;
        text.setValue(this.folder).onChange((val) => {
          this.folder = val;
          this.error = "";
          refreshPreview();
        });
        text.inputEl.disabled = this.saving;
      })
      .addButton((btn) => btn
        .setButtonText(t("settings.chooseFolder"))
        .setTooltip(t("settings.browseFolder"))
        .onClick(() => new VaultFolderPickerModal(this.plugin.app, (picked) => {
          this.folder = picked.path;
          folderInput.value = picked.path;
          this.error = "";
          refreshPreview();
        }).open()));
    folderSetting.settingEl.addClass("echo-journal__folder-setting");

    new Setting(this.contentEl)
      .setName(t("report.saveReviewFileName"))
      .addText((text) => {
        text.setValue(this.fileName).onChange((val) => {
          this.fileName = val;
          this.error = "";
          refreshPreview();
        });
        text.inputEl.disabled = this.saving;
      });

    // Move preview below the form fields
    this.contentEl.appendChild(previewEl);
    refreshPreview();

    if (this.error) {
      this.contentEl.createDiv({ text: this.error, cls: "echo-journal__field-error", attr: { role: "alert" } });
    }

    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.disabled = this.saving;
    cancel.addEventListener("click", () => this.close());
    const save = actions.createEl("button", {
      text: this.saving ? t("editor.saving") : t("report.saveReviewConfirm"),
      cls: "mod-cta",
      attr: { type: "button" },
    });
    save.disabled = this.saving;
    save.addEventListener("click", () => void this.save());
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    if (this.folder.includes("..") || this.folder.startsWith("/")) {
      this.error = t("settings.safeFolder");
      this.render();
      return;
    }
    this.saving = true;
    this.error = "";
    this.render();
    try {
      const file = await this.plugin.journals.saveReviewNote(this.folder, this.fileName, this.markdownContent);
      const cleanFolder = this.folder.trim().replace(/^\/+|\/+$/g, "");
      if (cleanFolder !== (this.plugin.settings.reviewSaveFolder ?? "")) {
        this.plugin.settings.reviewSaveFolder = cleanFolder || undefined;
        await this.plugin.saveSettings();
      }
      this.savedPath = file.path;
      this.saving = false;
      new Notice(t("report.saveReviewSaved", { path: file.path }));
      this.render();
    } catch (caught) {
      this.saving = false;
      this.error = caught instanceof Error ? caught.message : String(caught);
      this.render();
    }
  }
}

export class ImportHistoricalModal extends Modal {
  private sourceFolder: string;
  private scanning = false;
  private scanError = "";
  private plan?: HistoricalImportPlan;
  private importing = false;
  private progressDone = 0;
  private progressTotal = 0;
  private progressEl?: HTMLElement;
  private result?: HistoricalImportResult;
  private importError = "";
  private scanSequence = 0;
  private sourceInputEl?: HTMLInputElement;

  constructor(
    private readonly plugin: EchoJournalPluginApi,
    private readonly onImported?: () => void | Promise<void>,
    initialFolder = "",
  ) {
    super(plugin.app);
    this.sourceFolder = initialFolder;
    this.setTitle(t("import.title"));
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__import-modal");
    this.render();
    if (this.sourceFolder.trim()) void this.scan();
  }

  close(): void {
    if (this.importing) return;
    super.close();
  }

  onClose(): void {
    this.progressEl = undefined;
    this.sourceInputEl = undefined;
    this.contentEl.empty();
  }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("echo-journal", "echo-journal__import-body");
    this.progressEl = undefined;
    this.sourceInputEl = undefined;

    if (this.result) {
      const hasIssues = this.result.failed.length > 0;
      const summaryText = hasIssues
        ? t("import.doneWithIssues", {
          imported: this.result.imported,
          skipped: this.result.skipped,
          failed: this.result.failed.length,
        })
        : tn("import.doneOne", "import.done", this.result.imported, { imported: this.result.imported });
      this.contentEl.createEl("p", {
        text: summaryText,
        cls: "echo-journal__import-result",
      });
      if (this.result.failed.length > 0) {
        const list = this.contentEl.createEl("ul", { cls: "echo-journal__import-fail-list" });
        for (const item of this.result.failed.slice(0, 10)) {
          list.createEl("li", { text: `${item.path}: ${item.error}` });
        }
      }
      const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
      const doneBtn = actions.createEl("button", { text: t("import.finishBtn"), cls: "mod-cta", attr: { type: "button" } });
      doneBtn.addEventListener("click", () => this.close());
      return;
    }

    this.contentEl.createEl("p", { text: t("import.intro"), cls: "echo-journal__muted" });

    let sourceInput!: HTMLInputElement;
    const sourceRow = new Setting(this.contentEl)
      .setName(t("import.sourceLabel"))
      .addText((text) => {
        sourceInput = text.inputEl;
        this.sourceInputEl = sourceInput;
        sourceInput.autocomplete = "off";
        sourceInput.spellcheck = false;
        text.setValue(this.sourceFolder).setPlaceholder(t("import.sourcePlaceholder")).onChange((val) => {
          this.sourceFolder = val;
          this.scanError = "";
          this.plan = undefined;
        });
        sourceInput.addEventListener("change", () => {
          this.sourceFolder = sourceInput.value;
          this.scanError = "";
        });
        sourceInput.disabled = this.importing;
        sourceInput.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void this.scan();
          }
        });
      })
      .addButton((btn) => {
        btn.setButtonText(t("settings.chooseFolder")).setTooltip(t("settings.browseFolder"));
        btn.setDisabled(this.importing);
        btn.onClick(() => new VaultFolderPickerModal(this.plugin.app, (picked) => {
          this.sourceFolder = picked.path;
          sourceInput.value = picked.path;
          this.scanError = "";
          void this.scan();
        }).open());
      })
      .addButton((btn) => {
        btn.setButtonText(t("import.scan"));
        btn.setDisabled(this.importing || this.scanning);
        btn.onClick(() => void this.scan());
      });
    sourceRow.settingEl.addClass("echo-journal__folder-setting");

    if (this.scanning) {
      this.contentEl.createEl("p", { text: t("import.scanning"), cls: "echo-journal__muted", attr: { role: "status" } });
    }
    if (this.scanError) {
      this.contentEl.createDiv({ text: this.scanError, cls: "echo-journal__field-error", attr: { role: "alert" } });
    }
    if (this.importError) {
      this.contentEl.createDiv({ text: this.importError, cls: "echo-journal__field-error", attr: { role: "alert" } });
    }

    if (this.plan && !this.scanning) {
      const stats = this.contentEl.createDiv({ cls: "echo-journal__import-stats" });
      stats.createDiv({ text: tn("import.statScannedOne", "import.statScanned", this.plan.totalScanned), cls: "echo-journal__import-stat" });
      stats.createDiv({ text: t("import.statReady", { count: this.plan.importable.length }), cls: "echo-journal__import-stat is-ready" });
      if (this.plan.existingSkipped.length > 0) {
        stats.createDiv({ text: t("import.statExisting", { count: this.plan.existingSkipped.length }), cls: "echo-journal__import-stat" });
      }
      if (this.plan.duplicateSkipped.length > 0) {
        stats.createDiv({ text: t("import.statDuplicates", { count: this.plan.duplicateSkipped.length }), cls: "echo-journal__import-stat" });
      }
      if (this.plan.unrecognized.length > 0) {
        stats.createDiv({ text: t("import.statUnrecognized", { count: this.plan.unrecognized.length }), cls: "echo-journal__import-stat" });
      }

      if (this.plan.duplicateSkipped.length > 0) {
        const details = this.contentEl.createEl("details", { cls: "echo-journal__import-details" });
        details.createEl("summary", { text: t("import.duplicateDetails", { count: this.plan.duplicateSkipped.length }) });
        const ul = details.createEl("ul");
        for (const dup of this.plan.duplicateSkipped.slice(0, 20)) {
          ul.createEl("li", { text: t("import.duplicateRow", { date: dup.date, winner: dup.winnerPath, skipped: dup.skippedPath }) });
        }
      }

      if (this.plan.unrecognized.length > 0) {
        const details = this.contentEl.createEl("details", { cls: "echo-journal__import-details" });
        details.createEl("summary", { text: t("import.unrecognizedDetails", { count: this.plan.unrecognized.length }) });
        const ul = details.createEl("ul");
        for (const skipped of this.plan.unrecognized.slice(0, 20)) {
          ul.createEl("li", { text: skipped.sourcePath });
        }
      }

      if (this.plan.importable.length > 0) {
        this.contentEl.createEl("p", {
          text: t("import.reassurance", { folder: this.plugin.settings.journalFolder }),
          cls: "echo-journal__muted",
        });
      } else {
        this.contentEl.createEl("p", { text: t("import.noneReady"), cls: "echo-journal__muted" });
      }
    }

    if (this.importing) {
      this.progressEl = this.contentEl.createEl("p", {
        text: t("import.importing", { done: this.progressDone, total: this.progressTotal }),
        cls: "echo-journal__muted",
        attr: { role: "status", "aria-live": "polite" },
      });
    }

    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.disabled = this.importing;
    cancel.addEventListener("click", () => this.close());
    const startCount = this.plan?.importable.length ?? 0;
    const importBtn = actions.createEl("button", {
      text: this.importing
        ? t("import.importing", { done: this.progressDone, total: this.progressTotal })
        : tn("import.startOne", "import.start", startCount),
      cls: "mod-cta",
      attr: { type: "button" },
    });
    importBtn.disabled = this.importing || this.scanning || startCount === 0;
    importBtn.addEventListener("click", () => void this.runImport());
  }

  private async scan(): Promise<void> {
    if (this.importing) return;
    if (this.sourceInputEl) {
      this.sourceFolder = this.sourceInputEl.value;
    }
    const trimmed = this.sourceFolder.trim();
    if (!trimmed) {
      this.plan = undefined;
      this.scanError = "";
      this.render();
      return;
    }
    const seq = ++this.scanSequence;
    this.scanning = true;
    this.scanError = "";
    this.importError = "";
    this.render();
    try {
      const plan = await this.plugin.journals.planHistoricalImport(trimmed);
      if (seq !== this.scanSequence) return;
      this.plan = plan;
      this.scanning = false;
      this.render();
    } catch (caught) {
      if (seq !== this.scanSequence) return;
      this.plan = undefined;
      this.scanning = false;
      this.scanError = caught instanceof Error ? caught.message : String(caught);
      this.render();
    }
  }

  private async runImport(): Promise<void> {
    if (this.importing || !this.plan || !this.plan.importable.length) return;
    this.importing = true;
    this.importError = "";
    this.progressDone = 0;
    this.progressTotal = this.plan.importable.length;
    this.render();
    try {
      const res = await this.plugin.journals.executeHistoricalImport(this.plan, (done, total) => {
        this.progressDone = done;
        this.progressTotal = total;
        this.progressEl?.setText(t("import.importing", { done, total }));
      });
      this.importing = false;
      this.result = res;
      this.plugin.refreshOpenViews();
      await this.onImported?.();
      this.render();
    } catch (caught) {
      this.importing = false;
      this.importError = caught instanceof Error ? caught.message : String(caught);
      this.render();
    }
  }
}

export interface ConfirmActionOptions {
  title: string;
  message: string;
  confirmLabel: string;
  warning?: boolean;
  secondaryAction?: {
    label: string;
    cta?: boolean;
    onChoose: () => void | Promise<void>;
  };
  resolve: (confirmed: boolean) => void;
}

export class ConfirmActionModal extends Modal {
  private settled = false;

  constructor(app: EchoJournalPluginApi["app"], private readonly options: ConfirmActionOptions) {
    super(app);
    this.setTitle(options.title);
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__confirm-modal");
    this.contentEl.addClass("echo-journal", "echo-journal__confirm-body");
    this.contentEl.createEl("p", { text: this.options.message });
    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancel = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancel.addEventListener("click", () => this.finish(false));
    if (this.options.secondaryAction) {
      const secondary = this.options.secondaryAction;
      const secondaryBtn = actions.createEl("button", {
        text: secondary.label,
        cls: secondary.cta ? "mod-cta" : "",
        attr: { type: "button" },
      });
      secondaryBtn.addEventListener("click", () => {
        this.finish(false);
        void secondary.onChoose();
      });
    }
    const confirm = actions.createEl("button", {
      text: this.options.confirmLabel,
      cls: this.options.warning ? "mod-warning" : "mod-cta",
      attr: { type: "button" },
    });
    confirm.addEventListener("click", () => this.finish(true));
    window.requestAnimationFrame(() => cancel.focus());
  }

  private finish(confirmed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.options.resolve(confirmed);
    super.close();
  }

  onClose(): void {
    if (!this.settled) {
      this.settled = true;
      this.options.resolve(false);
    }
    this.contentEl.empty();
  }
}

export interface ChangeEntryDateModalOptions {
  view?: MarkdownView;
  onChanged?: (result: ChangeEntryDateResult) => void | Promise<void>;
}

export class ChangeEntryDateModal extends Modal {
  private submitting = false;
  private inspectSequence = 0;
  private inspectTimer: number | undefined;
  private dateInputEl: HTMLInputElement | undefined;
  private previewEl: HTMLElement | undefined;
  private mergeNoteEl: HTMLElement | undefined;
  private errorEl: HTMLElement | undefined;
  private confirmBtn: HTMLButtonElement | undefined;

  constructor(
    private readonly plugin: EchoJournalPluginApi,
    private readonly file: TFile,
    private readonly currentDate: LocalDate,
    private readonly options: ChangeEntryDateModalOptions = {},
  ) {
    super(plugin.app);
    this.setTitle(t("changeDate.title"));
  }

  close(): void {
    if (this.submitting) return;
    super.close();
  }

  onOpen(): void {
    this.modalEl.addClass("echo-journal__change-date-modal");
    this.contentEl.addClass("echo-journal", "echo-journal__change-date-body");

    this.contentEl.createEl("p", {
      text: t("changeDate.intro", { date: fullDate(this.currentDate) }),
      cls: "echo-journal__muted",
    });

    const today = todayLocal();
    const defaultTarget = addDays(this.currentDate, -1);

    const setting = new Setting(this.contentEl).setName(t("changeDate.targetLabel"));
    const input = setting.controlEl.createEl("input", {
      type: "date",
      cls: "echo-journal__change-date-input",
      attr: {
        max: today,
        "aria-label": t("changeDate.targetLabel"),
      },
    });
    input.value = defaultTarget;
    this.dateInputEl = input;

    this.previewEl = this.contentEl.createDiv({ cls: "echo-journal__change-date-preview echo-journal__path" });
    this.previewEl.hidden = true;

    this.mergeNoteEl = this.contentEl.createDiv({
      cls: "echo-journal__change-date-merge-note",
      attr: { role: "status", "aria-live": "polite" },
    });
    this.mergeNoteEl.hidden = true;

    this.errorEl = this.contentEl.createDiv({
      cls: "echo-journal__field-error",
      attr: { role: "alert", "aria-live": "assertive" },
    });
    this.errorEl.hidden = true;

    const actions = this.contentEl.createDiv({ cls: "echo-journal__modal-actions" });
    const cancelBtn = actions.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => this.close());

    const confirmBtn = actions.createEl("button", {
      text: t("changeDate.confirm"),
      cls: "mod-cta",
      attr: { type: "button" },
    });
    confirmBtn.disabled = true;
    this.confirmBtn = confirmBtn;

    const scheduleInspect = (immediate = false): void => {
      if (this.inspectTimer !== undefined) {
        window.clearTimeout(this.inspectTimer);
        this.inspectTimer = undefined;
      }
      if (immediate) {
        void this.runInspection();
      } else {
        this.inspectTimer = window.setTimeout(() => {
          this.inspectTimer = undefined;
          void this.runInspection();
        }, 80);
      }
    };

    input.addEventListener("input", () => scheduleInspect(false));
    input.addEventListener("change", () => scheduleInspect(true));
    confirmBtn.addEventListener("click", () => void this.submit());

    scheduleInspect(true);
    window.requestAnimationFrame(() => input.focus());
  }

  onClose(): void {
    if (this.inspectTimer !== undefined) {
      window.clearTimeout(this.inspectTimer);
      this.inspectTimer = undefined;
    }
    this.inspectSequence += 1;
    this.contentEl.empty();
  }

  private async runInspection(): Promise<ChangeEntryDateInspection | null> {
    const candidate = this.dateInputEl?.value.trim() ?? "";
    const sequence = ++this.inspectSequence;
    if (this.confirmBtn) this.confirmBtn.disabled = true;
    if (this.previewEl) this.previewEl.hidden = true;
    if (this.mergeNoteEl) this.mergeNoteEl.hidden = true;
    if (this.errorEl) {
      this.errorEl.hidden = true;
      this.errorEl.setText("");
    }
    let inspection: ChangeEntryDateInspection;
    try {
      inspection = await this.plugin.journals.inspectDateChange(this.file, this.currentDate, candidate);
    } catch (error) {
      if (sequence !== this.inspectSequence) return null;
      if (this.errorEl) {
        this.errorEl.setText(error instanceof Error ? error.message : String(error));
        this.errorEl.hidden = false;
      }
      return null;
    }
    if (sequence !== this.inspectSequence) return null;
    if (!inspection.ok) {
      if (this.errorEl) {
        this.errorEl.setText(inspection.message);
        this.errorEl.hidden = false;
      }
      return inspection;
    }
    if (this.previewEl) {
      this.previewEl.setText(t("changeDate.previewPath", { path: inspection.targetPath }));
      this.previewEl.hidden = false;
    }
    if (inspection.mergesRecordOnly && this.mergeNoteEl) {
      const noteText = inspection.targetRecordOnlyDoneCount > 0
        ? tn("changeDate.mergeHabitNoteOne", "changeDate.mergeHabitNote", inspection.targetRecordOnlyDoneCount)
        : t("changeDate.mergeHabitNoteGeneric");
      this.mergeNoteEl.setText(noteText);
      this.mergeNoteEl.hidden = false;
    }
    if (this.confirmBtn && !this.submitting) {
      this.confirmBtn.disabled = false;
    }
    return inspection;
  }

  private async submit(): Promise<void> {
    if (this.submitting) return;
    const candidate = this.dateInputEl?.value.trim() ?? "";
    const inspection = await this.runInspection();
    if (!inspection || !inspection.ok) {
      if (inspection && !inspection.ok && inspection.reason === "duplicate_target" && inspection.duplicateFiles) {
        this.plugin.showDuplicateFiles(inspection.duplicateFiles);
      }
      return;
    }
    this.submitting = true;
    if (this.dateInputEl) this.dateInputEl.disabled = true;
    if (this.confirmBtn) {
      this.confirmBtn.disabled = true;
      this.confirmBtn.setText(t("changeDate.moving"));
    }
    try {
      const result = await this.plugin.changeEntryDate(this.file, this.currentDate, candidate, {
        view: this.options.view,
      });
      new Notice(
        result.mergedRecordOnly
          ? t("changeDate.doneMerged", { date: fullDate(result.targetDate) })
          : t("changeDate.done", { date: fullDate(result.targetDate) }),
      );
      this.submitting = false;
      await this.options.onChanged?.(result);
      super.close();
    } catch (error) {
      this.submitting = false;
      if (this.dateInputEl) this.dateInputEl.disabled = false;
      if (this.confirmBtn) {
        this.confirmBtn.disabled = false;
        this.confirmBtn.setText(t("changeDate.confirm"));
      }
      if (error instanceof DuplicateJournalDateError) {
        this.plugin.showDuplicateFiles(error.files);
      }
      if (this.errorEl) {
        this.errorEl.setText(error instanceof Error ? error.message : String(error));
        this.errorEl.hidden = false;
      }
    }
  }
}
