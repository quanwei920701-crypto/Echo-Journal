import { ItemView, Notice, TFile, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { addDays, formatLocalDate, fullDate, parseLocalDate, todayLocal } from "../domain/date";
import { displayMoodLabel, moodById, sortedMoods } from "../domain/moods";
import { resolveHomePrimaryAction } from "../domain/flow";
import type { JournalDraft, JournalEntry, LocalDate, MoodId } from "../domain/models";
import type { EchoJournalPluginApi } from "../plugin-api";
import { ChangeEntryDateModal } from "./modals";
import { actionButton, clear, iconButton, nav, pageHeader, renderHabitResults, showError, sourceRoute, summary } from "./ui";
import { createCalendarPeriodPicker } from "./calendar-period-picker";
import { createCalendarGrid } from "./calendar-grid";
import { HOME_VIEW } from "./view-constants";
import { t } from "../i18n";

interface HomeState {
  month: string;
  selected?: LocalDate;
  collapsed?: boolean;
  weekAnchor?: LocalDate;
}

export class HomeView extends ItemView {
  private state: HomeState = { month: todayLocal().slice(0, 7) };
  private refreshTimer?: number;
  private renderSequence = 0;
  private unsubscribeSettings?: () => void;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: EchoJournalPluginApi) {
    super(leaf);
  }

  getViewType(): string { return HOME_VIEW; }
  getDisplayText(): string { return t("product.name"); }
  getIcon(): string { return "book-heart"; }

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

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (state && typeof state === "object") this.state = { ...this.state, ...(state as Partial<HomeState>) };
    await this.render();
  }

  getState(): Record<string, unknown> { return { ...this.state }; }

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
    const today = todayLocal();
    const [entries, drafts] = await Promise.all([
      this.plugin.journals.listEntries(),
      this.plugin.journals.listDrafts(),
    ]);
    if (sequence !== this.renderSequence) return;
    clear(this.contentEl);
    nav(this.contentEl, this.plugin, HOME_VIEW);
    const byDate = new Map(entries.map((entry) => [entry.date, entry]));
    const draftByDate = new Map(drafts.filter((draft) => !byDate.has(draft.date)).map((draft) => [draft.date, draft]));
    const header = pageHeader(this.contentEl, fullDate(today));
    const selected = this.state.selected;
    const primaryAction = resolveHomePrimaryAction({
      today,
      selected,
      hasTodayEntry: byDate.has(today),
      hasTodayDraft: draftByDate.has(today),
      hasSelectedEntry: selected ? byDate.has(selected) : false,
      hasSelectedDraft: selected ? draftByDate.has(selected) : false,
    });
    const hasHeaderPrimaryAction = Boolean(primaryAction);
    if (primaryAction) {
      actionButton(header, primaryAction.label, () => this.plugin.openEditor(primaryAction.date, sourceRoute(HOME_VIEW, this.getState(), this.contentEl.scrollTop)), true);
    }

    const layout = this.contentEl.createDiv({ cls: "echo-journal__home-layout" });
    this.renderCalendar(layout, byDate, draftByDate, today);
    if (this.state.selected) {
      await this.renderSummary(layout, byDate.get(this.state.selected), draftByDate.get(this.state.selected), this.state.selected, today, sequence, hasHeaderPrimaryAction);
    } else if (byDate.has(today) || draftByDate.has(today)) {
      await this.renderSummary(layout, byDate.get(today), draftByDate.get(today), today, today, sequence, hasHeaderPrimaryAction);
    }
  }

  private renderCalendar(
    parent: HTMLElement,
    byDate: Map<LocalDate, JournalEntry>,
    draftByDate: Map<LocalDate, JournalDraft>,
    today: LocalDate,
  ): void {
    const collapsed = this.state.collapsed === true;
    const weekAnchor = this.resolveWeekAnchor(today);
    const card = parent.createDiv({
      cls: `echo-journal__card echo-journal__calendar-card${collapsed ? " is-collapsed" : ""}`,
    });
    const controls = card.createDiv({ cls: "echo-journal__calendar-controls" });
    iconButton(
      controls,
      "chevron-left",
      collapsed ? t("common.previousWeek") : t("common.previousMonth"),
      () => (collapsed ? this.moveWeek(-1, today) : this.moveMonth(-1)),
    );
    createCalendarPeriodPicker(controls, this.state.month, async (month, restoreTo) => {
      this.state.month = month;
      this.state.selected = undefined;
      this.state.weekAnchor = month === today.slice(0, 7) ? today : `${month}-01`;
      await this.render();
      this.focusAfterRender(`.echo-journal__${restoreTo}-dropdown > summary`);
    });
    iconButton(
      controls,
      "chevron-right",
      collapsed ? t("common.nextWeek") : t("common.nextMonth"),
      () => (collapsed ? this.moveWeek(1, today) : this.moveMonth(1)),
    );
    const subbar = controls.createDiv({ cls: "echo-journal__calendar-subbar" });
    const todayBtn = actionButton(subbar, t("calendar.backToday"), async () => {
      this.state.month = today.slice(0, 7);
      this.state.selected = today;
      this.state.weekAnchor = today;
      await this.render();
      this.focusCalendar(Number(today.slice(-2)), today);
    });
    todayBtn.addClass("echo-journal__calendar-today-btn");
    const modeWrap = subbar.createEl("label", { cls: "echo-journal__calendar-mode" });
    modeWrap.createSpan({ text: t("calendar.displayStyle") });
    const mode = modeWrap.createEl("select", { attr: { "aria-label": t("calendar.pastMoodStyle") } });
    for (const [value, label] of [["none", t("calendar.none")], ["color", t("calendar.color")], ["icon", t("calendar.icon")]] as const) {
      const option = mode.createEl("option", { text: label, value });
      option.selected = this.plugin.settings.calendarMoodDisplay === value;
    }
    mode.addEventListener("change", () => void (async () => {
      this.plugin.settings.calendarMoodDisplay = mode.value as "none" | "color" | "icon";
      await this.plugin.saveSettings();
      await this.render();
      this.focusAfterRender(".echo-journal__calendar-mode select");
    })());
    createCalendarGrid(card, {
      month: this.state.month,
      today,
      selected: this.state.selected,
      entries: byDate,
      drafts: draftByDate,
      moods: this.plugin.settings.moodAppearance,
      moodDisplay: this.plugin.settings.calendarMoodDisplay,
      context: "home",
      viewMode: collapsed ? "week" : "month",
      weekAnchor,
      onSelect: async (date) => {
        this.state.selected = date;
        this.state.weekAnchor = date;
        this.state.month = date.slice(0, 7);
        await this.render();
        this.focusCalendar(Number(date.slice(-2)), date);
      },
      onMoveMonth: (offset, preferredDay) => this.moveMonth(offset, preferredDay),
      onMoveWeek: (offset) => this.moveWeek(offset, today),
    });

    const collapseBtn = card.createEl("button", {
      cls: "echo-journal__calendar-collapse-btn",
      attr: { type: "button", "aria-expanded": String(!collapsed) },
    });
    const collapseIcon = collapseBtn.createSpan({ cls: "echo-journal__btn-icon", attr: { "aria-hidden": "true" } });
    setIcon(collapseIcon, collapsed ? "chevron-down" : "chevron-up");
    collapseBtn.createSpan({ text: t(collapsed ? "calendar.expandMonth" : "calendar.collapseWeek") });
    collapseBtn.addEventListener("click", () => void (async () => {
      const nextCollapsed = !this.state.collapsed;
      this.state.collapsed = nextCollapsed;
      if (nextCollapsed) {
        this.state.weekAnchor = this.state.selected
          ?? (this.state.month === today.slice(0, 7) ? today : `${this.state.month}-01`);
      }
      await this.render();
      this.focusAfterRender(".echo-journal__calendar-collapse-btn");
    })());
  }

  private async renderSummary(
    parent: HTMLElement,
    entry: JournalEntry | undefined,
    draft: JournalDraft | undefined,
    date: LocalDate,
    today: LocalDate,
    sequence: number,
    hasHeaderPrimaryAction: boolean,
  ): Promise<void> {
    const card = parent.createDiv({ cls: "echo-journal__card echo-journal__date-summary" });
    const summaryHeader = card.createDiv({ cls: "echo-journal__summary-header" });
    summaryHeader.createEl("h2", { text: fullDate(date) });
    if (!entry && draft) {
      summaryHeader.createSpan({ text: t("home.draftBadge"), cls: "echo-journal__draft-badge" });
      card.createEl("p", { text: t("home.draftHint"), cls: "echo-journal__muted" });
      const body = await this.plugin.journals.readBody(draft.path);
      if (sequence !== this.renderSequence) return;
      card.createEl("p", { text: summary(body, 160), cls: "echo-journal__summary-body" });
      const quickForm = card.createDiv({ cls: "echo-journal__draft-finalize" });
      const moodOptional = this.plugin.settings.allowSaveWithoutMood === true;
      const select = quickForm.createEl("select", {
        cls: "echo-journal__draft-mood-select",
        attr: { "aria-label": moodOptional ? t("editor.moodOptional") : t("editor.moodRequired") },
      });
      select.createEl("option", { text: moodOptional ? t("home.draftMoodOptional") : t("home.draftMoodPrompt"), value: "" });
      for (const mood of sortedMoods(this.plugin.settings.moodAppearance)) {
        select.createEl("option", { text: `${mood.icon} ${mood.label}`, value: mood.id });
      }
      const actions = card.createDiv({ cls: "echo-journal__draft-actions" });
      const confirmBtn = actionButton(actions, t("home.confirmDraft"), async () => {
        const chosen = select.value ? select.value as MoodId : undefined;
        const moodOptionalNow = this.plugin.settings.allowSaveWithoutMood === true;
        if (!chosen && !moodOptionalNow) {
          new Notice(t("editor.chooseMoodError"));
          select.focus();
          return;
        }
        confirmBtn.disabled = true;
        try {
          await this.plugin.journals.finalizeDraftByDate(date, chosen);
          new Notice(t("editor.saved"));
          await this.render();
        } catch (error) {
          confirmBtn.disabled = false;
          showError(error, t("editor.save"));
        }
      }, true);
      actionButton(actions, t("home.continueDraft"), () => this.plugin.openEditor(date, sourceRoute(HOME_VIEW, this.getState(), this.contentEl.scrollTop)));
      actionButton(actions, t("entry.changeDate"), () => {
        const file = this.app.vault.getAbstractFileByPath(draft.path);
        if (!(file instanceof TFile)) {
          showError(new Error(t("entry.missing")), t("entry.changeDate"));
          return;
        }
        new ChangeEntryDateModal(this.plugin, file, date, {
          onChanged: async (result) => {
            this.state.selected = result.targetDate;
            this.state.month = result.targetDate.slice(0, 7);
            this.state.weekAnchor = result.targetDate;
            await this.render();
          },
        }).open();
      });
      return;
    }
    if (!entry) {
      card.createEl("p", { text: date === today ? t("home.noToday") : t("home.noDate") });
      if (date < today) actionButton(card, t("home.backfill"), () => this.plugin.openEditor(date, sourceRoute(HOME_VIEW, this.getState(), this.contentEl.scrollTop)), !hasHeaderPrimaryAction);
      return;
    }
    const mood = moodById(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id);
    if (mood) summaryHeader.createSpan({ text: `${mood.icon} ${displayMoodLabel(this.plugin.settings.moodAppearance, entry.frontmatter.mood_id, entry.frontmatter.mood_label)}`, cls: "echo-journal__mood-pill" });
    const done = entry.frontmatter.habits_done ?? [];
    const notDone = entry.frontmatter.habits_not_done ?? [];
    const mini = entry.frontmatter.habits_mini ?? [];
    renderHabitResults(card, done, notDone, entry.frontmatter.habit_labels ?? [], mini);
    const body = entry.body || await this.plugin.journals.readBody(entry.path);
    if (sequence !== this.renderSequence) return;
    card.createEl("p", { text: summary(body, 160), cls: "echo-journal__summary-body" });
    if (entry.tags.length) card.createEl("p", { text: entry.tags.map((tag) => `#${tag}`).join(" "), cls: "echo-journal__tags" });
    const summaryActions = card.createDiv({ cls: "echo-journal__summary-actions" });
    actionButton(summaryActions, t("common.openEntry"), async () => {
      try {
        await this.plugin.openEntry(date, sourceRoute(HOME_VIEW, this.getState(), this.contentEl.scrollTop));
      } catch (error) { showError(error, t("entry.loadFailed")); }
    }, !hasHeaderPrimaryAction);
    const echoBtn = actionButton(summaryActions, t("home.viewEchoes"), () => this.plugin.openEcho({
      arrival: "browse",
      mode: date === today ? "today" : "past",
      date,
    }));
    echoBtn.addClass("echo-journal__summary-echo-btn");
    actionButton(summaryActions, t("entry.changeDate"), () => {
      const file = this.app.vault.getAbstractFileByPath(entry.path);
      if (!(file instanceof TFile)) {
        showError(new Error(t("entry.missing")), t("entry.changeDate"));
        return;
      }
      new ChangeEntryDateModal(this.plugin, file, date, {
        onChanged: async (result) => {
          this.state.selected = result.targetDate;
          this.state.month = result.targetDate.slice(0, 7);
          this.state.weekAnchor = result.targetDate;
          await this.render();
        },
      }).open();
    });
  }

  private resolveWeekAnchor(today: LocalDate): LocalDate {
    return this.state.weekAnchor
      ?? this.state.selected
      ?? (this.state.month === today.slice(0, 7) ? today : `${this.state.month}-01`);
  }

  private async moveWeek(offset: number, today: LocalDate): Promise<void> {
    const nextAnchor = addDays(this.resolveWeekAnchor(today), offset * 7);
    this.state.weekAnchor = nextAnchor;
    this.state.month = nextAnchor.slice(0, 7);
    await this.render();
    this.focusCalendar(undefined, nextAnchor);
  }

  private async moveMonth(offset: number, preferredDay?: number): Promise<void> {
    const date = parseLocalDate(`${this.state.month}-01`);
    date.setMonth(date.getMonth() + offset);
    this.state.month = formatLocalDate(date).slice(0, 7);
    this.state.selected = undefined;
    this.state.weekAnchor = `${this.state.month}-01`;
    await this.render();
    this.focusCalendar(preferredDay);
  }

  private focusCalendar(preferredDay?: number, exactDate?: LocalDate): void {
    window.requestAnimationFrame(() => {
      const buttons = Array.from(this.contentEl.querySelectorAll<HTMLButtonElement>(".echo-journal__calendar-day:not(:disabled)"));
      const suffix = preferredDay ? `-${String(preferredDay).padStart(2, "0")}` : "";
      const target = (exactDate ? buttons.find((button) => button.dataset.date === exactDate) : undefined)
        ?? buttons.find((button) => suffix && button.dataset.date?.endsWith(suffix))
        ?? buttons[0];
      for (const button of buttons) button.tabIndex = button === target ? 0 : -1;
      (target ?? this.contentEl.querySelector<HTMLElement>(".echo-journal__month-dropdown > summary"))?.focus();
    });
  }

  private focusAfterRender(selector: string): void {
    window.requestAnimationFrame(() => this.contentEl.querySelector<HTMLElement>(selector)?.focus());
  }
}
