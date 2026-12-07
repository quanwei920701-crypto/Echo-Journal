export const MONTH_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export function yearGridStart(year: number): number {
  return Math.floor(year / 10) * 10 - 1;
}

export function yearGrid(start: number): number[] {
  return Array.from({ length: 12 }, (_, index) => start + index);
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function monthGrid(monthValue: string): Array<string | null> {
  const [year, month] = monthValue.split("-").map(Number) as [number, number];
  const firstWeekday = new Date(year, month - 1, 1, 12).getDay();
  const dayCount = new Date(year, month, 0, 12).getDate();
  return Array.from({ length: 42 }, (_, slot) => {
    const day = slot - firstWeekday + 1;
    return day < 1 || day > dayCount ? null : `${monthValue}-${String(day).padStart(2, "0")}`;
  });
}

export function weekGrid(anchorDate: string): string[] {
  const [year, month, day] = anchorDate.split("-").map(Number) as [number, number, number];
  const anchor = new Date(year, month - 1, day, 12);
  const sunday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay(), 12);
  return Array.from({ length: 7 }, (_, offset) => {
    const current = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + offset, 12);
    return `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, "0")}-${String(current.getDate()).padStart(2, "0")}`;
  });
}
