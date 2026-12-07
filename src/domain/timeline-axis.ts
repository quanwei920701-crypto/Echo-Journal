import type { LocalDate, RangePreset } from "./models";

export const TIMELINE_POINT_SPACING_THRESHOLD_PX = 10;
export type TimelineDensity = "roomy" | "dense";
export type TimelineTickGranularity = "date" | "month" | "year-month";

export interface TimelineAxisTick {
  index: number;
  date: LocalDate;
  granularity: TimelineTickGranularity;
}

export function timelinePosition(index: number, pointCount: number): number {
  if (pointCount <= 1) return 50;
  return index / (pointCount - 1) * 100;
}

export function timelinePointSpacing(plotWidth: number, pointCount: number): number {
  if (pointCount <= 1) return Infinity;
  return Math.max(0, plotWidth) / (pointCount - 1);
}

export function timelineDensity(plotWidth: number, pointCount: number): TimelineDensity {
  return timelinePointSpacing(plotWidth, pointCount) >= TIMELINE_POINT_SPACING_THRESHOLD_PX ? "roomy" : "dense";
}

export function timelineTickIndices(pointCount: number, maximumTicks = 7): number[] {
  if (pointCount <= 0 || maximumTicks <= 0) return [];
  if (pointCount === 1 || maximumTicks === 1) return [0];
  const tickCount = Math.min(pointCount, maximumTicks);
  const ticks = new Set<number>();
  for (let index = 0; index < tickCount; index += 1) {
    ticks.add(Math.round(index * (pointCount - 1) / (tickCount - 1)));
  }
  return [...ticks].sort((a, b) => a - b);
}

export function timelineAxisTicks(
  dates: readonly LocalDate[],
  preset: RangePreset,
  maximumTicks = 7,
): TimelineAxisTick[] {
  if (dates.length === 0 || maximumTicks <= 0) return [];
  const crossesYear = dates[0]!.slice(0, 4) !== dates.at(-1)!.slice(0, 4);
  const useMonths = preset === "year" || (preset === "custom" && (crossesYear || dates.length >= 90));
  if (!useMonths) {
    return timelineTickIndices(dates.length, maximumTicks).map((index) => ({
      index,
      date: dates[index]!,
      granularity: "date",
    }));
  }

  const monthGroups: Array<{ first: number; last: number }> = [];
  dates.forEach((date, index) => {
    const monthKey = date.slice(0, 7);
    const current = monthGroups.at(-1);
    if (!current || dates[current.first]!.slice(0, 7) !== monthKey) monthGroups.push({ first: index, last: index });
    else current.last = index;
  });
  const groupIndices = timelineTickIndices(monthGroups.length, maximumTicks);
  return groupIndices.map((groupIndex) => {
    const group = monthGroups[groupIndex]!;
    const index = Math.round((group.first + group.last) / 2);
    return {
      index,
      date: dates[index]!,
      granularity: crossesYear ? "year-month" : "month",
    };
  });
}
