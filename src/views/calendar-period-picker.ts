import { setIcon } from "obsidian";
import { monthKey, MONTH_NUMBERS, yearGrid, yearGridStart } from "../domain/calendar-navigation";
import { setupGridDropdown } from "./mood-pickers";
import { t } from "../i18n";

type MonthChange = (month: string, restoreTo: "year" | "month") => void | Promise<void>;

function periodArrow(parent: HTMLElement, icon: string, label: string, action: () => void): void {
  const button = parent.createEl("button", { attr: { type: "button", title: label, "aria-label": label } });
  setIcon(button, icon);
  button.addEventListener("click", action);
}

export function createCalendarPeriodPicker(parent: HTMLElement, current: string, onChange: MonthChange): HTMLElement {
  const [year, month] = current.split("-").map(Number) as [number, number];
  const picker = parent.createDiv({ cls: "echo-journal__period-picker" });

  const yearDetails = picker.createEl("details", { cls: "echo-journal__grid-dropdown echo-journal__year-dropdown" });
  yearDetails.createEl("summary", { text: t("calendar.yearSummary", { year }), attr: { "aria-label": t("calendar.yearOpen", { year }), "aria-expanded": "false" } });
  const yearPanel = yearDetails.createDiv({ cls: "echo-journal__dropdown-panel echo-journal__year-panel" });
  const yearHeader = yearPanel.createDiv({ cls: "echo-journal__year-page-header" });
  let pageStart = yearGridStart(year);
  const rangeLabel = yearHeader.createEl("strong");
  const yearOptions = yearPanel.createDiv({ cls: "echo-journal__year-options" });

  const renderYears = (): void => {
    rangeLabel.setText(`${pageStart}–${pageStart + 11}`);
    yearOptions.empty();
    for (const candidate of yearGrid(pageStart)) {
      const button = yearOptions.createEl("button", {
        text: String(candidate),
        cls: candidate === year ? "is-selected" : "",
        attr: { type: "button", "aria-pressed": String(candidate === year) },
      });
      button.addEventListener("click", () => {
        yearDetails.open = false;
        void onChange(monthKey(candidate, month), "year");
      });
    }
  };

  periodArrow(yearHeader, "chevrons-left", t("calendar.previousYears"), () => {
    pageStart -= 12;
    renderYears();
  });
  periodArrow(yearHeader, "chevrons-right", t("calendar.nextYears"), () => {
    pageStart += 12;
    renderYears();
  });
  renderYears();
  setupGridDropdown(yearDetails, yearPanel, 4);

  const monthDetails = picker.createEl("details", { cls: "echo-journal__grid-dropdown echo-journal__month-dropdown" });
  monthDetails.createEl("summary", { text: t("calendar.monthSummary", { month }), attr: { "aria-label": t("calendar.monthOpen", { month }), "aria-expanded": "false" } });
  const monthOptions = monthDetails.createDiv({ cls: "echo-journal__dropdown-panel echo-journal__month-options" });
  for (const candidate of MONTH_NUMBERS) {
    const selected = candidate === month;
    const button = monthOptions.createEl("button", {
      text: t("calendar.monthSummary", { month: candidate }),
      cls: selected ? "is-selected" : "",
      attr: { type: "button", "aria-pressed": String(selected) },
    });
    button.addEventListener("click", () => {
      monthDetails.open = false;
      void onChange(monthKey(year, candidate), "month");
    });
  }
  setupGridDropdown(monthDetails, monthOptions, 4);

  return picker;
}
