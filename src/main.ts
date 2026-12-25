import { MarkdownView, moment, Notice, Plugin, TFile, type ViewState, type WorkspaceLeaf } from "obsidian";
import type { LocalDate, SourceRoute } from "./domain/models";
import { todayLocal } from "./domain/date";
import { extendTrackingOrigin, removeHabitDefinition } from "./domain/habits";
import { normalizeHabitCheckState, type HabitCheckValue } from "./domain/habit-records";
import { resolveStartupAction } from "./domain/startup";
import { AiEchoService } from "./services/ai-echo-service";
import { EchoService, type EchoKind } from "./services/echo-service";
import { EditorControlsService } from "./services/editor-controls";
import { ExportService } from "./services/export-service";
import { DuplicateJournalDateError, JournalService, type ChangeEntryDateResult } from "./services/journal-service";
import { loadSettings, migrateSettings } from "./services/settings";
import { RecoveryService } from "./services/recovery-service";
import { EchoJournalSettingTab } from "./settings/settings-tab";
import { EchoView } from "./views/echo-view";
import { EntryView } from "./views/entry-view";
import { HabitView } from "./views/habit-view";
import { HomeView } from "./views/home-view";
import { DuplicateModal, OnboardingModal, RecoveryRequiredModal } from "./views/modals";
import { ReportView } from "./views/report-view";
import { ECHO_VIEW, ENTRY_VIEW, HABIT_VIEW, HOME_VIEW, REPORT_VIEW } from "./views/view-constants";
import type { EchoJournalPluginApi } from "./plugin-api";
import { resolveLocale, setLocale, t, type AppLocale } from "./i18n";
import { QuickJournalProtocolService } from "./services/protocol-service";
import { HealthCheckService } from "./services/health-check-service";
import { DiagnosticExportService } from "./services/diagnostic-export-service";

const PLUGIN_VIEW_TYPES = [HOME_VIEW, ECHO_VIEW, REPORT_VIEW, ENTRY_VIEW, HABIT_VIEW] as const;

interface NavigationSnapshot {
  type: string;
  state: Record<string, unknown>;
  scrollTop: number;
}

export default class EchoJournalPlugin extends Plugin implements EchoJournalPluginApi {
  settings = loadSettings(undefined);
  journals!: JournalService;
  echoes!: EchoService;
  aiEchoes!: AiEchoService;
  exporter!: ExportService;
  health!: HealthCheckService;
  diagnosticExporter!: DiagnosticExportService;
  private editorControls!: EditorControlsService;
  private duplicateModal?: DuplicateModal;
  private onboardingModal?: OnboardingModal;
  private recoveryModal?: RecoveryRequiredModal;
  private recovery!: RecoveryService;
  private startupRequiresRecovery = false;
  private quickJournal!: QuickJournalProtocolService;
  private navigationLeaf?: WorkspaceLeaf;
  private readonly navigationHistory: NavigationSnapshot[] = [];
  private lastEchoBrowseState?: { mode: "today" | "past"; date?: LocalDate; month?: string };
  private readonly settingsListeners = new Set<() => void>();
  private systemLocale: AppLocale = "en";
  private unloaded = false;

  async onload(): Promise<void> {
    this.systemLocale = resolveLocale(moment.locale());
    setLocale(this.systemLocale);
    this.recovery = new RecoveryService(this.app);
    let rawData: unknown;
    const startupIssues: string[] = [];
    try { rawData = await this.loadData(); } catch (error) { startupIssues.push(error instanceof Error ? error.message : String(error)); }
    const migration = migrateSettings(rawData);
    let settingsSourceValid = migration.recoverable;
    let restoredFromRecovery = false;
    this.settings = migration.settings;
    if (!settingsSourceValid) {
      const recovered = await this.recovery.load();
      startupIssues.push(...migration.issues, ...recovered.issues);
      if (recovered.settings) {
        this.settings = recovered.settings;
        settingsSourceValid = true;
        restoredFromRecovery = true;
      }
    }
    this.applyLanguagePreference();
    this.journals = new JournalService(this.app, () => this.settings);
    this.journals.start((ref) => this.registerEvent(ref));
    this.aiEchoes = new AiEchoService(this.app, this.journals, () => this.settings);
    this.echoes = new EchoService(this.journals, () => this.settings, this.aiEchoes);
    this.exporter = new ExportService(this.app, this.journals, () => this.settings);
    this.health = new HealthCheckService(this.app, () => this.settings);
    this.diagnosticExporter = new DiagnosticExportService(this.app, this.journals, () => this.settings, this.manifest.version);
    this.editorControls = new EditorControlsService(this);
    this.quickJournal = new QuickJournalProtocolService({
      isSetupComplete: () => this.settings.onboardingComplete,
      openSetup: () => {
        new Notice(t("protocol.setupRequired"));
        this.openOnboarding();
      },
      openToday: async () => this.runWhenLayoutReady(() => this.openEditor(todayLocal())),
      unknownAction: () => new Notice(t("error.unknownProtocolAction")),
    });
    this.registerObsidianProtocolHandler("echo-journal", (params) => { void this.quickJournal.handle(params); });

    this.registerView(HOME_VIEW, (leaf) => new HomeView(leaf, this));
    this.registerView(ECHO_VIEW, (leaf) => new EchoView(leaf, this));
    this.registerView(REPORT_VIEW, (leaf) => new ReportView(leaf, this));
    this.registerView(ENTRY_VIEW, (leaf) => new EntryView(leaf, this));
    this.registerView(HABIT_VIEW, (leaf) => new HabitView(leaf, this));
    this.addSettingTab(new EchoJournalSettingTab(this));

    this.addRibbonIcon("book-heart", t("ribbon.open"), () => void this.openHome());
    this.addCommand({ id: "open-home", name: t("command.openHome"), callback: () => void this.openHome() });
    this.addCommand({ id: "write-today", name: t("command.writeToday"), callback: () => void this.quickJournal.writeToday() });
    this.addCommand({ id: "open-echo", name: t("command.openEcho"), callback: () => void this.openEcho() });
    this.addCommand({ id: "open-mood-report", name: t("command.openMoodReport"), callback: () => void this.openReport() });
    this.addCommand({ id: "open-habit-report", name: t("command.openHabitReport"), callback: () => void this.openHabitStats() });
    this.editorControls.start();

    // Do not hold Obsidian's plugin loader open while scanning the Vault. Large
    // mobile Vaults can contain slow or not-yet-local files; views and commands
    // must register before recovery discovery starts.
    this.app.workspace.onLayoutReady(() => {
      void this.aiEchoes.ensureLoaded();
      void this.finishStartup(settingsSourceValid, migration, restoredFromRecovery, startupIssues);
    });
  }

  private async finishStartup(
    settingsSourceValid: boolean,
    migration: { migrated: boolean },
    restoredFromRecovery: boolean,
    startupIssues: string[],
  ): Promise<void> {
    let managed = { count: 0, inFolderCount: 0, habitIds: [] as string[], inFolderHabitIds: [] as string[] };
    let discoveryFailed = false;
    try {
      managed = await this.journals.managedMarkdownSummary({ exhaustive: !settingsSourceValid });
    } catch (error) {
      discoveryFailed = true;
      const message = error instanceof Error ? error.message : String(error);
      startupIssues.push(message);
      console.error("[Echo-Journal] Startup discovery failed", error);
    }
    if (this.unloaded) return;
    const knownIds = new Set(this.settings.habits.map((habit) => habit.habitId));
    const action = resolveStartupAction({
      settingsSourceValid,
      onboardingComplete: this.settings.onboardingComplete,
      knownHabitIds: knownIds,
      managed,
      discoveryFailed,
    });
    if (action.kind === "recovery") {
      this.startupRequiresRecovery = true;
      if (action.missingHabitIds.length) {
        startupIssues.push(t("recovery.unknownHabitIds", { ids: action.missingHabitIds.join(", ") }));
      }
    } else if (settingsSourceValid) {
      const shouldConverge = action.kind === "converge-onboarding";
      try {
        if (shouldConverge) {
          this.settings.onboardingComplete = true;
          await this.saveSettings();
        } else if (migration.migrated || restoredFromRecovery) await this.saveSettings();
      } catch (error) {
        startupIssues.push(error instanceof Error ? error.message : String(error));
        new Notice(t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), 10000);
      }
    }

    if (this.unloaded) return;
    if (action.kind === "recovery") {
      this.recoveryModal = new RecoveryRequiredModal(this.app, action.managedCount, startupIssues);
      this.recoveryModal.open();
    } else if (action.kind === "onboarding") {
      this.openOnboarding();
    }
  }

  onunload(): void {
    this.unloaded = true;
    this.aiEchoes?.pauseIndexing();
    this.duplicateModal?.close();
    this.onboardingModal?.close();
    this.recoveryModal?.close();
    this.editorControls.dispose();
    this.settingsListeners.clear();
    this.navigationLeaf = undefined;
    this.navigationHistory.length = 0;
    this.lastEchoBrowseState = undefined;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.notifySettingsChanged();
  }

  onSettingsChanged(listener: () => void): () => void {
    this.settingsListeners.add(listener);
    return () => { this.settingsListeners.delete(listener); };
  }

  private notifySettingsChanged(): void {
    for (const listener of this.settingsListeners) {
      try { listener(); } catch (error) { console.warn("[Echo-Journal] Settings listener error", error); }
    }
  }

  async saveHabitHistory(habitId: string, changes: ReadonlyMap<LocalDate, HabitCheckValue>): Promise<void> {
    const habit = this.settings.habits.find((candidate) => candidate.habitId === habitId);
    if (!habit) throw new Error(t("error.unknownHabit"));
    const previous = { ...habit };
    const earliestChecked = [...changes]
      .filter(([, state]) => normalizeHabitCheckState(state) !== "not_done")
      .map(([date]) => date)
      .sort()[0];
    if (earliestChecked) Object.assign(habit, extendTrackingOrigin(habit, earliestChecked));
    const transaction = await this.journals.applyHabitHistory(habit, changes);
    try {
      await this.saveSettings();
    } catch (error) {
      Object.assign(habit, previous);
      await transaction.rollback();
      throw error;
    }
  }

  async deleteHabit(habitId: string): Promise<void> {
    const exists = this.settings.habits.some((candidate) => candidate.habitId === habitId);
    if (!exists) throw new Error(t("error.unknownHabit"));
    await this.journals.purgeHabitRecords(habitId);
    this.settings.habits = removeHabitDefinition(this.settings.habits, habitId);
    if (this.settings.habitReportColors && Object.prototype.hasOwnProperty.call(this.settings.habitReportColors, habitId)) {
      delete this.settings.habitReportColors[habitId];
    }
    await this.saveSettings();
  }

  async changeEntryDate(
    file: TFile,
    fromDate: LocalDate,
    targetDate: LocalDate,
    options: { view?: MarkdownView } = {},
  ): Promise<ChangeEntryDateResult> {
    const viewsToSave = new Set<MarkdownView>();
    if (options.view && options.view.file?.path === file.path) {
      viewsToSave.add(options.view);
    }
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const mdView = leaf.view;
      if (mdView instanceof MarkdownView && mdView.file?.path === file.path) {
        viewsToSave.add(mdView);
      }
    }
    for (const mdView of viewsToSave) {
      await mdView.save();
    }

    const result = await this.journals.changeEntryDate(file, fromDate, targetDate);

    if (result.mergedHabitsDone.length > 0) {
      const doneSet = new Set(result.mergedHabitsDone);
      let settingsChanged = false;
      const previousHabits = this.settings.habits.map((habit) => ({ ...habit }));
      this.settings.habits = this.settings.habits.map((habit) => {
        if (!doneSet.has(habit.habitId)) return habit;
        const extended = extendTrackingOrigin(habit, result.targetDate);
        if (extended !== habit) settingsChanged = true;
        return extended;
      });
      if (settingsChanged) {
        try {
          await this.saveSettings();
        } catch (error) {
          this.settings.habits = previousHabits;
          new Notice(t("common.saveFailed", { error: error instanceof Error ? error.message : String(error) }), 8000);
        }
      }
    }

    this.aiEchoes.onEntryDateChanged(result.oldPath, result.newPath, result.targetDate);
    await this.editorControls.onEntryDateChanged(
      result.oldPath,
      result.newPath,
      result.targetDate,
      result.mergedHabitsDone,
      result.mergedHabitsMini,
    );

    for (const leaf of this.app.workspace.getLeavesOfType(ENTRY_VIEW)) {
      const state = leaf.view.getState();
      if (state && typeof state === "object" && state.date === result.fromDate) {
        await leaf.view.setState({ ...state, date: result.targetDate }, { history: false });
      }
    }
    for (const leaf of this.app.workspace.getLeavesOfType(HOME_VIEW)) {
      const state = leaf.view.getState();
      if (state && typeof state === "object" && state.selected === result.fromDate) {
        await leaf.view.setState({
          ...state,
          selected: result.targetDate,
          month: result.targetDate.slice(0, 7),
          weekAnchor: result.targetDate,
        }, { history: false });
      }
    }
    if (this.lastEchoBrowseState?.date === result.fromDate) {
      this.lastEchoBrowseState = {
        mode: result.targetDate === todayLocal() ? "today" : "past",
        date: result.targetDate,
        month: result.targetDate.slice(0, 7),
      };
    }

    this.refreshOpenViews();
    return result;
  }

  applyLanguagePreference(): void {
    setLocale(this.settings.language === "system" ? this.systemLocale : this.settings.language);
    this.refreshOpenPluginViews();
  }

  refreshOpenViews(): void {
    this.refreshOpenPluginViews();
  }

  private refreshOpenPluginViews(): void {
    if (!this.journals || !this.app?.workspace) return;
    for (const viewType of PLUGIN_VIEW_TYPES) {
      for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
        const displayText = leaf.view.getDisplayText();
        const headerLeaf = leaf as WorkspaceLeaf & { updateHeader?: () => void };
        headerLeaf.updateHeader?.();
        const headerTitle = leaf.view.containerEl.querySelector<HTMLElement>(".view-header-title");
        if (headerTitle) headerTitle.setText(displayText);
        const state = leaf.view.getState();
        void leaf.view.setState(state, { history: false });
      }
    }
    void this.editorControls?.refresh(true);
  }

  showDuplicateFiles(files: TFile[]): void {
    const unique = [...new Map(files.map((file) => [file.path, file])).values()]
      .sort((a, b) => a.path.localeCompare(b.path));
    new Notice(t("duplicate.notice", { paths: unique.map((file) => file.path).join("; ") }), 10000);
    this.duplicateModal?.close();
    this.duplicateModal = new DuplicateModal(this.app, unique);
    this.duplicateModal.open();
  }

  canGoBack(): boolean { return this.navigationHistory.length > 0; }

  async goBack(): Promise<void> {
    const current = this.captureCurrentPage();
    if (current?.type === ECHO_VIEW) this.rememberEchoFromState(current.state);
    const previous = this.navigationHistory.pop();
    if (!previous) return;
    const leaf = this.resolveNavigationLeaf();
    await leaf.setViewState({ type: previous.type, active: true, state: previous.state });
    await this.app.workspace.revealLeaf(leaf);
    window.setTimeout(() => {
      const content = (leaf.view as { contentEl?: HTMLElement }).contentEl;
      if (content) content.scrollTop = previous.scrollTop;
    }, 0);
  }

  async openHome(state: Record<string, unknown> = {}): Promise<void> { await this.openCustomView(HOME_VIEW, state); }
  async openEcho(state: { arrival?: "post-save" | "browse"; mode?: "today" | "past"; date?: LocalDate; tab?: EchoKind } = {}): Promise<void> {
    const current = this.captureCurrentPage();
    if (current?.type === ECHO_VIEW) this.rememberEchoFromState(current.state);
    const hasExplicitTarget = state.arrival === "post-save" || Boolean(state.date) || state.mode !== undefined;
    if (hasExplicitTarget) {
      if (state.date) this.rememberEchoFromState(state);
      await this.openCustomView(ECHO_VIEW, state);
      return;
    }
    const restored = this.lastEchoBrowseState
      ? { arrival: "browse" as const, ...this.lastEchoBrowseState }
      : state;
    await this.openCustomView(ECHO_VIEW, restored);
  }
  async openReport(state: Record<string, unknown> = {}): Promise<void> { await this.openCustomView(REPORT_VIEW, state); }
  async openHabitStats(state: Record<string, unknown> = {}): Promise<void> { await this.openCustomView(HABIT_VIEW, state); }
  async openEntry(date: LocalDate, source?: SourceRoute): Promise<void> {
    try {
      await this.journals.entryByDate(date);
      await this.openCustomView(ENTRY_VIEW, { date, source });
    } catch (error) {
      if (error instanceof DuplicateJournalDateError) this.showDuplicateFiles(error.files);
      else throw error;
    }
  }

  async openExternalNote(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(t("entry.missing"));
      return;
    }
    this.rememberCurrentPage();
    const existing = this.app.workspace.getLeavesOfType("markdown").find(
      (leaf) => (leaf.view as { file?: TFile | null }).file?.path === file.path,
    );
    if (existing) {
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      await this.app.workspace.revealLeaf(existing);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file);
    await this.app.workspace.revealLeaf(leaf);
  }

  async openEditor(date: LocalDate, source?: SourceRoute): Promise<void> {
    const historyLength = this.navigationHistory.length;
    this.rememberCurrentPage();
    try {
      await this.app.workspace.revealLeaf(this.resolveNavigationLeaf());
      const file = await this.journals.openInNativeEditor(date);
      this.editorControls.setSession(file.path, date, source);
      await this.editorControls.refresh();
    } catch (error) {
      this.navigationHistory.length = historyLength;
      if (error instanceof DuplicateJournalDateError) this.showDuplicateFiles(error.files);
      else new Notice(t("error.openEntry", { error: error instanceof Error ? error.message : String(error) }));
    }
  }

  private openOnboarding(): void {
    this.onboardingModal?.close();
    this.onboardingModal = new OnboardingModal(this);
    this.onboardingModal.open();
  }

  private async runWhenLayoutReady(action: () => Promise<void>): Promise<void> {
    if (this.app.workspace.layoutReady) return action();
    await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(resolve));
    await action();
  }

  private async openCustomView(type: string, state: Record<string, unknown>): Promise<void> {
    const leaf = this.resolveNavigationLeaf();
    const current = this.captureCurrentPage();
    if (current?.type === ECHO_VIEW) this.rememberEchoFromState(current.state);
    if (current && current.type !== type) this.pushHistory(current);
    const viewState: ViewState = { type, active: true, state };
    await leaf.setViewState(viewState);
    await this.app.workspace.revealLeaf(leaf);
    for (const viewType of PLUGIN_VIEW_TYPES) {
      for (const extra of this.app.workspace.getLeavesOfType(viewType)) {
        if (extra !== leaf) extra.detach();
      }
    }
  }

  private resolveNavigationLeaf(): WorkspaceLeaf {
    if (this.navigationLeaf && this.isAttached(this.navigationLeaf)) return this.navigationLeaf;
    const active = this.app.workspace.getLeaf(false);
    if ((PLUGIN_VIEW_TYPES as readonly string[]).includes(active.view.getViewType())) {
      this.navigationLeaf = active;
      return active;
    }
    for (const type of PLUGIN_VIEW_TYPES) {
      const existing = this.app.workspace.getLeavesOfType(type)[0];
      if (existing) {
        this.navigationLeaf = existing;
        return existing;
      }
    }
    this.navigationLeaf = this.app.workspace.getLeaf("tab");
    return this.navigationLeaf;
  }

  private isAttached(target: WorkspaceLeaf): boolean {
    let attached = false;
    this.app.workspace.iterateAllLeaves((leaf) => { if (leaf === target) attached = true; });
    return attached;
  }

  private captureCurrentPage(): NavigationSnapshot | undefined {
    const leaf = this.navigationLeaf;
    if (!leaf || !this.isAttached(leaf)) return undefined;
    const type = leaf.view.getViewType();
    if (!(PLUGIN_VIEW_TYPES as readonly string[]).includes(type)) return undefined;
    const rawState = leaf.view.getState();
    const state = rawState && typeof rawState === "object" ? rawState : {};
    const content = (leaf.view as { contentEl?: HTMLElement }).contentEl;
    return { type, state, scrollTop: content?.scrollTop ?? 0 };
  }

  private rememberCurrentPage(): void {
    const current = this.captureCurrentPage();
    if (current?.type === ECHO_VIEW) this.rememberEchoFromState(current.state);
    if (current) this.pushHistory(current);
  }

  private rememberEchoFromState(raw: Record<string, unknown>): void {
    const date = typeof raw.date === "string" && raw.date ? raw.date : undefined;
    if (!date) return;
    const month = typeof raw.month === "string" && raw.month ? raw.month : date.slice(0, 7);
    const mode: "today" | "past" = raw.mode === "past" ? "past" : (date === todayLocal() ? "today" : "past");
    this.lastEchoBrowseState = { mode, date, month };
  }

  private pushHistory(snapshot: NavigationSnapshot): void {
    const last = this.navigationHistory.at(-1);
    if (last && last.type === snapshot.type && JSON.stringify(last.state) === JSON.stringify(snapshot.state)) return;
    this.navigationHistory.push(snapshot);
    if (this.navigationHistory.length > 30) this.navigationHistory.shift();
  }
}
