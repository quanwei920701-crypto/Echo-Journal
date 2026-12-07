import type { DateRange, LocalDate, RangePreset } from "./models";
import { formatDisplayDate, t } from "../i18n";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string") return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day, 12);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

export function parseLocalDate(value: LocalDate): Date {
  if (!isLocalDate(value)) throw new Error(t("error.invalidLocalDate"));
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day, 12);
}

export function formatLocalDate(date: Date): LocalDate {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function todayLocal(now = new Date()): LocalDate {
  return formatLocalDate(now);
}

export function addDays(value: LocalDate, amount: number): LocalDate {
  const date = parseLocalDate(value);
  date.setDate(date.getDate() + amount);
  return formatLocalDate(date);
}

export function compareDates(left: LocalDate, right: LocalDate): number {
  return left.localeCompare(right);
}

export function dateRange(preset: RangePreset, today: LocalDate, custom?: DateRange): DateRange {
  if (!isLocalDate(today)) throw new Error(t("error.invalidToday"));
  if (preset === "last30") return { start: addDays(today, -29), end: today };
  if (preset === "last7") return { start: addDays(today, -6), end: today };
  if (preset === "month") return { start: `${today.slice(0, 7)}-01`, end: today };
  if (preset === "year") return { start: `${today.slice(0, 4)}-01-01`, end: today };
  if (!custom || !isLocalDate(custom.start) || !isLocalDate(custom.end) || custom.start > custom.end) {
    throw new Error(t("error.startAfterEnd"));
  }
  const end = custom.end > today ? today : custom.end;
  if (custom.start > end) throw new Error(t("error.startAfterEnd"));
  return { start: custom.start, end };
}

export function datesBetween(range: DateRange): LocalDate[] {
  const result: LocalDate[] = [];
  for (let current = range.start; current <= range.end; current = addDays(current, 1)) result.push(current);
  return result;
}

export function rangeDayCount(range: DateRange): number {
  return datesBetween(range).length;
}

export function previousEqualRange(range: DateRange): DateRange {
  const days = rangeDayCount(range);
  const end = addDays(range.start, -1);
  return { start: addDays(end, -(days - 1)), end };
}

export function dateInRange(date: LocalDate, range: DateRange): boolean {
  return date >= range.start && date <= range.end;
}

export function fullDate(value: LocalDate): string {
  return formatDisplayDate(value);
}
