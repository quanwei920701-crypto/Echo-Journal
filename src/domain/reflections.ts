import { compareDates, dateInRange, datesBetween, isLocalDate, addDays } from "./date";
import { habitArchivedDate } from "./habits";
import type { HabitCheckState } from "./habit-records";
import {
  MOOD_IDS,
  type DateRange,
  type HabitDefinition,
  type JournalEntry,
  type LocalDate,
  type MoodAppearance,
  type MoodId,
  type MoodReport,
} from "./models";
import { displayMoodLabel, moodById } from "./moods";
import { plainJournalText } from "./text-similarity";
import type { AiChatMessages } from "./ai-providers";
import type { AiMemoryRecord } from "./ai-memory";
import { aiHabitReflectionPromptTemplate, aiMoodReflectionPromptTemplate } from "../i18n/ai-prompts";
import type { AppLocale } from "../i18n";

export type MoodTone = "positive" | "neutral" | "heavy";

export function moodTone(id: MoodId | undefined): MoodTone | null {
  if (!id) return null;
  if (id === "excited" || id === "happy") return "positive";
  if (id === "calm" || id === "bored") return "neutral";
  return "heavy";
}

export function isCalmOrPositiveMood(id: MoodId | undefined): boolean {
  return id === "excited" || id === "happy" || id === "calm";
}

export function isHeavyMood(id: MoodId | undefined): boolean {
  return id === "low" || id === "tense" || id === "irritated" || id === "angry";
}

export interface MoodTurningPoint {
  readonly fromDate: LocalDate;
  readonly toDate: LocalDate;
  readonly fromMood: MoodAppearance;
  readonly toMood: MoodAppearance;
  readonly excerpt: string;
}

export interface MoodHabitCorrelation {
  readonly habitId: string;
  readonly label: string;
  readonly keptDays: number;
  readonly missedDays: number;
  readonly keptCalmRate: number;
  readonly missedCalmRate: number;
  readonly deltaPp: number;
}

export interface MicroHabitDay {
  readonly date: LocalDate;
  readonly state: HabitCheckState;
  readonly hasJournal: boolean;
  readonly entry?: JournalEntry;
}

export interface MicroHabitInsight {
  readonly habit: HabitDefinition;
  readonly range: DateRange;
  readonly fullCount: number;
  readonly miniCount: number;
  readonly keptCount: number;
  readonly missedCount: number;
  readonly validDays: number;
  readonly completionRate: number | null;
  readonly currentStreak: number;
  readonly bestStreak: number;
  readonly missedYesterday: boolean;
  readonly todayState: HabitCheckState;
  readonly days: MicroHabitDay[];
}

export interface AiMoodReflectionKeyDate {
  readonly date: LocalDate;
  readonly label: string;
}

export interface AiMoodReflection {
  readonly overview: string;
  readonly uplifters: string[];
  readonly drainers: string[];
  readonly turningPoint: string;
  readonly gentleNote: string;
  readonly keyDates: AiMoodReflectionKeyDate[];
}

export interface AiHabitReflection {
  readonly rhythmSummary: string;
  readonly frictionPatterns: string[];
  readonly tweakSuggestions: string[];
  readonly encouragement: string;
}

export interface CachedAiReflection<T> {
  readonly cacheKey: string;
  readonly updatedAt: number;
  readonly data: T;
}

export interface MoodReflectionMarkdownLabels {
  readonly title: string;
  readonly periodLabel: string;
  readonly overviewHeading: string;
  readonly upliftersHeading: string;
  readonly drainersHeading: string;
  readonly turningPointHeading: string;
  readonly keyDatesHeading: string;
  readonly gentleNoteHeading: string;
  readonly generatedAtLabel: string;
}

function uniqueFormalJournalsInRange(entries: readonly JournalEntry[], range: DateRange): JournalEntry[] {
  const grouped = new Map<LocalDate, JournalEntry[]>();
  for (const entry of entries) {
    if (entry.frontmatter.entry_type !== "journal" || !dateInRange(entry.date, range)) continue;
    const list = grouped.get(entry.date) ?? [];
    list.push(entry);
    grouped.set(entry.date, list);
  }
  const unique: JournalEntry[] = [];
  for (const list of grouped.values()) {
    if (list.length === 1) unique.push(list[0]!);
  }
  return unique.sort((a, b) => a.date.localeCompare(b.date));
}

function dayGap(earlier: LocalDate, later: LocalDate): number {
  const [y1 = 0, m1 = 1, d1 = 1] = earlier.split("-").map(Number);
  const [y2 = 0, m2 = 1, d2 = 1] = later.split("-").map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86_400_000);
}

function snippet(body: string, maxChars: number): string {
  const clean = plainJournalText(body);
  if (!clean) return "";
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars).trimEnd()}...`;
}

export function buildMoodTurningPoints(
  entries: readonly JournalEntry[],
  range: DateRange,
  moods: MoodAppearance[],
  maxResults = 3,
): MoodTurningPoint[] {
  const ordered = uniqueFormalJournalsInRange(entries, range).filter(
    (entry) => entry.frontmatter.mood_id && (MOOD_IDS as readonly string[]).includes(entry.frontmatter.mood_id),
  );
  const points: MoodTurningPoint[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1]!;
    const curr = ordered[i]!;
    if (dayGap(prev.date, curr.date) > 4) continue;
    const prevId = prev.frontmatter.mood_id;
    const currId = curr.frontmatter.mood_id;
    if (!isHeavyMood(prevId) || !isCalmOrPositiveMood(currId)) continue;
    const fromMood = moodById(moods, prevId);
    const toMood = moodById(moods, currId);
    if (!fromMood || !toMood) continue;
    points.push({
      fromDate: prev.date,
      toDate: curr.date,
      fromMood,
      toMood,
      excerpt: snippet(curr.body, 72),
    });
  }
  return points.reverse().slice(0, maxResults);
}

export function buildMoodHabitCorrelations(
  entries: readonly JournalEntry[],
  range: DateRange,
  habits: readonly HabitDefinition[],
  maxResults = 2,
): MoodHabitCorrelation[] {
  const journals = uniqueFormalJournalsInRange(entries, range).filter(
    (entry) => entry.frontmatter.mood_id && (MOOD_IDS as readonly string[]).includes(entry.frontmatter.mood_id),
  );
  const results: MoodHabitCorrelation[] = [];
  for (const habit of habits) {
    if (habit.status !== "active" || !isLocalDate(habit.trackingOrigin)) continue;
    let keptDays = 0;
    let keptCalm = 0;
    let missedDays = 0;
    let missedCalm = 0;
    for (const entry of journals) {
      if (compareDates(entry.date, habit.trackingOrigin) < 0) continue;
      const done = entry.frontmatter.habits_done?.includes(habit.habitId) === true;
      const calmOrPos = isCalmOrPositiveMood(entry.frontmatter.mood_id);
      if (done) {
        keptDays += 1;
        if (calmOrPos) keptCalm += 1;
      } else {
        missedDays += 1;
        if (calmOrPos) missedCalm += 1;
      }
    }
    if (keptDays < 3 || missedDays < 2) continue;
    const keptCalmRate = Math.round((keptCalm / keptDays) * 100);
    const missedCalmRate = Math.round((missedCalm / missedDays) * 100);
    const deltaPp = keptCalmRate - missedCalmRate;
    if (deltaPp >= 10) {
      results.push({
        habitId: habit.habitId,
        label: habit.label,
        keptDays,
        missedDays,
        keptCalmRate,
        missedCalmRate,
        deltaPp,
      });
    }
  }
  return results
    .sort((a, b) => b.deltaPp - a.deltaPp || b.keptDays - a.keptDays)
    .slice(0, maxResults);
}

export function habitDayState(entry: JournalEntry | undefined, habitId: string): HabitCheckState {
  if (!entry?.frontmatter.habits_done?.includes(habitId)) return "not_done";
  if (entry.frontmatter.habits_mini?.includes(habitId)) return "mini";
  return "done";
}

function computeCurrentStreak(
  byDate: ReadonlyMap<LocalDate, JournalEntry>,
  habit: HabitDefinition,
  today: LocalDate,
): number {
  if (!isLocalDate(habit.trackingOrigin) || compareDates(today, habit.trackingOrigin) < 0) return 0;
  let end = today;
  if (habit.status === "archived") {
    const archived = habitArchivedDate(habit);
    if (!archived) return 0;
    if (compareDates(archived, end) < 0) end = archived;
  }
  let cursor = end;
  if (habitDayState(byDate.get(cursor), habit.habitId) === "not_done") {
    cursor = addDays(cursor, -1);
  }
  let streak = 0;
  while (compareDates(cursor, habit.trackingOrigin) >= 0) {
    const state = habitDayState(byDate.get(cursor), habit.habitId);
    if (state === "not_done") break;
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export function buildMicroHabitInsights(
  entries: readonly JournalEntry[],
  range: DateRange,
  habit: HabitDefinition,
  today: LocalDate,
): MicroHabitInsight {
  const byDate = new Map<LocalDate, JournalEntry>();
  for (const entry of entries) {
    if (!byDate.has(entry.date) || entry.frontmatter.entry_type === "journal") {
      byDate.set(entry.date, entry);
    }
  }

  let historyEnd = range.end;
  if (habit.status === "archived") {
    const archivedDate = habitArchivedDate(habit);
    if (archivedDate && compareDates(archivedDate, historyEnd) < 0) {
      historyEnd = archivedDate;
    }
  }

  const todayState = habitDayState(byDate.get(today), habit.habitId);
  const yesterday = addDays(today, -1);
  const missedYesterday = habit.status === "active"
    && isLocalDate(habit.trackingOrigin)
    && compareDates(habit.trackingOrigin, yesterday) <= 0
    && habitDayState(byDate.get(yesterday), habit.habitId) === "not_done"
    && todayState === "not_done";

  if (!isLocalDate(habit.trackingOrigin) || compareDates(historyEnd, habit.trackingOrigin) < 0) {
    return {
      habit,
      range,
      fullCount: 0,
      miniCount: 0,
      keptCount: 0,
      missedCount: 0,
      validDays: 0,
      completionRate: null,
      currentStreak: computeCurrentStreak(byDate, habit, today),
      bestStreak: 0,
      missedYesterday,
      todayState,
      days: [],
    };
  }

  const clipped: DateRange = {
    start: compareDates(range.start, habit.trackingOrigin) < 0 ? habit.trackingOrigin : range.start,
    end: historyEnd,
  };

  let fullCount = 0;
  let miniCount = 0;
  let missedCount = 0;
  let bestStreak = 0;
  let runningStreak = 0;

  const days: MicroHabitDay[] = datesBetween(clipped).map((date) => {
    const entry = byDate.get(date);
    const hasJournal = entry?.frontmatter.entry_type === "journal";
    const state = habitDayState(entry, habit.habitId);
    if (state === "done") {
      fullCount += 1;
      runningStreak += 1;
    } else if (state === "mini") {
      miniCount += 1;
      runningStreak += 1;
    } else {
      missedCount += 1;
      runningStreak = 0;
    }
    if (runningStreak > bestStreak) bestStreak = runningStreak;
    return { date, state, hasJournal, entry };
  });

  const keptCount = fullCount + miniCount;
  const validDays = days.length;
  const completionRate = validDays ? Math.round((keptCount / validDays) * 1000) / 10 : null;

  return {
    habit,
    range: clipped,
    fullCount,
    miniCount,
    keptCount,
    missedCount,
    validDays,
    completionRate,
    currentStreak: computeCurrentStreak(byDate, habit, today),
    bestStreak,
    missedYesterday,
    todayState,
    days,
  };
}

function extractJsonObject(rawText: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const body = (fenced?.[1] ?? rawText).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start >= 0 && end > start) return body.slice(start, end + 1);
  return body;
}

function cleanStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, maxLen))
    .slice(0, maxItems);
}

export function buildAiMoodReflectionMessages(
  range: DateRange,
  report: MoodReport,
  entries: readonly JournalEntry[],
  memories: Readonly<Record<string, AiMemoryRecord>>,
  locale: AppLocale,
): AiChatMessages {
  const template = aiMoodReflectionPromptTemplate(locale);
  const ordered = uniqueFormalJournalsInRange(entries, range);
  const sampled = ordered.length <= 36 ? ordered : ordered.slice(ordered.length - 36);
  const distLine = report.slices.map((s) => `${s.label}:${s.count}(${s.percent}%)`).join(", ");

  const entryLines = sampled.map((entry) => {
    const mood = displayMoodLabel([], entry.frontmatter.mood_id, entry.frontmatter.mood_label, locale) || "-";
    const mem = memories[entry.path];
    if (mem && !mem.skipped && (mem.gist || mem.themes.length > 0)) {
      const themes = mem.themes.length > 0 ? `[${mem.themes.join("/")}] ` : "";
      const quote = mem.bestQuote ? ` | "${mem.bestQuote.slice(0, 80)}"` : "";
      return `- ${entry.date} (${mood}): ${themes}${mem.gist}${quote}`;
    }
    const text = snippet(entry.body, 160);
    return `- ${entry.date} (${mood}): ${text || "(no text)"}`;
  });

  const user = [
    template.userIntro,
    `Period: ${range.start} .. ${range.end}`,
    `Journals: ${report.journalCount}, Mood records: ${report.moodCount}`,
    `Distribution: ${distLine || "-"}`,
    "",
    ...entryLines,
    "",
    template.instructions,
  ].join("\n");

  return { system: template.system, user };
}

export function parseAiMoodReflectionResponse(
  rawText: string,
  allowedDates: ReadonlySet<LocalDate>,
): AiMoodReflection | null {
  const jsonText = extractJsonObject(rawText);
  if (!jsonText) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const overview = typeof obj.overview === "string" ? obj.overview.trim().slice(0, 320) : "";
  const uplifters = cleanStringList(obj.uplifters, 4, 140);
  const drainers = cleanStringList(obj.drainers, 4, 140);
  const turningPoint = typeof obj.turningPoint === "string" ? obj.turningPoint.trim().slice(0, 260) : "";
  const gentleNote = typeof obj.gentleNote === "string" ? obj.gentleNote.trim().slice(0, 200) : "";

  const seenDates = new Set<LocalDate>();
  const keyDates: AiMoodReflectionKeyDate[] = [];
  if (Array.isArray(obj.keyDates)) {
    for (const item of obj.keyDates) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const date = typeof rec.date === "string" ? rec.date.trim() : "";
      if (!isLocalDate(date) || !allowedDates.has(date) || seenDates.has(date)) continue;
      const label = typeof rec.label === "string" ? rec.label.trim().slice(0, 60) : "";
      seenDates.add(date);
      keyDates.push({ date, label: label || date });
      if (keyDates.length >= 4) break;
    }
  }

  if (!overview && uplifters.length === 0 && drainers.length === 0) return null;
  return { overview, uplifters, drainers, turningPoint, gentleNote, keyDates };
}

export function buildAiHabitReflectionMessages(
  range: DateRange,
  insights: readonly MicroHabitInsight[],
  memories: Readonly<Record<string, AiMemoryRecord>>,
  locale: AppLocale,
): AiChatMessages {
  const template = aiHabitReflectionPromptTemplate(locale);
  const habitLines = insights.map((item) => {
    const parts = [
      `- ${item.habit.label}: kept ${item.keptCount}/${item.validDays} (full ${item.fullCount}, mini ${item.miniCount}, missed ${item.missedCount}, current streak ${item.currentStreak}, best ${item.bestStreak})`,
    ];
    if (item.habit.miniGoal) parts.push(`mini-step="${item.habit.miniGoal}"`);
    if (item.habit.anchor) parts.push(`anchor="${item.habit.anchor}"`);
    return parts.join(" | ");
  });

  const contextLines: string[] = [];
  const seenDates = new Set<LocalDate>();
  for (const item of insights) {
    const notable = item.days
      .filter((day) => day.entry && (day.state === "not_done" || day.state === "mini"))
      .slice(-6);
    for (const day of notable) {
      if (!day.entry || seenDates.has(day.date)) continue;
      seenDates.add(day.date);
      const mem = memories[day.entry.path];
      const summary = mem && !mem.skipped && mem.gist
        ? mem.gist
        : snippet(day.entry.body, 110);
      if (!summary) continue;
      const mood = displayMoodLabel([], day.entry.frontmatter.mood_id, day.entry.frontmatter.mood_label, locale) || "-";
      contextLines.push(`- ${day.date} (${mood}, ${item.habit.label}: ${day.state}): ${summary}`);
      if (contextLines.length >= 16) break;
    }
    if (contextLines.length >= 16) break;
  }

  const user = [
    template.userIntro,
    `Period: ${range.start} .. ${range.end}`,
    "",
    ...habitLines,
    ...(contextLines.length > 0 ? ["", "Journal context:", ...contextLines] : []),
    "",
    template.instructions,
  ].join("\n");

  return { system: template.system, user };
}

export function parseAiHabitReflectionResponse(rawText: string): AiHabitReflection | null {
  const jsonText = extractJsonObject(rawText);
  if (!jsonText) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const rhythmSummary = typeof obj.rhythmSummary === "string" ? obj.rhythmSummary.trim().slice(0, 320) : "";
  const frictionPatterns = cleanStringList(obj.frictionPatterns, 4, 150);
  const tweakSuggestions = cleanStringList(obj.tweakSuggestions, 4, 160);
  const encouragement = typeof obj.encouragement === "string" ? obj.encouragement.trim().slice(0, 200) : "";

  if (!rhythmSummary && tweakSuggestions.length === 0 && frictionPatterns.length === 0) return null;
  return { rhythmSummary, frictionPatterns, tweakSuggestions, encouragement };
}

export function renderMoodReflectionMarkdown(
  reflection: AiMoodReflection,
  range: DateRange,
  labels: MoodReflectionMarkdownLabels,
  generatedAtIso = new Date().toISOString().slice(0, 10),
): string {
  const lines: string[] = [
    "---",
    "echo_review: mood",
    `period_start: ${range.start}`,
    `period_end: ${range.end}`,
    `created_at: ${generatedAtIso}`,
    "---",
    "",
    `# ${labels.title}`,
    "",
    `> ${labels.periodLabel}: ${range.start} - ${range.end} | ${labels.generatedAtLabel}: ${generatedAtIso}`,
    "",
  ];

  if (reflection.overview) {
    lines.push(`## ${labels.overviewHeading}`, "", reflection.overview, "");
  }
  if (reflection.uplifters.length > 0) {
    lines.push(`## ${labels.upliftersHeading}`, "", ...reflection.uplifters.map((item) => `- ${item}`), "");
  }
  if (reflection.drainers.length > 0) {
    lines.push(`## ${labels.drainersHeading}`, "", ...reflection.drainers.map((item) => `- ${item}`), "");
  }
  if (reflection.turningPoint) {
    lines.push(`## ${labels.turningPointHeading}`, "", reflection.turningPoint, "");
  }
  if (reflection.keyDates.length > 0) {
    lines.push(
      `## ${labels.keyDatesHeading}`,
      "",
      ...reflection.keyDates.map((item) => `- [[${item.date}]] - ${item.label}`),
      "",
    );
  }
  if (reflection.gentleNote) {
    lines.push(`## ${labels.gentleNoteHeading}`, "", `> ${reflection.gentleNote}`, "");
  }
  return lines.join("\n");
}
