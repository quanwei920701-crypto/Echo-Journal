import { ItemView, Platform, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { dateRange, datesBetween, todayLocal } from "../domain/date";
import type { DateRange, JournalEntry, LocalDate, MoodAppearance, MoodId, MoodReport, RangePreset } from "../domain/models";
import { displayMoodLabel, moodById } from "../domain/moods";
import { buildContinuousSpectrum, type SpectrumDayPoint } from "../domain/spectrum";
import {
  buildMoodHabitCorrelations,
  buildMoodTurningPoints,
  renderMoodReflectionMarkdown,
  type AiMoodReflection,
} from "../domain/reflections";
import { buildMoodReport } from "../domain/stats";
import type { EchoJournalPluginApi } from "../plugin-api";
import { SaveReviewNoteModal } from "./modals";
import { actionButton, clear, nav, openPluginSettings, pageHeader, showError, sourceRoute } from "./ui";
import { REPORT_VIEW } from "./view-constants";
import { formatMonthDay, t } from "../i18n";

interface ReportState {
  preset: RangePreset;
  customStart: string;
  customEnd: string;
  lastRange?: DateRange;
  highlightMoodId?: MoodId;
}

function formatReportDate(value: string): string {
  return value.replaceAll("-", ".");
}

export class ReportView extends ItemView {
  private refreshTimer?: number;
  private renderSequence = 0;
  private unsubscribeSettings?: () => void;
  private reflectionLoading = false;
  private reflectionError = "";
  private state: ReportState = {
    preset: "last30",
    customStart: todayLocal(),
    customEnd: todayLocal(),
  };

  constructor(leaf: WorkspaceLeaf, private readonly plugin: EchoJournalPluginApi) {
    super(leaf);
  }

  getViewType(): string { return REPORT_VIEW; }
  getDisplayText(): string { return t("report.title"); }
  getIcon(): string { return "chart-no-axes-combined"; }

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
      const incoming = state as Partial<ReportState>;
      this.state = { ...this.state, ...incoming };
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
    nav(this.contentEl, this.plugin, REPORT_VIEW);
    pageHeader(this.contentEl, t("report.title"), t("report.subtitle"));

    const section = this.contentEl.createEl("section", { cls: "echo-journal__report echo-journal__mood-view" });
    const errorEl = this.renderRangeControls(section);

    let range: DateRange;
    try {
      range = dateRange(
        this.state.preset,
        todayLocal(),
        this.state.preset === "custom" ? { start: this.state.customStart, end: this.state.customEnd } : undefined,
      );
      this.state.lastRange = range;
    } catch (error) {
      range = this.state.lastRange ?? dateRange("last30", todayLocal());
      errorEl.setText(error instanceof Error ? error.message : t("report.rangeInvalid"));
    }

    const loading = this.renderLoading(section);
    try {
      const entries = await this.plugin.journals.listEntries({ includeBody: true });
      const moodAiExplicitlyOff = this.plugin.settings.aiEcho?.enabled === true
        && this.plugin.settings.aiEcho.moodReflectionEnabled === false;
      const cached = moodAiExplicitlyOff ? null : await this.plugin.aiEchoes.getCachedMoodReflection(range);
      if (sequence !== this.renderSequence) return;
      loading.remove();

      const report = buildMoodReport(entries, range, this.plugin.settings);
      const metaBar = section.createDiv({ cls: "echo-journal__mood-meta-bar" });
      metaBar.createSpan({
        text: t("report.rangeCurrent", { start: formatReportDate(range.start), end: formatReportDate(range.end) }),
        cls: "echo-journal__report-range",
      });
      metaBar.createSpan({
        text: t("report.coverageSummary", { journals: report.current.journalCount, moods: report.current.moodCount }),
        cls: "echo-journal__muted",
      });

      this.renderSpectrumCard(section, range, entries);

      if (!report.current.moodCount) {
        const empty = section.createDiv({ cls: "echo-journal__empty" });
        empty.createEl("p", { text: t("report.empty") });
      } else {
        const grid = section.createDiv({ cls: "echo-journal__mood-panels" });
        this.renderBreakdownCard(grid, report);
        this.renderPatternsCard(grid, range, entries);
      }

      if (!moodAiExplicitlyOff) {
        this.renderAiReflectionCard(section, range, report, entries, cached?.data ?? null);
      }
    } catch (error) {
      if (sequence !== this.renderSequence) return;
      loading.remove();
      const block = section.createDiv({ cls: "echo-journal__error", attr: { role: "alert" } });
      block.createEl("p", { text: t("report.unavailable") });
      actionButton(block, t("common.retry"), () => this.render());
      showError(error, t("report.loadFailed"));
    }
  }

  private renderLoading(parent: HTMLElement): HTMLElement {
    const loading = parent.createDiv({ cls: "echo-journal__report-loading", attr: { role: "status", "aria-live": "polite" } });
    loading.createSpan({ text: t("report.loading"), cls: "echo-journal__sr-only" });
    for (let index = 0; index < 3; index += 1) loading.createDiv({ cls: "echo-journal__skeleton" });
    return loading;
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
        this.state.highlightMoodId = undefined;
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
        this.state.highlightMoodId = undefined;
        this.reflectionError = "";
        return this.render();
      }, true);
    }
    return parent.createDiv({ cls: "echo-journal__field-error", attr: { role: "alert", "aria-live": "polite" } });
  }

  private renderSpectrumCard(parent: HTMLElement, range: DateRange, entries: readonly JournalEntry[]): void {
    const isMobile = Platform.isMobile || document.body.classList.contains("is-mobile");
    const defaultHint = isMobile ? t("report.spectrumMobileHint") : t("report.spectrumHint");
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__spectrum-card" });
    const header = card.createDiv({ cls: "echo-journal__panel-header" });
    header.createEl("h2", { text: t("report.spectrumTitle") });
    const readout = header.createSpan({ text: defaultHint, cls: "echo-journal__spectrum-readout" });

    const byDate = new Map<LocalDate, JournalEntry>();
    for (const entry of entries) {
      if (entry.frontmatter.entry_type === "journal" && entry.date >= range.start && entry.date <= range.end) {
        byDate.set(entry.date, entry);
      }
    }

    const allDates = datesBetween(range);
    const points: SpectrumDayPoint[] = allDates.map((date) => {
      const entry = byDate.get(date);
      const mood: MoodAppearance | undefined = moodById(this.plugin.settings.moodAppearance, entry?.frontmatter.mood_id);
      return {
        date,
        moodId: mood?.id,
        moodColor: mood?.color,
        moodIcon: mood?.icon,
        moodLabel: mood ? displayMoodLabel(this.plugin.settings.moodAppearance, entry?.frontmatter.mood_id, entry?.frontmatter.mood_label) : undefined,
        hasEntry: Boolean(entry),
      };
    });

    const spectrum = buildContinuousSpectrum(points, this.state.highlightMoodId);
    if (!spectrum.hasAnyMood) {
      card.createEl("p", { text: t("report.spectrumEmpty"), cls: "echo-journal__muted" });
      return;
    }

    const ribbon = card.createDiv({
      cls: `echo-journal__spectrum-ribbon ${isMobile ? "is-static" : "is-interactive"}`,
      attr: isMobile
        ? { role: "img", "aria-label": t("report.spectrumTitle") }
        : { role: "group", tabindex: "0", "aria-label": t("report.spectrumTitle") },
    });

    const gradientLayer = ribbon.createDiv({ cls: "echo-journal__spectrum-gradient", attr: { "aria-hidden": "true" } });
    gradientLayer.style.background = spectrum.gradientCss;

    const maskLayer = ribbon.createDiv({
      cls: `echo-journal__spectrum-mask${spectrum.highlightMaskCss ? " is-active" : ""}`,
      attr: { "aria-hidden": "true" },
    });
    if (spectrum.highlightMaskCss) {
      maskLayer.style.background = spectrum.highlightMaskCss;
    }

    if (!isMobile) {
      const cursor = ribbon.createDiv({ cls: "echo-journal__spectrum-cursor", attr: { "aria-hidden": "true" } });
      let focusedIndex = Math.max(0, points.length - 1);
      let lastPointerType = "";

      const indexAtClientX = (clientX: number): { index: number; ratio: number } => {
        const rect = ribbon.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        const index = Math.round(ratio * Math.max(0, points.length - 1));
        return { index, ratio };
      };

      const showPoint = (index: number, ratioOverride?: number): void => {
        const clamped = Math.max(0, Math.min(points.length - 1, index));
        const point = points[clamped];
        if (!point) return;
        focusedIndex = clamped;
        const pct = ratioOverride ?? (points.length <= 1 ? 0.5 : clamped / (points.length - 1));
        cursor.style.left = `${(pct * 100).toFixed(2)}%`;
        cursor.addClass("is-visible");
        const label = point.moodColor
          ? `${formatMonthDay(point.date)} · ${point.moodIcon ?? ""} ${point.moodLabel ?? ""}`.trim()
          : `${formatMonthDay(point.date)} · ${t("report.spectrumUnrecorded")}`;
        readout.setText(label);
        ribbon.setAttribute("aria-label", `${t("report.spectrumTitle")} · ${label}`);
      };

      const clearPoint = (): void => {
        cursor.removeClass("is-visible");
        readout.setText(defaultHint);
        ribbon.setAttribute("aria-label", t("report.spectrumTitle"));
      };

      ribbon.addEventListener("pointerdown", (event) => {
        lastPointerType = event.pointerType;
      });
      ribbon.addEventListener("pointermove", (event) => {
        if (event.pointerType === "touch") return;
        const { index, ratio } = indexAtClientX(event.clientX);
        showPoint(index, ratio);
      });
      ribbon.addEventListener("mousemove", (event) => {
        if (lastPointerType === "touch") return;
        const { index, ratio } = indexAtClientX(event.clientX);
        showPoint(index, ratio);
      });
      ribbon.addEventListener("pointerleave", clearPoint);
      ribbon.addEventListener("mouseleave", clearPoint);
      ribbon.addEventListener("focus", () => showPoint(focusedIndex));
      ribbon.addEventListener("blur", clearPoint);
      ribbon.addEventListener("click", (event) => {
        if (lastPointerType === "touch") return;
        const { index } = indexAtClientX(event.clientX);
        const point = points[index];
        if (point?.hasEntry) {
          void this.plugin.openEntry(point.date, sourceRoute(REPORT_VIEW, this.getState(), this.contentEl.scrollTop));
        }
      });
      ribbon.addEventListener("keydown", (event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          showPoint(focusedIndex - 1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          showPoint(focusedIndex + 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          showPoint(0);
        } else if (event.key === "End") {
          event.preventDefault();
          showPoint(points.length - 1);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          const point = points[focusedIndex];
          if (point?.hasEntry) {
            void this.plugin.openEntry(point.date, sourceRoute(REPORT_VIEW, this.getState(), this.contentEl.scrollTop));
          }
        }
      });
    }

    const axis = card.createDiv({ cls: "echo-journal__spectrum-axis" });
    axis.createSpan({ text: formatMonthDay(range.start) });
    if (allDates.length > 2) {
      axis.createSpan({ text: formatMonthDay(allDates[Math.floor(allDates.length / 2)]!) });
    }
    axis.createSpan({ text: formatMonthDay(range.end) });
  }

  private renderBreakdownCard(parent: HTMLElement, report: MoodReport): void {
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__breakdown-card" });
    const header = card.createDiv({ cls: "echo-journal__panel-header" });
    header.createEl("h2", { text: t("report.breakdownTitle") });
    if (this.state.highlightMoodId) {
      const clearBtn = header.createEl("button", {
        text: t("report.breakdownFilterClear"),
        cls: "echo-journal__ghost-btn",
        attr: { type: "button" },
      });
      clearBtn.addEventListener("click", () => {
        this.state.highlightMoodId = undefined;
        void this.render();
      });
    }

    const sorted = [...report.slices].sort((a, b) => b.count - a.count);
    const list = card.createDiv({ cls: "echo-journal__breakdown-list" });
    for (const slice of sorted) {
      const mood = moodById(this.plugin.settings.moodAppearance, slice.id);
      const isSelected = this.state.highlightMoodId === slice.id;
      const isDimmed = Boolean(this.state.highlightMoodId && !isSelected);
      const row = list.createEl("button", {
        cls: `echo-journal__breakdown-row${isSelected ? " is-selected" : ""}${isDimmed ? " is-dimmed" : ""}`,
        attr: { type: "button", "aria-pressed": String(isSelected) },
      });
      row.dataset.moodId = slice.id;
      const top = row.createDiv({ cls: "echo-journal__breakdown-row-top" });
      top.createSpan({ text: `${mood?.icon ?? ""} ${slice.label}`.trim(), cls: "echo-journal__breakdown-label" });
      top.createSpan({
        text: `${t(slice.count === 1 ? "common.day" : "common.days", { count: slice.count })} · ${Math.round(slice.percent)}%`,
        cls: "echo-journal__breakdown-value",
      });
      const track = row.createDiv({ cls: "echo-journal__breakdown-track", attr: { "aria-hidden": "true" } });
      const fill = track.createDiv({ cls: "echo-journal__breakdown-fill" });
      fill.style.width = `${Math.max(4, Math.min(100, slice.percent))}%`;
      fill.style.setProperty("--echo-bar-color", mood?.color ?? slice.color);

      row.addEventListener("click", () => {
        this.state.highlightMoodId = isSelected ? undefined : slice.id;
        void this.render();
      });
    }
  }

  private renderPatternsCard(parent: HTMLElement, range: DateRange, entries: readonly JournalEntry[]): void {
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__patterns-card" });
    const header = card.createDiv({ cls: "echo-journal__panel-header" });
    header.createEl("h2", { text: t("report.patternsTitle") });

    const correlations = buildMoodHabitCorrelations(entries, range, this.plugin.settings.habits);
    const turningPoints = buildMoodTurningPoints(entries, range, this.plugin.settings.moodAppearance);

    if (correlations.length === 0 && turningPoints.length === 0) {
      card.createEl("p", { text: t("report.patternQuiet"), cls: "echo-journal__muted" });
      return;
    }

    if (correlations.length > 0) {
      const list = card.createDiv({ cls: "echo-journal__pattern-list" });
      for (const item of correlations) {
        const block = list.createDiv({ cls: "echo-journal__pattern-item" });
        block.createEl("p", {
          text: t("report.patternHabit", {
            habit: item.label,
            keptRate: item.keptCalmRate,
            missedRate: item.missedCalmRate,
          }),
        });
      }
    }

    if (turningPoints.length > 0) {
      const turning = card.createDiv({ cls: "echo-journal__turning-section" });
      turning.createEl("h3", { text: t("report.patternTurningHeading") });
      for (const point of turningPoints) {
        const btn = turning.createEl("button", {
          cls: "echo-journal__turning-card",
          attr: { type: "button" },
        });
        btn.createDiv({
          cls: "echo-journal__turning-title",
          text: t("report.patternTurningItem", {
            fromDate: formatMonthDay(point.fromDate),
            fromMood: `${point.fromMood.icon} ${point.fromMood.label}`,
            toDate: formatMonthDay(point.toDate),
            toMood: `${point.toMood.icon} ${point.toMood.label}`,
          }),
        });
        if (point.excerpt) {
          btn.createDiv({ text: point.excerpt, cls: "echo-journal__turning-excerpt" });
        }
        btn.addEventListener("click", () => {
          void this.plugin.openEntry(point.toDate, sourceRoute(REPORT_VIEW, this.getState(), this.contentEl.scrollTop));
        });
      }
    }
  }

  private renderAiReflectionCard(
    parent: HTMLElement,
    range: DateRange,
    report: MoodReport,
    entries: readonly JournalEntry[],
    cached: AiMoodReflection | null,
  ): void {
    const card = parent.createEl("article", { cls: "echo-journal__report-panel echo-journal__ai-reflection-card" });
    const header = card.createDiv({ cls: "echo-journal__panel-header" });
    const heading = header.createDiv();
    heading.createEl("h2", { text: t("report.aiTitle") });
    if (!cached) heading.createEl("p", { text: t("report.aiDesc"), cls: "echo-journal__muted" });

    const actions = header.createDiv({ cls: "echo-journal__panel-actions" });
    const configured = this.plugin.aiEchoes.isMoodReflectionEnabled();

    if (!configured) {
      actionButton(actions, t("common.goToSettings"), () => openPluginSettings(this.plugin));
      card.createEl("p", { text: t("report.aiNotConfigured"), cls: "echo-journal__muted" });
      return;
    }

    if (cached && !this.reflectionLoading) {
      actionButton(actions, t("report.saveReview"), () => this.openSaveReviewModal(cached, range));
      actionButton(actions, t("report.aiRegenerate"), () => this.runAiReflection(range, report, entries, true));
    } else {
      const btn = actionButton(
        actions,
        this.reflectionLoading ? t("report.aiGenerating") : t("report.aiGenerate"),
        () => this.runAiReflection(range, report, entries, false),
        true,
      );
      btn.disabled = this.reflectionLoading || report.current.journalCount === 0;
    }

    if (this.reflectionLoading) {
      card.createEl("p", { text: t("report.aiGenerating"), cls: "echo-journal__muted", attr: { role: "status" } });
      return;
    }

    if (this.reflectionError) {
      card.createEl("p", {
        text: t("report.aiFailed", { error: this.reflectionError }),
        cls: "echo-journal__field-error",
        attr: { role: "alert" },
      });
    }

    if (!cached) return;

    const body = card.createDiv({ cls: "echo-journal__ai-reflection-body" });
    if (cached.overview) {
      const block = body.createDiv({ cls: "echo-journal__reflection-section" });
      block.createEl("h3", { text: t("report.aiOverview") });
      block.createEl("p", { text: cached.overview });
    }

    if (cached.uplifters.length > 0 || cached.drainers.length > 0) {
      const cols = body.createDiv({ cls: "echo-journal__reflection-columns" });
      if (cached.uplifters.length > 0) {
        const up = cols.createDiv({ cls: "echo-journal__reflection-box is-uplifter" });
        up.createEl("h3", { text: t("report.aiUplifters") });
        const ul = up.createEl("ul");
        for (const item of cached.uplifters) ul.createEl("li", { text: item });
      }
      if (cached.drainers.length > 0) {
        const down = cols.createDiv({ cls: "echo-journal__reflection-box is-drainer" });
        down.createEl("h3", { text: t("report.aiDrainers") });
        const ul = down.createEl("ul");
        for (const item of cached.drainers) ul.createEl("li", { text: item });
      }
    }

    if (cached.turningPoint) {
      const block = body.createDiv({ cls: "echo-journal__reflection-section" });
      block.createEl("h3", { text: t("report.aiTurningPoint") });
      block.createEl("p", { text: cached.turningPoint });
    }

    if (cached.keyDates.length > 0) {
      const block = body.createDiv({ cls: "echo-journal__reflection-section" });
      block.createEl("h3", { text: t("report.aiKeyDates") });
      const chips = block.createDiv({ cls: "echo-journal__key-date-chips" });
      for (const item of cached.keyDates) {
        const chip = chips.createEl("button", {
          text: `${formatMonthDay(item.date)} · ${item.label}`,
          cls: "echo-journal__key-date-chip",
          attr: { type: "button" },
        });
        chip.addEventListener("click", () => {
          void this.plugin.openEntry(item.date, sourceRoute(REPORT_VIEW, this.getState(), this.contentEl.scrollTop));
        });
      }
    }

    if (cached.gentleNote) {
      const note = body.createDiv({ cls: "echo-journal__reflection-note" });
      note.createEl("h3", { text: t("report.aiGentleNote") });
      note.createEl("p", { text: cached.gentleNote });
    }
  }

  private async runAiReflection(
    range: DateRange,
    report: MoodReport,
    entries: readonly JournalEntry[],
    forceRefresh: boolean,
  ): Promise<void> {
    if (this.reflectionLoading) return;
    this.reflectionLoading = true;
    this.reflectionError = "";
    await this.render();
    try {
      const result = await this.plugin.aiEchoes.generateMoodReflection(range, report, entries, { forceRefresh });
      if (result.status === "error") {
        this.reflectionError = result.error ?? t("report.unavailable");
      }
    } finally {
      this.reflectionLoading = false;
      await this.render();
    }
  }

  private openSaveReviewModal(reflection: AiMoodReflection, range: DateRange): void {
    const markdown = renderMoodReflectionMarkdown(reflection, range, {
      title: t("report.mdTitle"),
      periodLabel: t("report.mdPeriod"),
      overviewHeading: t("report.aiOverview"),
      upliftersHeading: t("report.aiUplifters"),
      drainersHeading: t("report.aiDrainers"),
      turningPointHeading: t("report.aiTurningPoint"),
      keyDatesHeading: t("report.aiKeyDates"),
      gentleNoteHeading: t("report.aiGentleNote"),
      generatedAtLabel: t("report.mdGenerated"),
    });
    const defaultName = t("report.saveReviewDefaultName", { start: range.start, end: range.end });
    new SaveReviewNoteModal(this.plugin, defaultName, markdown).open();
  }

  private dateInput(parent: HTMLElement, label: string, value: string, update: (value: string) => void): void {
    const wrapper = parent.createEl("label");
    wrapper.createSpan({ text: label });
    const input = wrapper.createEl("input", { type: "date", value });
    input.max = todayLocal();
    input.addEventListener("change", () => update(input.value));
  }
}
