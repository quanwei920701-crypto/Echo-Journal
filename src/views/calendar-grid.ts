import { fullDate } from "../domain/date";
import { moodById } from "../domain/moods";
import type { CalendarMoodDisplay, JournalDraft, JournalEntry, LocalDate, MoodAppearance } from "../domain/models";
import { monthGrid, weekGrid } from "../domain/calendar-navigation";
import { t } from "../i18n";

interface CalendarGridOptions {
  month: string;
  today: LocalDate;
  selected?: LocalDate;
  entries: Map<LocalDate, JournalEntry>;
  drafts?: Map<LocalDate, JournalDraft>;
  moods: MoodAppearance[];
  moodDisplay?: CalendarMoodDisplay;
  context: "home" | "echo";
  viewMode?: "month" | "week";
  weekAnchor?: LocalDate;
  onSelect(date: LocalDate): void | Promise<void>;
  onMoveMonth?(offset: number, preferredDay: number): void | Promise<void>;
  onMoveWeek?(offset: number): void | Promise<void>;
}

export function createCalendarGrid(parent: HTMLElement, options: CalendarGridOptions): HTMLElement {
  const isWeek = options.viewMode === "week" && Boolean(options.weekAnchor);
  const grid = parent.createDiv({
    cls: `echo-journal__calendar is-${options.context}${isWeek ? " is-week-strip" : ""}`,
    attr: { role: "grid", "aria-label": t("calendar.label", { month: options.month }) },
  });
  for (const weekday of t("calendar.weekdays").split(",")) {
    grid.createDiv({ text: weekday, cls: "echo-journal__weekday", attr: { role: "columnheader" } });
  }
  const slots = isWeek && options.weekAnchor ? weekGrid(options.weekAnchor) : monthGrid(options.month);
  const firstWeekday = slots.findIndex(Boolean);
  const buttons: HTMLButtonElement[] = [];
  for (const dateValue of slots) {
    if (!dateValue) {
      grid.createDiv({ cls: "echo-journal__calendar-spacer", attr: { role: "presentation", "aria-hidden": "true" } });
      continue;
    }
    const date = dateValue;
    const day = Number(date.slice(-2));
    const entry = options.entries.get(date);
    const draft = !entry && options.context === "home" ? options.drafts?.get(date) : undefined;
    const mood = entry ? moodById(options.moods, entry.frontmatter.mood_id) : undefined;
    const isFuture = date > options.today;
    const selectable = options.context === "home" ? !isFuture : Boolean(entry) && date < options.today;
    const classes = ["echo-journal__calendar-day"];
    if (date === options.today) classes.push("is-today");
    if (date === options.selected) classes.push(options.context === "echo" ? "is-baseline" : "is-selected");
    if (isWeek && date.slice(0, 7) !== options.month) classes.push("is-outside-month");
    if (entry) classes.push("has-entry");
    else if (draft) classes.push("is-draft");
    else classes.push("has-no-entry");
    if (isFuture) classes.push("is-future");
    if (mood && options.moodDisplay === "color") classes.push("has-mood-color");
    if (mood && options.moodDisplay === "icon") classes.push("has-mood-icon");
    const status = [
      date === options.today ? t("common.today") : "",
      entry ? t("common.hasEntry") : draft ? t("common.draft") : t("common.noEntry"),
      mood ? t("calendar.moodStatus", { mood: mood.label }) : "",
      isFuture ? t("common.futureDate") : "",
      date === options.selected && options.context === "echo" ? t("common.currentBaseline") : "",
    ].filter(Boolean).join("; ");
    const button = grid.createEl("button", {
      cls: classes.join(" "),
      attr: { type: "button", role: "gridcell", "aria-label": t("calendar.cellLabel", { date: fullDate(date), status }), "aria-selected": String(date === options.selected) },
    });
    button.dataset.date = date;
    if (mood) button.style.setProperty("--echo-mood-color", mood.color);
    button.createSpan({
      text: String(day),
      cls: "echo-journal__calendar-number",
      attr: date === options.today ? { "data-today-badge": t("calendar.todayBadge") } : undefined,
    });
    if (draft) button.createSpan({ cls: "echo-journal__draft-indicator", attr: { "aria-hidden": "true" } });
    if (mood && options.moodDisplay === "icon") button.createSpan({ text: mood.icon, cls: "echo-journal__calendar-mood-icon", attr: { "aria-hidden": "true" } });
    button.disabled = !selectable;
    if (selectable) button.addEventListener("click", () => void options.onSelect(date));
    button.addEventListener("keydown", (event) => {
      const current = buttons.indexOf(button);
      let next = current;
      if (isWeek && (event.key === "ArrowUp" || event.key === "PageUp")) {
        event.preventDefault();
        void options.onMoveWeek?.(-1);
        return;
      }
      if (isWeek && (event.key === "ArrowDown" || event.key === "PageDown")) {
        event.preventDefault();
        void options.onMoveWeek?.(1);
        return;
      }
      if (event.key === "ArrowRight") next += 1;
      else if (event.key === "ArrowLeft") next -= 1;
      else if (event.key === "ArrowDown") next += 7;
      else if (event.key === "ArrowUp") next -= 7;
      else if (event.key === "Home") next -= (firstWeekday + current) % 7;
      else if (event.key === "End") next += 6 - ((firstWeekday + current) % 7);
      else if (event.key === "PageUp") { event.preventDefault(); void options.onMoveMonth?.(-1, day); return; }
      else if (event.key === "PageDown") { event.preventDefault(); void options.onMoveMonth?.(1, day); return; }
      else return;
      event.preventDefault();
      next = Math.max(0, Math.min(buttons.length - 1, next));
      const direction = next >= current ? 1 : -1;
      while (next >= 0 && next < buttons.length && buttons[next]?.disabled) next += direction;
      const target = buttons[next];
      if (target && !target.disabled) {
        for (const candidate of buttons) candidate.tabIndex = -1;
        target.tabIndex = 0;
        target.focus();
      }
    });
    buttons.push(button);
  }
  const enabled = buttons.filter((button) => !button.disabled);
  const initial = enabled.find((button) => button.dataset.date === options.selected) ?? enabled[0];
  for (const button of buttons) button.tabIndex = button === initial ? 0 : -1;
  return grid;
}
