import { ItemView, Notice, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { dateRange, datesBetween, fullDate, parseLocalDate, todayLocal } from "../domain/date";
import { buildContributionMatrix } from "../domain/habit-matrix";
import type { HabitCheckState } from "../domain/habit-records";
import type { DateRange, HabitDefinition, JournalEntry, LocalDate, RangePreset } from "../domain/models";
import { displayMoodLabel, moodById } from "../domain/moods";
import { buildMicroHabitInsights, type AiHabitReflection, type MicroHabitDay, type MicroHabitInsight } from "../domain/reflections";
import { habitReportColor } from "../domain/report-colors";
import type { EchoJournalPluginApi } from "../plugin-api";
import { CreateHabitModal, HabitHistoryModal } from "./modals";
import { actionButton, clear, nav, openPluginSettings, pageHeader, showError, sourceRoute, summary } from "./ui";
import { HABIT_VIEW } from "./view-constants";
import { formatTimelineMonth, t } from "../i18n";

interface HabitViewState {
  preset: RangePreset;
  customStart: string;
  customEnd: string;
  lastRange?: DateRange;
  selectedHabitId?: string;
  selectedDate?: LocalDate;
}

function stateLabel(state: HabitCheckState): string {
  if (state === "done") return t("common.fullDone");
  if (state === "mini") return t("common.miniDone");
  return t("habit.notChecked");
}

function formatRate(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

export class HabitView extends ItemView {
  private state: HabitViewState = { preset: "last30", customStart: todayLocal(), customEnd: todayLocal() };
  private refreshTimer?: number;
  private renderSequence = 0;
  private unsubscribeSettings?: () => void;
  private reflectionLoading = false;
  private reflectionError = "";

  constructor(leaf: WorkspaceLeaf, private readonly plugin: EchoJournalPluginApi) {
    super(leaf);
  }

  getViewType(): string { return HABIT_VIEW; }
  getDisplayText(): string { return t("habit.title"); }
  getIcon(): string { return "chart-column-increasing"; }

  async onOpen(): Promise<void> {
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf === this.leaf) this.scheduleRefresh();
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) this.scheduleRefresh();
    }));
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) this.scheduleRefresh();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (this.plugin.journals.isJournalPath(file.path)) this.scheduleRefresh();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (this.plugin.journals.isJournalPath(file.path) || this.plugin.journals.isJournalPath(oldPath)) {
        this.scheduleRefresh();
      }
    }));
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = this.plugin.onSettingsChanged(() => this.scheduleRefresh());
    await this.render();
  }

  async onClose(): Promise<void> {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = undefined;
    await super.onClose();
  }

  getState(): Record<string, unknown> { return { ...this.state }; }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (state && typeof state === "object") {
      this.state = { ...this.state, ...(state as Partial<HabitViewState>) };
    }
    await this.render();
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = undefined;
      void this.render();
    }, 80);
  }

  private async render(): Promise<void> {
    if (this.refreshTimer !== undefined) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    const sequence = ++this.renderSequence;
    clear(this.contentEl);
    nav(this.contentEl, this.plugin, HABIT_VIEW);
    const header = pageHeader(this.contentEl, t("habit.title"), t("habit.subtitle"));
    actionButton(header, t("habit.newHabit"), () => {
      new CreateHabitModal(this.plugin, () => this.render()).open();
    }, true);

    const section = this.contentEl.createEl("section", { cls: "echo-journal__habit-stats echo-journal__habit-view" });
    const errorEl = this.renderRangeControls(section);

    const habits = [...this.plugin.settings.habits].sort((left, right) => {
      if (left.status !== right.status) return left.status === "active" ? -1 : 1;
      const byCreated = Date.parse(right.createdAt) - Date.parse(left.createdAt);
      return Number.isNaN(byCreated) || byCreated === 0 ? right.order - left.order : byCreated;
    });

    if (!habits.length) {
      const empty = section.createDiv({ cls: "echo-journal__empty" });
      empty.createEl("p", { text: t("habit.none") });
      actionButton(empty, t("habit.newHabit"), () => {
        new CreateHabitModal(this.plugin, () => this.render()).open();
      }, true);
      return;
    }

    const today = todayLocal();
    let range: DateRange;
    try {
      range = dateRange(
        this.state.preset,
        today,
        this.state.preset === "custom" ? { start: this.state.customStart, end: this.state.customEnd } : undefined,
      );
      this.state.lastRange = range;
    } catch (error) {
      range = this.state.lastRange ?? dateRange("last30", today);
      errorEl.setText(error instanceof Error ? error.message : t("report.rangeInvalid"));
    }

    const loading = this.renderLoading(section);
    try {
      const entries = await this.plugin.journals.listRecords();
      const habitAiExplicitlyOff = this.plugin.settings.aiEcho?.enabled === true
        && this.plugin.settings.aiEcho.habitReflectionEnabled === false;
      const cached = habitAiExplicitlyOff ? null : await this.plugin.aiEchoes.getCachedHabitReflection(range);
      if (sequence !== this.renderSequence) return;
      loading.remove();

      const insights = habits.map((habit) => buildMicroHabitInsights(entries, range, habit, today));
      const nudges = insights.filter((item) => item.missedYesterday);
      if (nudges.length > 0) {
        this.renderNudgeBanner(section, nudges, today);
      }

      const legend = section.createDiv({
        cls: "echo-journal__heatmap-legend echo-journal__heatmap-legend--page",
        attr: { "aria-label": t("habit.legend") },
      });
      this.legendItem(legend, "done", t("habit.legendFull"));
      this.legendItem(legend, "mini", t("habit.legendMini"));
      this.legendItem(legend, "not-done", t("habit.legendMissed"));
      this.legendItem(legend, "no-cell", t("habit.noCell"));

      const cards = section.createDiv({ cls: "echo-journal__habit-cards" });
      for (const insight of insights) {
        this.renderHabitCard(cards, insight, range, today);
      }

      if (!habitAiExplicitlyOff) {
        this.renderAiReflectionCard(section, range, insights, cached?.data ?? null);
      }
    } catch (error) {
      if (sequence !== this.renderSequence) return;
      loading.remove();
      section.createEl("p", { text: t("habit.unavailable"), cls: "echo-journal__error", attr: { role: "alert" } });
      actionButton(section, t("common.retry"), () => this.render());
      showError(error, t("habit.loadFailed"));
    }
  }

  private renderLoading(parent: HTMLElement): HTMLElement {
    const loading = parent.createDiv({ cls: "echo-journal__report-loading", attr: { role: "status", "aria-live": "polite" } });
    loading.createSpan({ text: t("habit.loading"), cls: "echo-journal__sr-only" });
    for (let index = 0; index < 3; index += 1) loading.createDiv({ cls: "echo-journal__skeleton" });
    return loading;
  }

  private legendItem(parent: HTMLElement, state: string, label: string): void {
    const item = parent.createSpan({ cls: `echo-journal__heatmap-legend-item is-${state}` });
    item.createSpan({ cls: "echo-journal__heatmap-legend-swatch", attr: { "aria-hidden": "true" } });
    item.createSpan({ text: label });
  }

  private renderNudgeBanner(parent: HTMLElement, nudges: readonly MicroHabitInsight[], today: LocalDate): void {
    const banner = parent.createDiv({ cls: "echo-journal__nudge-banner", attr: { role: "region", "aria-label": t("habit.nudgeTitle") } });
    banner.createEl("h2", { text: t("habit.nudgeTitle"), cls: "echo-journal__nudge-title" });
    const list = banner.createDiv({ cls: "echo-journal__nudge-list" });
    for (const item of nudges) {
      const row = list.createDiv({ cls: "echo-journal__nudge-row" });
      const text = item.habit.miniGoal
        ? t("habit.nudgeDescMini", { habit: item.habit.label, mini: item.habit.miniGoal })
        : t("habit.nudgeDesc", { habit: item.habit.label });
      row.createSpan({ text, cls: "echo-journal__nudge-text" });
      const btn = actionButton(row, t("habit.nudgeAction"), async () => {
        btn.disabled = true;
        try {
          await this.plugin.saveHabitHistory(item.habit.habitId, new Map([[today, "mini"]]));
          new Notice(t("habit.nudgeDone", { habit: item.habit.label }));
          await this.render();
        } catch (error) {
          btn.disabled = false;
          showError(error, t("habit.nudgeAction"));
        }
      });
    }
  }

  private renderHabitCard(
    parent: HTMLElement,
    insight: MicroHabitInsight,
    range: DateRange,
    today: LocalDate,
  ): void {
    const { habit } = insight;
    const color = habitReportColor(habit.habitId, this.plugin.settings.habitReportColors);
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__habit-card" });
    card.style.setProperty("--echo-habit-color", color);
    card.dataset.habitId = habit.habitId;

    const heading = card.createDiv({ cls: "echo-journal__habit-card-header" });
    const identity = heading.createDiv({ cls: "echo-journal__habit-identity" });
    identity.createSpan({ cls: "echo-journal__habit-color", attr: { "aria-hidden": "true" } });
    identity.createEl("h2", { text: habit.label });

    const actions = heading.createDiv({ cls: "echo-journal__habit-card-actions" });
    if (habit.status === "archived") {
      actions.createSpan({ text: t("common.archived"), cls: "echo-journal__habit-state is-archived" });
    }
    actionButton(actions, t("habit.backfill"), () => {
      new HabitHistoryModal(this.plugin, habit, () => this.render()).open();
    });

    if (insight.currentStreak > 0 || habit.miniGoal || habit.anchor) {
      const cues = card.createDiv({ cls: "echo-journal__habit-cues" });
      if (insight.currentStreak > 0) {
        cues.createSpan({
          text: t("habit.streakBadge", { count: insight.currentStreak }),
          cls: "echo-journal__streak-badge",
        });
      }
      if (habit.miniGoal) {
        cues.createSpan({ text: t("habit.miniGoalTag", { goal: habit.miniGoal }), cls: "echo-journal__habit-cue is-mini" });
      }
      if (habit.anchor) {
        cues.createSpan({ text: t("habit.anchorTag", { anchor: habit.anchor }), cls: "echo-journal__habit-cue is-anchor" });
      }
    }

    const kpis = card.createDiv({ cls: "echo-journal__habit-kpis" });
    const kpi1 = kpis.createDiv({ cls: "echo-journal__habit-kpi" });
    kpi1.createSpan({ text: t("habit.kpiKept"), cls: "echo-journal__habit-kpi-label" });
    kpi1.createEl("strong", {
      text: insight.validDays > 0
        ? `${t("habit.kpiDaysValue", { kept: insight.keptCount, valid: insight.validDays })} (${formatRate(insight.completionRate)})`
        : "—",
    });

    const kpi2 = kpis.createDiv({ cls: "echo-journal__habit-kpi" });
    kpi2.createSpan({ text: t("habit.kpiSplit"), cls: "echo-journal__habit-kpi-label" });
    kpi2.createEl("strong", {
      text: insight.validDays > 0
        ? t("habit.kpiSplitValue", { full: insight.fullCount, mini: insight.miniCount })
        : "—",
    });

    const kpi3 = kpis.createDiv({ cls: "echo-journal__habit-kpi" });
    kpi3.createSpan({ text: t("habit.kpiBest"), cls: "echo-journal__habit-kpi-label" });
    kpi3.createEl("strong", {
      text: insight.bestStreak > 0 ? t("habit.kpiStreakValue", { count: insight.bestStreak }) : "—",
    });

    if (!insight.days.length) {
      card.createEl("p", { text: t("habit.noHistory"), cls: "echo-journal__empty" });
      return;
    }

    const previewHost = card.createDiv({ cls: "echo-journal__day-preview-host" });
    this.renderHeatmap(card, habit, range, insight, previewHost, today);
    // Keep preview below the heatmap
    card.appendChild(previewHost);

    if (this.state.selectedHabitId === habit.habitId && this.state.selectedDate) {
      const selectedDay = insight.days.find((d) => d.date === this.state.selectedDate);
      if (selectedDay) {
        void this.renderDayPreview(previewHost, selectedDay, today);
      }
    } else {
      previewHost.createEl("p", { text: t("habit.dayPreviewHint"), cls: "echo-journal__muted echo-journal__day-preview-hint" });
    }
  }

  private renderHeatmap(
    card: HTMLElement,
    habit: HabitDefinition,
    range: DateRange,
    insight: MicroHabitInsight,
    previewHost: HTMLElement,
    today: LocalDate,
  ): void {
    const valid = new Map(insight.days.map((day) => [day.date, day]));
    const rawDisplayRange = this.state.preset === "month"
      ? { start: range.start, end: this.monthEnd(range.start) }
      : range;

    const allDates = datesBetween(rawDisplayRange);
    const firstValid = insight.days[0]?.date;
    const lastValid = insight.days[insight.days.length - 1]?.date;
    const visibleDates = allDates.length > 62 && firstValid && lastValid
      ? allDates.filter((date) => date >= firstValid && date <= lastValid)
      : allDates;

    const matrix = buildContributionMatrix(visibleDates);
    if (!matrix.weeks.length) return;

    const heatmap = card.createDiv({ cls: "echo-journal__heatmap" });
    const wrap = heatmap.createDiv({ cls: "echo-journal__contrib-wrap" });
    const frame = wrap.createDiv({
      cls: `echo-journal__contrib-matrix${matrix.isDense ? " is-dense" : ""}`,
    });
    frame.style.setProperty("--echo-contrib-weeks", String(matrix.weeks.length));

    // Top row: corner spacer + month labels aligned with week columns
    frame.createSpan({ cls: "echo-journal__contrib-corner", attr: { "aria-hidden": "true" } });
    const monthBar = frame.createDiv({ cls: "echo-journal__contrib-months", attr: { "aria-hidden": "true" } });
    for (const label of matrix.monthLabels) {
      const span = monthBar.createSpan({
        text: formatTimelineMonth(label.monthKey, label.includeYear),
        cls: "echo-journal__contrib-month",
      });
      span.style.gridColumn = String(label.weekIndex + 1);
    }

    // Bottom row: compact weekday rail (Mon/Wed/Fri) + continuous week-column grid
    const weekdayNames = t("calendar.weekdays").split(",");
    const rail = frame.createDiv({ cls: "echo-journal__contrib-weekdays", attr: { "aria-hidden": "true" } });
    for (let row = 0; row < 7; row += 1) {
      const show = row === 1 || row === 3 || row === 5;
      rail.createSpan({
        text: show ? (weekdayNames[row] ?? "") : "",
        cls: "echo-journal__contrib-weekday",
      });
    }

    const grid = frame.createDiv({
      cls: "echo-journal__contrib-grid",
      attr: { role: "grid", "aria-label": t("habit.matrixLabel", { habit: habit.label }) },
    });
    const cells: HTMLButtonElement[] = [];

    for (const column of matrix.weeks) {
      for (const date of column) {
        if (!date) {
          grid.createSpan({ cls: "echo-journal__contrib-pad", attr: { "aria-hidden": "true" } });
          continue;
        }
        const day = valid.get(date);
        if (!day) {
          grid.createSpan({
            cls: "echo-journal__heatmap-day is-no-cell",
            attr: {
              role: "gridcell",
              title: `${fullDate(date)} · ${t("habit.noCell")}`,
              "aria-label": `${fullDate(date)} · ${t("habit.noCell")}`,
            },
          });
          continue;
        }

        const isSelected = this.state.selectedHabitId === habit.habitId && this.state.selectedDate === day.date;
        const cell = grid.createEl("button", {
          cls: `echo-journal__heatmap-day is-${day.state}${isSelected ? " is-selected" : ""}`,
          attr: {
            type: "button",
            role: "gridcell",
            tabindex: cells.length ? "-1" : "0",
            title: `${fullDate(day.date)} · ${stateLabel(day.state)}`,
            "aria-pressed": String(isSelected),
            "aria-label": t("habit.cellLabel", {
              habit: habit.label,
              date: fullDate(day.date),
              state: stateLabel(day.state),
              journalState: day.hasJournal ? t("common.hasEntry") : t("habit.noJournal"),
            }),
          },
        });
        cell.dataset.date = day.date;
        cell.dataset.state = day.state;
        cell.addEventListener("click", () => {
          for (const candidate of cells) {
            candidate.classList.remove("is-selected");
            candidate.setAttribute("aria-pressed", "false");
          }
          cell.classList.add("is-selected");
          cell.setAttribute("aria-pressed", "true");
          this.state.selectedHabitId = habit.habitId;
          this.state.selectedDate = day.date;
          void this.renderDayPreview(previewHost, day, today);
        });
        cell.addEventListener("keydown", (event) => this.moveHeatmapFocus(event, cells, cell));
        cells.push(cell);
      }
    }
  }

  private monthEnd(date: string): LocalDate {
    const parsed = parseLocalDate(date);
    const lastDay = new Date(parsed.getFullYear(), parsed.getMonth() + 1, 0, 12).getDate();
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  }

  private async renderDayPreview(host: HTMLElement, day: MicroHabitDay, today: LocalDate): Promise<void> {
    host.empty();
    const card = host.createDiv({ cls: "echo-journal__day-preview-card" });
    const top = card.createDiv({ cls: "echo-journal__day-preview-top" });
    const meta = top.createDiv({ cls: "echo-journal__day-preview-meta" });
    meta.createEl("strong", { text: fullDate(day.date) });
    meta.createSpan({ text: stateLabel(day.state), cls: `echo-journal__day-state-pill is-${day.state}` });

    const entry: JournalEntry | undefined = day.entry;
    if (day.hasJournal && entry) {
      const mood = moodById(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id);
      if (mood) {
        meta.createSpan({ text: `${mood.icon} ${displayMoodLabel(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id, entry.frontmatter.mood_label)}`, cls: "echo-journal__mood-pill" });
      }
      actionButton(top, t("common.openEntry"), () => {
        return this.plugin.openEntry(day.date, sourceRoute(HABIT_VIEW, this.getState(), this.contentEl.scrollTop));
      });
      const excerptEl = card.createEl("p", { cls: "echo-journal__day-preview-excerpt" });
      const body = entry.body || await this.plugin.journals.readBody(entry.path).catch(() => "");
      if (!excerptEl.isConnected) return;
      excerptEl.setText(summary(body, 140));
    } else {
      if (day.date <= today) {
        actionButton(top, t("habit.dayPreviewWrite"), () => {
          return this.plugin.openEditor(day.date, sourceRoute(HABIT_VIEW, this.getState(), this.contentEl.scrollTop));
        });
      }
      card.createEl("p", { text: t("habit.dayPreviewNoJournal"), cls: "echo-journal__muted" });
    }
  }

  private renderAiReflectionCard(
    parent: HTMLElement,
    range: DateRange,
    insights: readonly MicroHabitInsight[],
    cached: AiHabitReflection | null,
  ): void {
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__ai-reflection-card" });
    const header = card.createDiv({ cls: "echo-journal__panel-header" });
    const heading = header.createDiv();
    heading.createEl("h2", { text: t("habit.aiTitle") });
    if (!cached) heading.createEl("p", { text: t("habit.aiDesc"), cls: "echo-journal__muted" });

    const actions = header.createDiv({ cls: "echo-journal__panel-actions" });
    const configured = this.plugin.aiEchoes.isHabitReflectionEnabled();

    if (!configured) {
      actionButton(actions, t("common.goToSettings"), () => openPluginSettings(this.plugin));
      card.createEl("p", { text: t("habit.aiNotConfigured"), cls: "echo-journal__muted" });
      return;
    }

    const hasValidDays = insights.some((item) => item.validDays > 0);
    if (cached && !this.reflectionLoading) {
      actionButton(actions, t("habit.aiRegenerate"), () => this.runAiReflection(range, insights, true));
    } else {
      const btn = actionButton(
        actions,
        this.reflectionLoading ? t("habit.aiGenerating") : t("habit.aiGenerate"),
        () => this.runAiReflection(range, insights, false),
        true,
      );
      btn.disabled = this.reflectionLoading || !hasValidDays;
    }

    if (this.reflectionLoading) {
      card.createEl("p", { text: t("habit.aiGenerating"), cls: "echo-journal__muted", attr: { role: "status" } });
      return;
    }

    if (this.reflectionError) {
      card.createEl("p", {
        text: t("habit.aiFailed", { error: this.reflectionError }),
        cls: "echo-journal__field-error",
        attr: { role: "alert" },
      });
    }

    if (!cached) return;

    const body = card.createDiv({ cls: "echo-journal__ai-reflection-body" });
    if (cached.rhythmSummary) {
      const block = body.createDiv({ cls: "echo-journal__reflection-section" });
      block.createEl("h3", { text: t("habit.aiRhythm") });
      block.createEl("p", { text: cached.rhythmSummary });
    }

    if (cached.frictionPatterns.length > 0 || cached.tweakSuggestions.length > 0) {
      const cols = body.createDiv({ cls: "echo-journal__reflection-columns" });
      if (cached.frictionPatterns.length > 0) {
        const box = cols.createDiv({ cls: "echo-journal__reflection-box is-drainer" });
        box.createEl("h3", { text: t("habit.aiFriction") });
        const ul = box.createEl("ul");
        for (const item of cached.frictionPatterns) ul.createEl("li", { text: item });
      }
      if (cached.tweakSuggestions.length > 0) {
        const box = cols.createDiv({ cls: "echo-journal__reflection-box is-uplifter" });
        box.createEl("h3", { text: t("habit.aiTweaks") });
        const ul = box.createEl("ul");
        for (const item of cached.tweakSuggestions) ul.createEl("li", { text: item });
      }
    }

    if (cached.encouragement) {
      const note = body.createDiv({ cls: "echo-journal__reflection-note" });
      note.createEl("h3", { text: t("habit.aiEncouragement") });
      note.createEl("p", { text: cached.encouragement });
    }
  }

  private async runAiReflection(
    range: DateRange,
    insights: readonly MicroHabitInsight[],
    forceRefresh: boolean,
  ): Promise<void> {
    if (this.reflectionLoading) return;
    this.reflectionLoading = true;
    this.reflectionError = "";
    await this.render();
    try {
      const result = await this.plugin.aiEchoes.generateHabitReflection(range, insights, { forceRefresh });
      if (result.status === "error") {
        this.reflectionError = result.error ?? t("habit.unavailable");
      }
    } finally {
      this.reflectionLoading = false;
      await this.render();
    }
  }

  private moveHeatmapFocus(event: KeyboardEvent, cells: HTMLButtonElement[], current: HTMLButtonElement): void {
    const index = cells.indexOf(current);
    const offsets: Record<string, number> = {
      ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7,
      Home: -index, End: cells.length - 1 - index,
    };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(cells.length - 1, index + offsets[event.key]!));
    current.tabIndex = -1;
    cells[next]!.tabIndex = 0;
    cells[next]!.focus();
  }

  private renderRangeControls(parent: HTMLElement): HTMLElement {
    const toolbar = parent.createDiv({ cls: "echo-journal__report-toolbar" });
    const controls = toolbar.createDiv({ cls: "echo-journal__range-controls" });
    for (const [preset, label] of [
      ["last7", t("common.last7")],
      ["last30", t("common.last30")],
      ["month", t("common.thisMonth")],
      ["year", t("common.thisYear")],
      ["custom", t("common.custom")],
    ] as const) {
      const button = actionButton(controls, label, async () => {
        this.state.preset = preset;
        this.state.selectedDate = undefined;
        this.state.selectedHabitId = undefined;
        this.reflectionError = "";
        await this.render();
      });
      button.setAttribute("aria-pressed", String(this.state.preset === preset));
    }
    if (this.state.preset === "custom") {
      const dates = toolbar.createDiv({ cls: "echo-journal__custom-dates" });
      this.dateInput(dates, t("common.startDate"), this.state.customStart, (value) => { this.state.customStart = value; });
      this.dateInput(dates, t("common.endDate"), this.state.customEnd, (value) => { this.state.customEnd = value; });
      actionButton(dates, t("common.apply"), () => {
        this.state.selectedDate = undefined;
        this.state.selectedHabitId = undefined;
        this.reflectionError = "";
        return this.render();
      }, true);
    }
    return parent.createDiv({ cls: "echo-journal__field-error", attr: { role: "alert", "aria-live": "polite" } });
  }

  private dateInput(parent: HTMLElement, label: string, value: string, update: (value: string) => void): void {
    const wrapper = parent.createEl("label");
    wrapper.createSpan({ text: label });
    const input = wrapper.createEl("input", { type: "date", value });
    input.max = todayLocal();
    input.addEventListener("change", () => update(input.value));
  }
}
