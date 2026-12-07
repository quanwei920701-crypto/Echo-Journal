import { ItemView, MarkdownRenderer, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { formatLocalDate, fullDate, todayLocal } from "../domain/date";
import { getAiProviderPreset } from "../domain/ai-providers";
import type { EchoMatch, EchoReason } from "../domain/echo";
import type { JournalEntry, LocalDate } from "../domain/models";
import { displayMoodLabel, moodById } from "../domain/moods";
import { buildContextualSnippet, plainJournalText } from "../domain/text-similarity";
import type { AiIndexProgress, AiIndexStats } from "../services/ai-echo-service";
import type { CuratedEchoResult, EchoKind } from "../services/echo-service";
import type { EchoJournalPluginApi } from "../plugin-api";
import { actionButton, clear, iconButton, nav, openPluginSettings, pageHeader, showError, sourceRoute, summary } from "./ui";
import { ECHO_VIEW } from "./view-constants";
import { createCalendarPeriodPicker } from "./calendar-period-picker";
import { createCalendarGrid } from "./calendar-grid";
import { joinLocalized, t, tn } from "../i18n";

interface EchoState {
  arrival?: "post-save" | "browse";
  mode: "today" | "past";
  date?: LocalDate;
  tab?: EchoKind;
  month: string;
}

const CALLOUT_MIN_UNINDEXED = 15;

export class EchoView extends ItemView {
  private state: EchoState = { arrival: "browse", mode: "today", month: todayLocal().slice(0, 7) };
  private calendarOpen = false;
  private resonanceOffset = 0;
  private showAllResonances = false;
  private renderSequence = 0;
  private cachedResult?: { key: string; data: CuratedEchoResult };
  private aiProgressUnsubscribe?: () => void;
  private refreshTimer?: number;
  private unsubscribeSettings?: () => void;
  private analyzingAi = false;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: EchoJournalPluginApi) {
    super(leaf);
  }

  getViewType(): string { return ECHO_VIEW; }
  getDisplayText(): string { return t("echo.title"); }
  getIcon(): string { return "history"; }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (state && typeof state === "object") {
      const incoming = state as Partial<EchoState>;
      const nextDate = incoming.date ?? (incoming.mode === "today" ? todayLocal() : this.state.date);
      const nextArrival = incoming.arrival ?? "browse";
      if (nextDate && nextDate !== this.state.date) {
        this.resonanceOffset = 0;
        this.showAllResonances = false;
        this.cachedResult = undefined;
      }
      this.state = {
        ...this.state,
        ...incoming,
        arrival: nextArrival,
        date: nextDate,
        month: nextDate ? nextDate.slice(0, 7) : (incoming.month ?? this.state.month),
      };
      if (nextArrival === "post-save") this.calendarOpen = false;
    }
    void this.render();
  }

  getState(): Record<string, unknown> { return { ...this.state }; }

  onOpen(): Promise<void> {
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf === this.leaf && !this.analyzingAi) this.scheduleRefresh();
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) {
        this.cachedResult = undefined;
        if (!this.analyzingAi) this.scheduleRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) {
        this.cachedResult = undefined;
        if (!this.analyzingAi) this.scheduleRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) {
        this.cachedResult = undefined;
        if (!this.analyzingAi) this.scheduleRefresh();
      }
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (this.plugin.journals.isJournalPath(file.path) || this.plugin.journals.isJournalPath(oldPath)) {
        this.cachedResult = undefined;
        if (!this.analyzingAi) this.scheduleRefresh();
      }
    }));
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = this.plugin.onSettingsChanged(() => {
      this.cachedResult = undefined;
      if (!this.analyzingAi) this.scheduleRefresh();
    });
    void this.render();
    return Promise.resolve();
  }

  onClose(): Promise<void> {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = undefined;
    this.aiProgressUnsubscribe?.();
    this.aiProgressUnsubscribe = undefined;
    return Promise.resolve();
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = undefined;
      void this.render();
    }, 100);
  }

  private async render(options: { forceAiRefresh?: boolean } = {}): Promise<void> {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    const sequence = ++this.renderSequence;
    this.aiProgressUnsubscribe?.();
    this.aiProgressUnsubscribe = undefined;
    this.analyzingAi = false;

    const isPostSave = this.state.arrival === "post-save";
    clear(this.contentEl);
    this.contentEl.toggleClass("echo-journal__echo-post-save", isPostSave);

    if (!isPostSave) {
      nav(this.contentEl, this.plugin, ECHO_VIEW);
    }

    try {
      const entries = await this.plugin.journals.listEchoEntries();
      if (sequence !== this.renderSequence) return;

      const today = todayLocal();
      const sortedDates = [...new Set(entries.map((entry) => entry.date))].sort((a, b) => b.localeCompare(a));
      let baseDate: LocalDate | undefined = this.state.date
        ?? (this.state.mode === "today" ? today : sortedDates[0]);
      if (!isPostSave && (!baseDate || !entries.some((entry) => entry.date === baseDate))) {
        baseDate = entries.some((entry) => entry.date === today) ? today : sortedDates[0];
        if (baseDate) {
          this.state.date = baseDate;
          this.state.month = baseDate.slice(0, 7);
        }
      }

      const base = baseDate ? entries.find((entry) => entry.date === baseDate) : undefined;
      if (!base) {
        if (isPostSave) {
          this.renderPostSaveHeader(baseDate ?? today, undefined);
        } else {
          pageHeader(this.contentEl, t("echo.title"));
        }
        const empty = this.renderEmpty(this.state.mode === "today" ? t("echo.noToday") : t("echo.noDate"));
        actionButton(empty, t("home.write"), () => this.plugin.openEditor(today), true);
        return;
      }

      const hydratedBase = base.body ? base : ((await this.plugin.journals.hydrateBodies([base]))[0] ?? base);
      if (sequence !== this.renderSequence) return;

      if (!isPostSave) {
        this.renderBrowseBaselineBar(hydratedBase, entries, sortedDates);
      } else {
        this.renderPostSaveHeader(hydratedBase.date, undefined);
      }

      const settings = this.plugin.settings;
      if (!settings.anniversaryEchoEnabled && !settings.superEchoEnabled) {
        const block = this.renderEmpty(t("echo.allDisabled"));
        actionButton(block, t("common.goToSettings"), () => openPluginSettings(this.plugin));
        return;
      }

      const calloutSlot = this.contentEl.createDiv({ cls: "echo-journal__ai-callout-slot" });
      const aiEchoActive = this.plugin.aiEchoes.isEchoEnabled();
      if (aiEchoActive) {
        void this.mountAiPreorganizeCallout(calloutSlot, sequence);
      }

      const resultContainer = this.contentEl.createEl("section", { cls: "echo-journal__echo-results" });
      const cacheKey = `${hydratedBase.path}:${hydratedBase.mtime}:${aiEchoActive && settings.aiEcho ? `${settings.aiEcho.provider}:${settings.aiEcho.model}` : "offline"}`;
      let curated: CuratedEchoResult;

      if (!options.forceAiRefresh && this.cachedResult?.key === cacheKey) {
        curated = this.cachedResult.data;
      } else if (!options.forceAiRefresh) {
        curated = await this.plugin.echoes.findInstantCurated(hydratedBase);
        if (sequence !== this.renderSequence) return;
        if (!curated.needsAiRefinement) {
          this.cachedResult = { key: cacheKey, data: curated };
        }
      } else {
        this.analyzingAi = true;
        this.renderAiAnalyzingCard(resultContainer);
        try {
          curated = await this.plugin.echoes.findCurated(hydratedBase, {
            forceAiRefresh: true,
          });
        } finally {
          if (sequence === this.renderSequence) this.analyzingAi = false;
        }
        if (sequence !== this.renderSequence) return;
        this.cachedResult = { key: cacheKey, data: curated };
        resultContainer.empty();
      }

      if (isPostSave) {
        const existingHeader = this.contentEl.querySelector(".echo-journal__post-save-bar");
        existingHeader?.remove();
        this.renderPostSaveHeader(hydratedBase.date, curated, true);
      }

      if (!options.forceAiRefresh && curated.needsAiRefinement) {
        this.renderPendingAiFeed(resultContainer, curated);
        void this.refineWithAi(hydratedBase, cacheKey, curated, resultContainer, isPostSave, sequence);
      } else {
        this.renderCuratedFeed(resultContainer, curated, isPostSave);
        this.scheduleGentleDrip();
      }
    } catch (error) {
      if (sequence !== this.renderSequence) return;
      const block = this.contentEl.createDiv({ cls: "echo-journal__error", attr: { role: "alert" } });
      block.createEl("p", { text: t("echo.loadError") });
      actionButton(block, t("echo.retry"), () => this.render());
      showError(error, t("echo.loadError"));
    }
  }

  private scheduleGentleDrip(): void {
    const ai = this.plugin.settings.aiEcho;
    if (!this.plugin.aiEchoes.isEchoEnabled() || ai?.autoBackgroundDrip === false) return;
    window.setTimeout(() => {
      void this.plugin.aiEchoes.dripIndexRecent(5);
    }, 1200);
  }

  private async mountAiPreorganizeCallout(slot: HTMLElement, sequence: number): Promise<void> {
    const ai = this.plugin.settings.aiEcho;
    const stats = await this.plugin.aiEchoes.getIndexStats();
    if (sequence !== this.renderSequence || !slot.isConnected) return;

    const shouldShow = stats.running
      || (ai?.indexPromptDismissed !== true && stats.unindexedTotal > CALLOUT_MIN_UNINDEXED);
    if (!shouldShow) return;

    const renderCallout = (currentStats: AiIndexStats, progress?: AiIndexProgress): void => {
      if (!slot.isConnected) return;
      slot.empty();
      const isRunning = progress ? progress.running : currentStats.running;
      if (!isRunning && (this.plugin.settings.aiEcho?.indexPromptDismissed === true || currentStats.unindexedTotal <= CALLOUT_MIN_UNINDEXED)) {
        return;
      }

      const card = slot.createDiv({
        cls: "echo-journal__ai-callout",
        attr: { role: "region", "aria-label": t("echo.preorgTitle") },
      });
      const head = card.createDiv({ cls: "echo-journal__ai-callout-head" });
      head.createSpan({ text: t("echo.preorgBadge"), cls: "echo-journal__ai-callout-badge" });
      head.createEl("strong", {
        text: isRunning
          ? t("echo.preorgRunningTitle")
          : t("echo.preorgTitleCount", { count: currentStats.unindexedTotal }),
      });

      if (isRunning && progress) {
        const progressWrap = card.createDiv({ cls: "echo-journal__ai-index-progress-wrap", attr: { role: "status", "aria-live": "polite" } });
        if (progress.totalInRun > 0) {
          const bar = progressWrap.createEl("progress", { cls: "echo-journal__ai-index-progress" });
          bar.max = progress.totalInRun;
          bar.value = progress.processedInRun;
        }
        const statusText = progress.pausing
          ? t("settings.aiIndexPausing")
          : t("settings.aiIndexRunning", {
            processed: progress.processedInRun,
            total: progress.totalInRun,
            eta: this.formatEta(progress.etaSeconds),
          });
        progressWrap.createEl("p", { text: statusText, cls: "echo-journal__ai-index-status" });
        progressWrap.createEl("p", { text: t("echo.preorgBgNote"), cls: "echo-journal__muted echo-journal__ai-index-bg-note" });
        const actions = card.createDiv({ cls: "echo-journal__ai-callout-actions" });
        const pauseBtn = actions.createEl("button", {
          text: progress.pausing ? t("settings.aiIndexPausingBtn") : t("settings.aiIndexPause"),
          cls: "mod-warning",
          attr: { type: "button" },
        });
        pauseBtn.disabled = progress.pausing === true;
        pauseBtn.addEventListener("click", () => {
          this.plugin.aiEchoes.pauseIndexing();
          new Notice(t("settings.aiIndexPausing"));
        });
        return;
      }

      card.createEl("p", {
        text: t("echo.preorgDesc", { total: currentStats.unindexedTotal, yearCount: currentStats.unindexedLastYear }),
        cls: "echo-journal__ai-callout-desc",
      });

      const actions = card.createDiv({ cls: "echo-journal__ai-callout-actions" });
      const yearBtn = actions.createEl("button", {
        text: t("settings.aiIndexLastYear", { count: currentStats.unindexedLastYear }),
        attr: { type: "button" },
      });
      yearBtn.disabled = currentStats.unindexedLastYear === 0;
      yearBtn.addEventListener("click", () => {
        void this.plugin.aiEchoes.startIndexing("lastYear");
      });

      const settingsBtn = actions.createEl("button", {
        text: t("echo.preorgGoSettings"),
        attr: { type: "button" },
      });
      settingsBtn.addEventListener("click", () => openPluginSettings(this.plugin));

      const dismissBtn = actions.createEl("button", {
        text: t("echo.preorgDismiss"),
        cls: "echo-journal__ai-callout-dismiss",
        attr: { type: "button" },
      });
      dismissBtn.addEventListener("click", () => void (async () => {
        if (this.plugin.settings.aiEcho) {
          this.plugin.settings.aiEcho.indexPromptDismissed = true;
          await this.plugin.saveSettings();
        }
        slot.empty();
      })());
    };

    let liveStats = stats;
    renderCallout(liveStats, liveStats.progress);

    this.aiProgressUnsubscribe = this.plugin.aiEchoes.onProgress((progress) => {
      if (sequence !== this.renderSequence || !slot.isConnected) return;
      liveStats = {
        ...liveStats,
        indexedTotal: progress.indexedTotal,
        skippedTotal: progress.skippedTotal,
        eligibleTotal: progress.eligibleTotal,
        unindexedTotal: Math.max(0, progress.eligibleTotal - progress.indexedTotal - progress.skippedTotal),
        running: progress.running,
        progress,
      };
      renderCallout(liveStats, progress);
      if (!progress.running) {
        void this.plugin.aiEchoes.getIndexStats().then((fresh) => {
          if (sequence !== this.renderSequence || !slot.isConnected) return;
          liveStats = fresh;
          renderCallout(fresh, fresh.progress);
        });
      }
    });
  }

  private renderPendingAiFeed(parent: HTMLElement, instant: CuratedEchoResult): void {
    const anniversaries = instant.anniversaries.slice(0, 2);
    if (anniversaries.length > 0) {
      const feed = parent.createDiv({ cls: "echo-journal__echo-feed" });
      for (const match of anniversaries) {
        this.renderEchoCard(feed, match, { isAnniversary: true, canSwap: false });
      }
    }

    this.renderAiAnalyzingCard(parent);

    if (instant.resonances.length > 0) {
      const preview = parent.createEl("details", { cls: "echo-journal__instant-preview" });
      preview.createEl("summary", {
        text: t("echo.instantPreviewToggle", { count: Math.min(instant.resonances.length, 3) }),
      });
      const previewFeed = preview.createDiv({ cls: "echo-journal__echo-feed echo-journal__instant-preview-feed" });
      for (const match of instant.resonances.slice(0, 3)) {
        this.renderEchoCard(previewFeed, match, { isAnniversary: false, canSwap: false });
      }
    }
  }

  private renderAiAnalyzingCard(parent: HTMLElement): void {
    const ai = this.plugin.settings.aiEcho;
    const provider = getAiProviderPreset(ai?.provider ?? "moonshot").label;
    const model = ai?.model ?? "";
    const box = parent.createDiv({
      cls: "echo-journal__ai-analyzing-card",
      attr: { role: "status", "aria-live": "polite" },
    });
    const head = box.createDiv({ cls: "echo-journal__ai-analyzing-head" });
    head.createSpan({ cls: "echo-journal__echo-refining-dot", attr: { "aria-hidden": "true" } });
    head.createEl("strong", { text: t("echo.aiAnalyzingTitle") });
    box.createEl("p", {
      text: t("echo.aiAnalyzingDesc", { provider, model }),
      cls: "echo-journal__muted echo-journal__ai-analyzing-desc",
    });
    const shimmer = box.createDiv({ cls: "echo-journal__ai-analyzing-skeleton", attr: { "aria-hidden": "true" } });
    shimmer.createDiv({ cls: "echo-journal__skeleton" });
    shimmer.createDiv({ cls: "echo-journal__skeleton" });
    shimmer.createDiv({ cls: "echo-journal__skeleton" });
  }

  private async refineWithAi(
    hydratedBase: JournalEntry,
    cacheKey: string,
    instant: CuratedEchoResult,
    resultContainer: HTMLElement,
    isPostSave: boolean,
    sequence: number,
  ): Promise<void> {
    this.analyzingAi = true;
    try {
      const refined = await this.plugin.echoes.findCurated(hydratedBase);
      if (sequence !== this.renderSequence) return;
      this.cachedResult = { key: cacheKey, data: refined };
      if (isPostSave) {
        const existingHeader = this.contentEl.querySelector(".echo-journal__post-save-bar");
        existingHeader?.remove();
        this.renderPostSaveHeader(hydratedBase.date, refined, true);
      }
      resultContainer.empty();
      this.renderCuratedFeed(resultContainer, refined, isPostSave);
      this.scheduleGentleDrip();
    } catch (error) {
      if (sequence !== this.renderSequence) return;
      const fallback: CuratedEchoResult = { ...instant, needsAiRefinement: false };
      if (isPostSave) {
        const existingHeader = this.contentEl.querySelector(".echo-journal__post-save-bar");
        existingHeader?.remove();
        this.renderPostSaveHeader(hydratedBase.date, fallback, true);
      }
      resultContainer.empty();
      const errorMessage = error instanceof Error ? error.message : String(error);
      const alertBox = resultContainer.createDiv({
        cls: "echo-journal__error echo-journal__ai-refine-error",
        attr: { role: "alert" },
      });
      alertBox.createEl("p", { text: t("echo.aiRefineError", { error: errorMessage }) });
      const errActions = alertBox.createDiv({ cls: "echo-journal__ai-callout-actions" });
      actionButton(errActions, t("echo.refreshAi"), () => {
        this.cachedResult = undefined;
        return this.render({ forceAiRefresh: true });
      });
      actionButton(errActions, t("echo.checkAiSettings"), () => openPluginSettings(this.plugin));
      if (fallback.anniversaries.length > 0 || fallback.resonances.length > 0) {
        this.renderCuratedFeed(resultContainer, fallback, isPostSave);
      }
    } finally {
      if (sequence === this.renderSequence) this.analyzingAi = false;
    }
  }

  private visibleMatches(curated: CuratedEchoResult): {
    anniversaries: EchoMatch[];
    visibleResonances: EchoMatch[];
    hiddenResonanceCount: number;
    total: number;
  } {
    const anniversaries = curated.anniversaries.slice(0, 2);
    const maxResonances = this.showAllResonances
      ? curated.resonances.length
      : (anniversaries.length > 0 ? 2 : 3);
    const orderedResonances = this.rotateMatches(curated.resonances, this.resonanceOffset);
    const visibleResonances = orderedResonances.slice(0, maxResonances);
    const hiddenResonanceCount = Math.max(0, curated.resonances.length - visibleResonances.length);
    return {
      anniversaries,
      visibleResonances,
      hiddenResonanceCount,
      total: anniversaries.length + visibleResonances.length,
    };
  }

  private renderPostSaveHeader(date: LocalDate, curated?: CuratedEchoResult, prepend = false): void {
    const bar = createEl("header", { cls: "echo-journal__post-save-bar" });
    const left = bar.createDiv({ cls: "echo-journal__post-save-meta" });
    const title = left.createEl("h1", { cls: "echo-journal__post-save-title echo-journal__saved-pill" });
    title.createSpan({ text: "✓", cls: "echo-journal__saved-check", attr: { "aria-hidden": "true" } });
    title.createSpan({ text: t("echo.savedBanner", { date: fullDate(date) }) });
    if (curated) {
      if (curated.needsAiRefinement) {
        left.createSpan({ text: t("echo.aiAnalyzingShort"), cls: "echo-journal__muted" });
      } else {
        const { total } = this.visibleMatches(curated);
        const summaryText = total === 0
          ? t("echo.postSaveNone")
          : total === 1
            ? t("echo.postSaveSummaryOne")
            : t("echo.postSaveSummary", { count: total });
        left.createSpan({ text: summaryText, cls: "echo-journal__muted" });
      }
    }
    const right = bar.createDiv({ cls: "echo-journal__post-save-actions" });
    if (curated && !curated.needsAiRefinement) {
      right.createSpan({
        text: this.engineLabel(curated.engine, curated.fromCache),
        cls: `echo-journal__engine-pill ${this.enginePillClass(curated.engine)}`,
      });
    }
    actionButton(right, t("echo.backHome"), () => this.plugin.openHome());
    if (prepend) this.contentEl.prepend(bar);
    else this.contentEl.appendChild(bar);
  }

  private renderBrowseBaselineBar(
    base: JournalEntry,
    entries: JournalEntry[],
    sortedDates: LocalDate[],
  ): void {
    const header = pageHeader(this.contentEl, t("echo.title"));
    if (this.plugin.aiEchoes.isEchoEnabled()) {
      actionButton(header, t("echo.refreshAi"), () => {
        this.cachedResult = undefined;
        return this.render({ forceAiRefresh: true });
      });
    }

    const bar = this.contentEl.createDiv({ cls: "echo-journal__card echo-journal__baseline-bar" });
    const top = bar.createDiv({ cls: "echo-journal__baseline-top" });

    const info = top.createDiv({ cls: "echo-journal__baseline-info" });
    info.createSpan({ text: t("echo.baselineLabel"), cls: "echo-journal__baseline-caption" });
    const titleRow = info.createDiv({ cls: "echo-journal__baseline-title-row" });
    titleRow.createEl("strong", { text: fullDate(base.date) });
    if (base.date === todayLocal()) {
      titleRow.createSpan({ text: t("common.today"), cls: "echo-journal__source-badge" });
    }
    const baseMood = moodById(this.plugin.settings.moodAppearance, base.frontmatter.mood_id);
    if (baseMood) {
      titleRow.createSpan({
        text: `${baseMood.icon} ${displayMoodLabel(this.plugin.settings.moodAppearance, base.frontmatter.mood_id, base.frontmatter.mood_label)}`,
        cls: "echo-journal__mood-pill",
      });
    }

    const controls = top.createDiv({ cls: "echo-journal__baseline-controls" });
    const currentIndex = sortedDates.indexOf(base.date);
    const olderDate = currentIndex >= 0 ? sortedDates[currentIndex + 1] : undefined;
    const newerDate = currentIndex > 0 ? sortedDates[currentIndex - 1] : undefined;

    const prevBtn = iconButton(controls, "chevron-left", t("echo.prevEntry"), () => {
      if (olderDate) void this.selectBrowseDate(olderDate);
    });
    prevBtn.disabled = !olderDate;
    const nextBtn = iconButton(controls, "chevron-right", t("echo.nextEntry"), () => {
      if (newerDate) void this.selectBrowseDate(newerDate);
    });
    nextBtn.disabled = !newerDate;

    const pickBtn = actionButton(
      controls,
      this.calendarOpen ? t("echo.hideCalendar") : t("echo.pickDate"),
      () => {
        this.calendarOpen = !this.calendarOpen;
        return this.render();
      },
      this.calendarOpen,
    );
    pickBtn.addClass("echo-journal__btn-with-icon");
    const chevronEl = pickBtn.createSpan({ cls: "echo-journal__btn-icon", attr: { "aria-hidden": "true" } });
    setIcon(chevronEl, this.calendarOpen ? "chevron-up" : "chevron-down");
    pickBtn.setAttribute("aria-expanded", String(this.calendarOpen));

    bar.createEl("p", {
      text: summary(base.body, 140),
      cls: "echo-journal__baseline-excerpt",
    });

    if (this.calendarOpen) {
      const drawer = bar.createDiv({ cls: "echo-journal__baseline-calendar" });
      const byDate = new Map(entries.map((entry) => [entry.date, entry]));
      const calControls = drawer.createDiv({ cls: "echo-journal__calendar-controls" });
      iconButton(calControls, "chevron-left", t("common.previousMonth"), () => this.moveMonth(-1));
      createCalendarPeriodPicker(calControls, this.state.month, async (month, restoreTo) => {
        this.state.month = month;
        await this.render();
        this.focusAfterRender(`.echo-journal__${restoreTo}-dropdown > summary`);
      });
      iconButton(calControls, "chevron-right", t("common.nextMonth"), () => this.moveMonth(1));
      createCalendarGrid(drawer, {
        month: this.state.month,
        today: todayLocal(),
        selected: base.date,
        entries: byDate,
        moods: this.plugin.settings.moodAppearance,
        moodDisplay: this.plugin.settings.calendarMoodDisplay,
        context: "echo",
        onSelect: async (date) => {
          this.calendarOpen = false;
          await this.selectBrowseDate(date);
        },
        onMoveMonth: (offset, preferredDay) => this.moveMonth(offset, preferredDay),
      });
    }
  }

  private async selectBrowseDate(date: LocalDate): Promise<void> {
    this.state.arrival = "browse";
    this.state.date = date;
    this.state.mode = date === todayLocal() ? "today" : "past";
    this.state.month = date.slice(0, 7);
    this.resonanceOffset = 0;
    this.showAllResonances = false;
    this.cachedResult = undefined;
    await this.render();
  }

  private renderCuratedFeed(
    parent: HTMLElement,
    curated: CuratedEchoResult,
    isPostSave: boolean,
  ): void {
    if (curated.aiError) {
      parent.createEl("p", {
        text: t("echo.aiFallbackNotice", { error: curated.aiError }),
        cls: "echo-journal__muted echo-journal__ai-fallback-note",
      });
    }

    if (!isPostSave) {
      const metaStrip = parent.createDiv({ cls: "echo-journal__feed-meta" });
      metaStrip.createSpan({
        text: this.engineLabel(curated.engine, curated.fromCache),
        cls: `echo-journal__engine-pill ${this.enginePillClass(curated.engine)}`,
      });
    }

    const { anniversaries, visibleResonances, hiddenResonanceCount } = this.visibleMatches(curated);

    if (anniversaries.length === 0 && visibleResonances.length === 0) {
      if (!isPostSave) {
        this.renderEmpty(t("echo.emptyUnified"), parent);
      } else {
        const calm = parent.createDiv({ cls: "echo-journal__empty" });
        calm.createEl("p", { text: t("echo.emptyUnified") });
        actionButton(calm, t("echo.backHome"), () => this.plugin.openHome(), true);
      }
      return;
    }

    const feed = parent.createDiv({ cls: "echo-journal__echo-feed" });
    for (const match of anniversaries) {
      this.renderEchoCard(feed, match, { isAnniversary: true, canSwap: false });
    }
    visibleResonances.forEach((match, index) => {
      const canSwap = !this.showAllResonances && curated.resonances.length > visibleResonances.length && index === visibleResonances.length - 1;
      this.renderEchoCard(feed, match, { isAnniversary: false, canSwap });
    });

    if (hiddenResonanceCount > 0 && !this.showAllResonances && !isPostSave) {
      const moreWrap = parent.createDiv({ cls: "echo-journal__echo-more" });
      actionButton(moreWrap, t("echo.showAllEchoes", { count: hiddenResonanceCount }), () => {
        this.showAllResonances = true;
        return this.render();
      });
    }
  }

  private renderEchoCard(
    parent: HTMLElement,
    match: EchoMatch,
    options: { isAnniversary: boolean; canSwap: boolean },
  ): void {
    const { entry } = match;
    const card = parent.createEl("article", {
      cls: `echo-journal__card echo-journal__echo-card${options.isAnniversary ? " is-anniversary" : ""}`,
    });

    const cardHeader = card.createDiv({ cls: "echo-journal__echo-card-header" });
    const titleGroup = cardHeader.createDiv({ cls: "echo-journal__echo-card-title" });
    titleGroup.createEl("h2", { text: fullDate(entry.date) });
    const entryMood = moodById(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id);
    if (entryMood) {
      titleGroup.createSpan({
        text: `${entryMood.icon} ${displayMoodLabel(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id, entry.frontmatter.mood_label)}`,
        cls: "echo-journal__mood-pill",
      });
    }

    const anniversaryReason = match.reasons.find((reason) => reason.kind === "anniversary");
    const metaParts: string[] = [];
    if (!anniversaryReason) metaParts.push(this.formatTimeDelta(match.daysDelta));
    if (entry.source === "external") metaParts.push(t("echo.externalBadge"));
    if (metaParts.length > 0) {
      const metaLine = card.createDiv({ cls: "echo-journal__echo-meta-line" });
      for (const part of metaParts) {
        metaLine.createSpan({ text: part });
      }
    }

    const reasonItems = match.reasons
      .map((reason) => ({ kind: reason.kind, label: this.formatReason(reason) }))
      .filter((item): item is { kind: EchoReason["kind"]; label: string } => Boolean(item.label));
    if (reasonItems.length > 0) {
      const badges = card.createDiv({
        cls: "echo-journal__echo-reasons",
        attr: { role: "list", "aria-label": t("echo.reasonsLabel") },
      });
      for (const item of reasonItems) {
        badges.createSpan({
          text: item.label,
          cls: `echo-journal__echo-badge is-${item.kind}`,
          attr: { role: "listitem" },
        });
      }
    }

    if (match.aiCue) {
      const cueBox = card.createDiv({ cls: "echo-journal__echo-cue" });
      cueBox.createSpan({ text: t("echo.aiCueLabel"), cls: "echo-journal__echo-cue-label" });
      cueBox.createSpan({ text: match.aiCue });
    }

    const quoteEl = card.createEl("blockquote", { cls: "echo-journal__echo-quote" });
    if (match.aiQuote) {
      quoteEl.setText(t("echo.quotedTerm", { term: match.aiQuote }));
    } else {
      const segments = buildContextualSnippet(entry.body, match.highlightTerms, this.plugin.settings.summaryLength);
      if (segments.length === 0) {
        quoteEl.setText(t("common.noBody"));
      } else {
        for (const segment of segments) {
          if (segment.highlight) quoteEl.createEl("mark", { text: segment.text, cls: "echo-journal__highlight" });
          else quoteEl.createSpan({ text: segment.text });
        }
      }
    }

    const fullBodyEl = card.createDiv({ cls: "echo-journal__echo-full-body markdown-rendered" });
    fullBodyEl.hidden = true;
    const rawBody = entry.body.trim();
    const hasExpandableBody = plainJournalText(rawBody).length > 0;

    const actions = card.createDiv({ cls: "echo-journal__echo-card-actions" });
    const secondary = actions.createDiv({ cls: "echo-journal__echo-card-secondary" });

    if (hasExpandableBody) {
      let expanded = false;
      let populated = false;
      const expandBtn = secondary.createEl("button", {
        text: t("echo.expandFull"),
        cls: "echo-journal__expand-body-btn",
        attr: { type: "button", "aria-expanded": "false" },
      });
      expandBtn.addEventListener("click", () => void (async () => {
        expanded = !expanded;
        if (expanded && !populated) {
          populated = true;
          fullBodyEl.empty();
          try {
            await MarkdownRenderer.render(this.app, rawBody, fullBodyEl, entry.path, this);
          } catch {
            fullBodyEl.empty();
            fullBodyEl.createEl("p", { text: rawBody });
          }
        }
        fullBodyEl.hidden = !expanded;
        expandBtn.setText(expanded ? t("echo.collapseFull") : t("echo.expandFull"));
        expandBtn.setAttribute("aria-expanded", String(expanded));
      })());
    }

    if (options.canSwap) {
      actionButton(secondary, t("echo.swapEcho"), () => {
        this.resonanceOffset += 1;
        return this.render();
      });
    }

    const openBtn = entry.source === "external"
      ? actionButton(actions, t("echo.openNote"), () => this.plugin.openExternalNote(entry.path), false)
      : actionButton(actions, t("common.openEntry"), () => this.plugin.openEntry(entry.date, sourceRoute(ECHO_VIEW, this.getState(), this.contentEl.scrollTop)), false);
    openBtn.addClass("echo-journal__btn-with-icon", "echo-journal__echo-open-btn");
    const openIcon = openBtn.createSpan({ cls: "echo-journal__btn-icon", attr: { "aria-hidden": "true" } });
    setIcon(openIcon, "arrow-right");
  }

  private enginePillClass(engine: "ai" | "memory" | "offline"): string {
    if (engine === "ai") return "is-ai";
    if (engine === "memory") return "is-memory";
    return "is-offline";
  }

  private engineLabel(engine: "ai" | "memory" | "offline", fromCache = false): string {
    if (engine === "ai") {
      const providerId = this.plugin.settings.aiEcho?.provider ?? "moonshot";
      const provider = getAiProviderPreset(providerId).label;
      return t(fromCache ? "echo.engineAiCached" : "echo.engineAi", { provider });
    }
    if (engine === "memory") return t("echo.engineMemory");
    return t("echo.engineOffline");
  }

  private formatEta(seconds: number): string {
    const safe = Math.max(1, Math.round(seconds));
    if (safe < 60) return t("settings.aiEtaSeconds", { seconds: safe });
    const minutes = Math.floor(safe / 60);
    const rem = safe % 60;
    return t("settings.aiEtaMinutes", { minutes, seconds: rem });
  }

  private rotateMatches<T>(items: readonly T[], offset: number): T[] {
    if (items.length <= 1) return [...items];
    const start = ((offset % items.length) + items.length) % items.length;
    return [...items.slice(start), ...items.slice(0, start)];
  }

  private formatTimeDelta(daysDelta: number): string {
    const abs = Math.abs(daysDelta);
    if (daysDelta >= 0) {
      return tn("echo.daysAgoOne", "echo.daysAgo", abs);
    }
    return tn("echo.daysLaterOne", "echo.daysLater", abs);
  }

  private formatReason(reason: EchoReason): string {
    if (reason.kind === "anniversary") {
      const abs = Math.abs(reason.yearsDelta);
      const timeLabel = reason.yearsDelta >= 0
        ? tn("echo.yearsAgoOne", "echo.yearsAgo", abs)
        : tn("echo.yearsLaterOne", "echo.yearsLater", abs);
      return `${t("echo.anniversary")} · ${timeLabel}`;
    }
    if (reason.kind === "ai-semantic") return t("echo.reasonAiSemantic");
    if (reason.kind === "ai-memory") {
      return t("echo.reasonAiMemory", { themes: joinLocalized(reason.themes.map((theme) => t("echo.quotedTerm", { term: theme }))) });
    }
    if (reason.kind === "same-mood") {
      const mood = moodById(this.plugin.settings.moodAppearance, reason.moodId);
      const label = mood ? `${mood.icon} ${mood.label}` : reason.moodId;
      return t("echo.reasonSameMood", { mood: label });
    }
    if (reason.kind === "direct-link") return t("echo.reasonDirectLink");
    if (reason.kind === "shared-tags") {
      return t("echo.reasonSharedTags", { tags: joinLocalized(reason.tags.map((tag) => `#${tag}`)) });
    }
    return t("echo.reasonSharedTerms", { terms: joinLocalized(reason.terms.map((term) => t("echo.quotedTerm", { term }))) });
  }

  private renderEmpty(message: string, parent = this.contentEl): HTMLElement {
    const empty = parent.createDiv({ cls: "echo-journal__empty" });
    empty.createEl("p", { text: message });
    return empty;
  }

  private async moveMonth(offset: number, preferredDay?: number): Promise<void> {
    const date = new Date(Number(this.state.month.slice(0, 4)), Number(this.state.month.slice(5)) - 1 + offset, 1, 12);
    this.state.month = formatLocalDate(date).slice(0, 7);
    await this.render();
    this.focusCalendar(preferredDay);
  }

  private focusCalendar(preferredDay?: number): void {
    window.requestAnimationFrame(() => {
      const buttons = Array.from(this.contentEl.querySelectorAll<HTMLButtonElement>(".echo-journal__calendar-day:not(:disabled)"));
      const suffix = preferredDay ? `-${String(preferredDay).padStart(2, "0")}` : "";
      const target = buttons.find((button) => suffix && button.dataset.date?.endsWith(suffix)) ?? buttons[0];
      for (const button of buttons) button.tabIndex = button === target ? 0 : -1;
      (target ?? this.contentEl.querySelector<HTMLElement>(".echo-journal__month-dropdown > summary"))?.focus();
    });
  }

  private focusAfterRender(selector: string): void {
    window.requestAnimationFrame(() => this.contentEl.querySelector<HTMLElement>(selector)?.focus());
  }
}
