import { compareDates, dateInRange, datesBetween, isLocalDate, parseLocalDate, previousEqualRange, rangeDayCount } from "./date";
import { habitArchivedDate } from "./habits";
import { MOOD_IDS, type DateRange, type EchoJournalSettings, type HabitDefinition, type HabitReport, type HabitSummary, type HabitWeekdaySummary, type JournalEntry, type MoodId, type MoodPeriodStats, type MoodReport } from "./models";
import { sortedMoods } from "./moods";
import { joinLocalized, t } from "../i18n";

function percent(value: number, total: number): number {
  return total === 0 ? 0 : Math.round((value / total) * 1000) / 10;
}

function percentagePointDelta(current: number, previous: number): number {
  return Math.round((current - previous) * 10) / 10;
}

function isFormalJournal(entry: JournalEntry): boolean {
  return entry.frontmatter.entry_type === "journal";
}

function buildMoodPeriod(
  entries: JournalEntry[], range: DateRange, settings: Pick<EchoJournalSettings, "moodAppearance">,
): MoodPeriodStats {
  const formalByDate = new Map<string, JournalEntry[]>();
  for (const entry of entries) {
    if (!isFormalJournal(entry) || !dateInRange(entry.date, range)) continue;
    const group = formalByDate.get(entry.date) ?? [];
    group.push(entry);
    formalByDate.set(entry.date, group);
  }
  const journals: JournalEntry[] = [];
  for (const group of formalByDate.values()) {
    if (group.length === 1) journals.push(group[0]!);
  }
  const counts = new Map<MoodId, number>();
  for (const entry of journals) {
    const id = entry.frontmatter.mood_id;
    if (id && (MOOD_IDS as readonly string[]).includes(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const moodCount = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const distribution = sortedMoods(settings.moodAppearance).map((mood) => ({
    id: mood.id,
    label: mood.label,
    color: mood.color,
    count: counts.get(mood.id) ?? 0,
    percent: percent(counts.get(mood.id) ?? 0, moodCount),
  }));
  const naturalDays = rangeDayCount(range);
  const nonZeroMoodCount = distribution.filter((item) => item.count > 0).length;
  return {
    range,
    naturalDays,
    journalCount: journals.length,
    moodCount,
    coverageRate: percent(journals.length, naturalDays),
    completenessRate: journals.length ? percent(moodCount, journals.length) : null,
    nonZeroMoodCount,
    sparse: moodCount < 5 || nonZeroMoodCount < 3,
    distribution,
  };
}

function currentMoodSummary(current: MoodPeriodStats): string {
  if (!current.moodCount) return t("report.empty");
  const topCount = Math.max(...current.distribution.map((item) => item.count));
  const topLabels = joinLocalized(current.distribution.filter((item) => item.count === topCount).map((item) => item.label));
  const concentrationKey = current.nonZeroMoodCount === 1
    ? "report.currentConcentrationOne"
    : current.nonZeroMoodCount <= 2 ? "report.currentConcentrationFew" : "report.currentConcentrationMany";
  return `${t("report.currentSummary", {
    count: current.moodCount,
    categories: current.nonZeroMoodCount,
    topLabels,
    topPercent: percent(topCount, current.moodCount),
  })} ${t(concentrationKey, { labels: topLabels })}`;
}

export function buildMoodReport(
  entries: JournalEntry[], range: DateRange, settings: Pick<EchoJournalSettings, "moodAppearance">,
  options: { includeComparison?: boolean } = {},
): MoodReport {
  const current = buildMoodPeriod(entries, range, settings);
  const comparisonEnabled = options.includeComparison === true;
  const previousRange = comparisonEnabled ? previousEqualRange(range) : undefined;
  const previous = previousRange ? buildMoodPeriod(entries, previousRange, settings) : undefined;
  const comparison = previous ? current.distribution.map((mood, index) => {
    const before = previous.distribution[index]!;
    return {
      id: mood.id, label: mood.label, color: mood.color,
      currentCount: mood.count, currentPercent: mood.percent,
      previousCount: before.count, previousPercent: before.percent,
      deltaPp: percentagePointDelta(mood.percent, before.percent),
    };
  }) : [];
  const canCompare = previous !== undefined && current.moodCount >= 5 && previous.moodCount >= 5;
  const currentSummary = currentMoodSummary(current);
  let comparisonSummary: string | null = null;
  if (previous) {
    if (!canCompare) {
      comparisonSummary = t("report.comparisonInsufficient", { current: current.moodCount, previous: previous.moodCount });
    } else {
      const strongest = [...comparison].sort((left, right) => Math.abs(right.deltaPp) - Math.abs(left.deltaPp))[0]!;
      comparisonSummary = t("report.summaryCompare", {
        changeLabel: strongest.label,
        delta: strongest.deltaPp > 0 ? `+${strongest.deltaPp}` : strongest.deltaPp,
      });
    }
  }
  const text = comparisonSummary ? `${currentSummary} ${comparisonSummary}` : currentSummary;
  return {
    range,
    previousRange,
    journalCount: current.journalCount,
    moodCount: current.moodCount,
    slices: current.distribution.filter((slice) => slice.count > 0),
    current,
    previous,
    comparison,
    comparisonEnabled,
    canCompare,
    currentSummary,
    comparisonSummary,
    text,
  };
}

export function buildHabitSummary(entries: JournalEntry[], range: DateRange, habit: HabitDefinition): HabitSummary {
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  let historyEnd = range.end;
  if (habit.status === "archived") {
    const archivedDate = habitArchivedDate(habit);
    if (!archivedDate) throw new Error(t("habit.missingArchiveDate", { habit: habit.label }));
    historyEnd = compareDates(archivedDate, historyEnd) < 0 ? archivedDate : historyEnd;
  }
  if (!isLocalDate(habit.trackingOrigin) || compareDates(historyEnd, habit.trackingOrigin) < 0) {
    return { done: 0, notDone: 0, valid: 0, completionRate: null, days: [] };
  }
  const clipped = { start: compareDates(range.start, habit.trackingOrigin) < 0 ? habit.trackingOrigin : range.start, end: historyEnd };
  const days = datesBetween(clipped).map((date) => {
    const entry = byDate.get(date);
    const hasJournal = entry?.frontmatter.entry_type === "journal";
    if (entry?.frontmatter.habits_done?.includes(habit.habitId)) return { date, state: "done" as const, hasJournal };
    return { date, state: "not_done" as const, hasJournal };
  });
  const done = days.filter((day) => day.state === "done").length;
  const notDone = days.filter((day) => day.state === "not_done").length;
  const valid = done + notDone;
  return { done, notDone, valid, completionRate: valid ? percent(done, valid) : null, days };
}

function weekdayDistribution(summary: HabitSummary): HabitWeekdaySummary[] {
  return Array.from({ length: 7 }, (_, weekday) => {
    const days = summary.days.filter((day) => parseLocalDate(day.date).getDay() === weekday);
    const done = days.filter((day) => day.state === "done").length;
    return { weekday, done, valid: days.length, completionRate: days.length ? percent(done, days.length) : null };
  });
}

export function buildHabitReport(entries: JournalEntry[], range: DateRange, habit: HabitDefinition): HabitReport {
  const previousRange = previousEqualRange(range);
  const current = buildHabitSummary(entries, range, habit);
  const previous = buildHabitSummary(entries, previousRange, habit);
  const canCompare = current.valid >= 7 && previous.valid >= 7;
  const deltaPp = current.completionRate === null || previous.completionRate === null
    ? null : percentagePointDelta(current.completionRate, previous.completionRate);
  const weekdays = weekdayDistribution(current);
  const eligible = weekdays.filter((item) => item.valid >= 3 && item.completionRate !== null);
  const canDescribeWeekdays = eligible.length > 0;
  let text: string;
  if (!current.valid) text = t("habit.noHistory");
  else if (!canCompare) text = t("habit.comparisonInsufficient", { current: current.valid, previous: previous.valid });
  else text = t("habit.summaryCompare", { rate: current.completionRate ?? 0, previous: previous.completionRate ?? 0, delta: deltaPp !== null && deltaPp > 0 ? `+${deltaPp}` : deltaPp ?? 0 });
  if (canDescribeWeekdays) {
    const bestRate = Math.max(...eligible.map((item) => item.completionRate ?? 0));
    const weekdayLabels = t("calendar.weekdays").split(",");
    const best = eligible.filter((item) => item.completionRate === bestRate).map((item) => weekdayLabels[item.weekday] ?? String(item.weekday)).join(",");
    text += ` ${t("habit.weekdayObservation", { weekdays: best, rate: bestRate })}`;
  }
  return { range, previousRange, current, previous, deltaPp, canCompare, weekdays, canDescribeWeekdays, text };
}
