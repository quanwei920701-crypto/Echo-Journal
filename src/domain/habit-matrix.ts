import { parseLocalDate } from "./date";
import type { LocalDate } from "./models";

export interface ContributionMonthLabel {
  weekIndex: number;
  monthKey: string;
  includeYear: boolean;
}

export interface ContributionMatrix {
  weeks: Array<Array<LocalDate | null>>;
  monthLabels: ContributionMonthLabel[];
  isDense: boolean;
}

const DENSE_WEEK_THRESHOLD = 14;

/**
 * Arranges a chronological list of local dates into a continuous GitHub-style
 * contribution matrix: week columns (left to right) x 7 weekday rows (Sun=0..Sat=6).
 */
export function buildContributionMatrix(dates: readonly LocalDate[]): ContributionMatrix {
  if (!dates.length) {
    return { weeks: [], monthLabels: [], isDense: false };
  }

  const firstWeekday = parseLocalDate(dates[0]!).getDay();
  const slots: Array<LocalDate | null> = Array.from({ length: firstWeekday }, () => null);
  for (const date of dates) slots.push(date);
  while (slots.length % 7 !== 0) slots.push(null);

  const weeks: Array<Array<LocalDate | null>> = [];
  for (let offset = 0; offset < slots.length; offset += 7) {
    weeks.push(slots.slice(offset, offset + 7));
  }

  const monthLabels: ContributionMonthLabel[] = [];
  let lastYear = "";

  for (let weekIndex = 0; weekIndex < weeks.length; weekIndex += 1) {
    const column = weeks[weekIndex]!;
    const present = column.filter((d): d is LocalDate => d !== null);
    if (!present.length) continue;

    const firstOfMonth = present.find((d) => d.endsWith("-01"));
    if (weekIndex === 0) {
      let chosen = present[0]!.slice(0, 7);
      if (firstOfMonth) {
        const newMonthKey = firstOfMonth.slice(0, 7);
        const oldMonthDays = present.filter((d) => d.slice(0, 7) !== newMonthKey).length;
        if (oldMonthDays <= 2) chosen = newMonthKey;
      }
      lastYear = chosen.slice(0, 4);
      monthLabels.push({ weekIndex: 0, monthKey: chosen, includeYear: false });
      continue;
    }

    if (!firstOfMonth) continue;
    const monthKey = firstOfMonth.slice(0, 7);
    const previous = monthLabels[monthLabels.length - 1];
    if (previous?.monthKey === monthKey) continue;

    // Avoid overlapping labels when column 0 only carried a tiny tail of the prior month.
    if (previous && previous.weekIndex === 0 && weekIndex === 1) {
      monthLabels.pop();
      lastYear = monthKey.slice(0, 4);
      monthLabels.push({ weekIndex, monthKey, includeYear: false });
      continue;
    }

    const year = monthKey.slice(0, 4);
    const includeYear = Boolean(lastYear) && year !== lastYear;
    lastYear = year;
    monthLabels.push({ weekIndex, monthKey, includeYear });
  }

  return {
    weeks,
    monthLabels,
    isDense: weeks.length > DENSE_WEEK_THRESHOLD,
  };
}
