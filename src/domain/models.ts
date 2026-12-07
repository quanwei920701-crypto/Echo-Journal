export const MOOD_IDS = [
  "excited", "happy", "calm", "bored", "low", "tense", "irritated", "angry",
] as const;

export type MoodId = (typeof MOOD_IDS)[number];
export type LocalDate = string;
export type CalendarMoodDisplay = "none" | "color" | "icon";
export type HabitStatus = "active" | "archived";
export type RangePreset = "last30" | "last7" | "month" | "year" | "custom";
export type LanguagePreference = "system" | "en" | "zh-CN";
export type ReportMoodPalette = "default" | "mood";
export type AiProviderId =
  | "moonshot"
  | "deepseek"
  | "openai"
  | "qwen"
  | "zhipu"
  | "claude"
  | "gemini"
  | "ollama"
  | "custom";

export interface AiEchoSettings {
  enabled: boolean;
  provider: AiProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
  autoBackgroundDrip?: boolean;
  indexPromptDismissed?: boolean;
  echoEnabled?: boolean;
  moodReflectionEnabled?: boolean;
  habitReflectionEnabled?: boolean;
}

export interface MoodAppearance {
  id: MoodId;
  label: string;
  icon: string;
  color: string;
  order: number;
}

export interface HabitDefinition {
  habitId: string;
  label: string;
  miniGoal?: string;
  anchor?: string;
  createdAt: string;
  trackingOrigin: LocalDate;
  status: HabitStatus;
  archivedAt: string | null;
  order: number;
}

export interface EchoJournalSettings {
  settingsSchemaVersion: 3;
  language: LanguagePreference;
  onboardingComplete: boolean;
  journalFolder: string;
  externalDailyNotesFolder?: string;
  reviewSaveFolder?: string;
  useYearFolders: boolean;
  calendarMoodDisplay: CalendarMoodDisplay;
  allowSaveWithoutMood?: boolean;
  dailyPromptEnabled?: boolean;
  anniversaryEchoEnabled: boolean;
  superEchoEnabled: boolean;
  aiEcho?: AiEchoSettings;
  moodAppearance: MoodAppearance[];
  reportMoodPalette: ReportMoodPalette;
  habitReportColors: Record<string, string>;
  summaryLength: number;
  habits: HabitDefinition[];
  [key: string]: unknown;
}

export interface JournalFrontmatter {
  echo_schema_version: 1;
  journal: "echo-journal";
  journal_date: LocalDate;
  entry_type: "journal" | "record-only";
  mood_id?: MoodId;
  mood_label?: string;
  mood_recorded_at?: string;
  habits_done?: string[];
  habits_mini?: string[];
  habits_not_done?: string[];
  habit_labels?: string[];
  habits_recorded_at?: string;
  created_at: string;
  updated_at: string;
  backfilled: boolean;
  backfilled_at?: string;
  tags?: string[];
}

export interface JournalEntry {
  path: string;
  basename: string;
  date: LocalDate;
  body: string;
  frontmatter: JournalFrontmatter;
  tags: string[];
  links: string[];
  mtime: number;
  source?: "managed" | "external";
}

export interface JournalDraft {
  path: string;
  basename: string;
  date: LocalDate;
  mtime: number;
}

export interface DateRange {
  start: LocalDate;
  end: LocalDate;
}

export interface MoodSlice {
  id: MoodId;
  label: string;
  color: string;
  count: number;
  percent: number;
}

export interface MoodTimelinePoint {
  date: LocalDate;
  moodId: MoodId | null;
  displayValue: number;
  recorded: boolean;
  label: string | null;
  color: string | null;
}

export interface MoodTimeline {
  range: DateRange;
  points: MoodTimelinePoint[];
}

export interface MoodReport {
  range: DateRange;
  previousRange?: DateRange;
  journalCount: number;
  moodCount: number;
  slices: MoodSlice[];
  current: MoodPeriodStats;
  previous?: MoodPeriodStats;
  comparison: MoodComparison[];
  comparisonEnabled: boolean;
  canCompare: boolean;
  currentSummary: string;
  comparisonSummary: string | null;
  text: string;
}

export interface MoodPeriodStats {
  range: DateRange;
  naturalDays: number;
  journalCount: number;
  moodCount: number;
  coverageRate: number;
  completenessRate: number | null;
  nonZeroMoodCount: number;
  sparse: boolean;
  distribution: MoodSlice[];
}

export interface MoodComparison {
  id: MoodId;
  label: string;
  color: string;
  currentCount: number;
  currentPercent: number;
  previousCount: number;
  previousPercent: number;
  deltaPp: number;
}

export type HabitDayState = "done" | "not_done";

export interface HabitSummary {
  done: number;
  notDone: number;
  valid: number;
  completionRate: number | null;
  days: Array<{ date: LocalDate; state: HabitDayState; hasJournal: boolean }>;
}

export interface HabitWeekdaySummary {
  weekday: number;
  done: number;
  valid: number;
  completionRate: number | null;
}

export interface HabitReport {
  range: DateRange;
  previousRange: DateRange;
  current: HabitSummary;
  previous: HabitSummary;
  deltaPp: number | null;
  canCompare: boolean;
  weekdays: HabitWeekdaySummary[];
  canDescribeWeekdays: boolean;
  text: string;
}

export interface SourceRoute {
  type: "echo-journal-home" | "echo-journal-echo" | "echo-journal-report" | "echo-journal-habits";
  state: Record<string, unknown>;
  scrollTop: number;
}
