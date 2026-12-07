import { compareDates, todayLocal } from "./date";
import { relativePathInFolder, validateExternalDailyNotesFolder } from "./external-daily-notes";
import {
  extractHistoricalDate,
  selectHistoricalDateWinners,
  type DateSourceRank,
  type HistoricalDateDuplicate,
} from "./historical-date";
import { bodyFromContent } from "./journal-index";
import { MOOD_IDS, type LocalDate, type MoodId } from "./models";

export interface HistoricalImportSourceFile {
  readonly path: string;
  readonly basename: string;
  readonly size: number;
  readonly ctime: number;
  readonly mtime: number;
  readonly frontmatter?: Record<string, unknown>;
}

export interface HistoricalImportItem {
  readonly sourcePath: string;
  readonly basename: string;
  readonly date: LocalDate;
  readonly targetPath: string;
  readonly sourceRank: DateSourceRank;
  readonly size: number;
  readonly ctime: number;
  readonly mtime: number;
}

export interface HistoricalImportPlan {
  readonly sourceFolder: string;
  readonly totalScanned: number;
  readonly importable: HistoricalImportItem[];
  readonly existingSkipped: Array<{ readonly sourcePath: string; readonly date: LocalDate }>;
  readonly duplicateSkipped: HistoricalDateDuplicate[];
  readonly unrecognized: Array<{ readonly sourcePath: string; readonly reason: "no_date" | "future_date" }>;
}

export interface HistoricalImportResult {
  readonly imported: number;
  readonly skipped: number;
  readonly failed: Array<{ readonly path: string; readonly error: string }>;
}

function cleanFolderPath(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/$/, "");
}

function isMoodId(value: unknown): value is MoodId {
  return typeof value === "string" && (MOOD_IDS as readonly string[]).includes(value);
}

function isValidIsoDatetime(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !Number.isNaN(new Date(value).getTime());
}

function isoTime(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function sanitizeTags(rawTags: unknown): string[] | undefined {
  let items: string[] = [];
  if (typeof rawTags === "string") {
    items = rawTags.split(/[\s,]+/);
  } else if (Array.isArray(rawTags)) {
    items = rawTags
      .filter((item): item is string | number => typeof item === "string" || typeof item === "number")
      .map((item) => String(item));
  } else {
    return undefined;
  }
  const cleaned = [...new Set(items.map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean))];
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildHistoricalImportPlan(options: {
  sourceFolder: string;
  journalFolder: string;
  useYearFolders: boolean;
  today: LocalDate;
  files: readonly HistoricalImportSourceFile[];
  existingDates: ReadonlySet<LocalDate>;
  existingPaths: ReadonlySet<string>;
}): HistoricalImportPlan {
  const check = validateExternalDailyNotesFolder(options.sourceFolder, options.journalFolder);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const cleanSource = check.normalized;
  const cleanJournal = cleanFolderPath(options.journalFolder);
  if (!cleanSource) {
    return {
      sourceFolder: "",
      totalScanned: 0,
      importable: [],
      existingSkipped: [],
      duplicateSkipped: [],
      unrecognized: [],
    };
  }

  const recognized: Array<HistoricalImportSourceFile & { date: LocalDate; sourceRank: DateSourceRank }> = [];
  const unrecognized: Array<{ sourcePath: string; reason: "no_date" | "future_date" }> = [];

  for (const file of options.files) {
    const relativePath = relativePathInFolder(file.path, cleanSource);
    const extracted = extractHistoricalDate(relativePath, file.basename, file.frontmatter);
    if (!extracted) {
      unrecognized.push({ sourcePath: file.path, reason: "no_date" });
      continue;
    }
    if (compareDates(extracted.date, options.today) > 0) {
      unrecognized.push({ sourcePath: file.path, reason: "future_date" });
      continue;
    }
    recognized.push({
      ...file,
      date: extracted.date,
      sourceRank: extracted.sourceRank,
    });
  }

  const { winners, duplicates } = selectHistoricalDateWinners(recognized);
  const importable: HistoricalImportItem[] = [];
  const existingSkipped: Array<{ sourcePath: string; date: LocalDate }> = [];

  for (const winner of winners) {
    const tail = options.useYearFolders
      ? `${winner.date.slice(0, 4)}/${winner.date}.md`
      : `${winner.date}.md`;
    const targetPath = cleanJournal ? `${cleanJournal}/${tail}` : tail;
    if (options.existingDates.has(winner.date) || options.existingPaths.has(targetPath)) {
      existingSkipped.push({ sourcePath: winner.path, date: winner.date });
      continue;
    }
    importable.push({
      sourcePath: winner.path,
      basename: winner.basename,
      date: winner.date,
      targetPath,
      sourceRank: winner.sourceRank,
      size: winner.size,
      ctime: winner.ctime,
      mtime: winner.mtime,
    });
  }

  importable.sort((left, right) => left.date.localeCompare(right.date));
  existingSkipped.sort((left, right) => right.date.localeCompare(left.date));

  return {
    sourceFolder: cleanSource,
    totalScanned: options.files.length,
    importable,
    existingSkipped,
    duplicateSkipped: duplicates,
    unrecognized,
  };
}

export function buildImportedMarkdownContent(options: {
  rawContent: string;
  date: LocalDate;
  ctime: number;
  mtime: number;
  now: Date;
  parsedFrontmatter: Record<string, unknown>;
  serializeYaml: (data: Record<string, unknown>) => string;
}): string {
  const body = bodyFromContent(options.rawContent).replace(/^\r?\n+/, "");
  const frontmatter: Record<string, unknown> = { ...options.parsedFrontmatter };

  delete frontmatter.journal_draft;
  delete frontmatter.position;

  if (Object.prototype.hasOwnProperty.call(frontmatter, "tags")) {
    const sanitizedTags = sanitizeTags(frontmatter.tags);
    if (sanitizedTags) frontmatter.tags = sanitizedTags;
    else delete frontmatter.tags;
  }

  if (!isMoodId(frontmatter.mood_id)) {
    delete frontmatter.mood_id;
    delete frontmatter.mood_label;
    delete frontmatter.mood_recorded_at;
  } else {
    if (typeof frontmatter.mood_label !== "string") delete frontmatter.mood_label;
    if (!isValidIsoDatetime(frontmatter.mood_recorded_at)) delete frontmatter.mood_recorded_at;
  }

  if (options.parsedFrontmatter.journal !== "echo-journal") {
    delete frontmatter.habits_done;
    delete frontmatter.habits_not_done;
    delete frontmatter.habits_mini;
    delete frontmatter.habit_labels;
    delete frontmatter.habits_recorded_at;
  }

  const fallbackCreated = isoTime(options.ctime || options.mtime || options.now.getTime());
  const fallbackUpdated = isoTime(options.mtime || options.now.getTime());
  frontmatter.echo_schema_version = 1;
  frontmatter.journal = "echo-journal";
  frontmatter.journal_date = options.date;
  frontmatter.entry_type = "journal";
  frontmatter.created_at = isValidIsoDatetime(frontmatter.created_at) ? frontmatter.created_at : fallbackCreated;
  frontmatter.updated_at = isValidIsoDatetime(frontmatter.updated_at) ? frontmatter.updated_at : fallbackUpdated;

  const backfilled = options.date < todayLocal(options.now);
  frontmatter.backfilled = backfilled;
  if (backfilled) {
    if (!isValidIsoDatetime(frontmatter.backfilled_at)) {
      frontmatter.backfilled_at = options.now.toISOString();
    }
  } else {
    delete frontmatter.backfilled_at;
  }

  const yamlText = options.serializeYaml(frontmatter);
  const yamlBlock = yamlText.endsWith("\n") ? yamlText : `${yamlText}\n`;
  return body ? `---\n${yamlBlock}---\n\n${body}` : `---\n${yamlBlock}---\n\n`;
}
