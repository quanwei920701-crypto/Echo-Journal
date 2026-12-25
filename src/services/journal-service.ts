import {
  App, type CachedMetadata, type EventRef, getAllTags, normalizePath, parseYaml, stringifyYaml, TFile, TFolder,
} from "obsidian";
import { type EchoJournalSettings, type HabitDefinition, type JournalDraft, type JournalEntry, type JournalFrontmatter, type LocalDate, type MoodId } from "../domain/models";
import { checkableHabitsOn, habitArchivedDate, habitIsTrackableOn } from "../domain/habits";
import { mergeHabitRecord, mergeHabitRecordFields, removeHabitFromRecordFields, type HabitCheckValue, type HabitRecordFields } from "../domain/habit-records";
import { compareDates, fullDate, isLocalDate, todayLocal } from "../domain/date";
import { extractHistoricalDate } from "../domain/historical-date";
import {
  buildHistoricalImportPlan,
  buildImportedMarkdownContent,
  type HistoricalImportPlan,
  type HistoricalImportResult,
  type HistoricalImportSourceFile,
} from "../domain/journal-import";
import { journalDateFromContent } from "../domain/journal-integrity";
import {
  bodyFromContent,
  journalFrontmatter,
  JournalIndex,
  type CachedFileMetadata,
  type ListRecordsOptions,
} from "../domain/journal-index";
import {
  ExternalDailyNotesIndex,
  mergeEchoPool,
  relativePathInFolder,
  validateExternalDailyNotesFolder,
  type ExternalDailyNotesStats,
} from "../domain/external-daily-notes";
import { moodById } from "../domain/moods";
import { t } from "../i18n";

export class DuplicateJournalDateError extends Error {
  constructor(public readonly date: LocalDate, public readonly files: TFile[]) {
    super(t("error.duplicateDate", { count: files.length }));
  }
}

export class JournalConflictError extends Error {}

export type ChangeEntryDateInspection =
  | {
    readonly ok: true;
    readonly fromDate: LocalDate;
    readonly targetDate: LocalDate;
    readonly oldPath: string;
    readonly targetPath: string;
    readonly mergesRecordOnly: boolean;
    readonly targetRecordOnlyDoneCount: number;
  }
  | {
    readonly ok: false;
    readonly reason:
      | "invalid_date"
      | "future_date"
      | "same_date"
      | "outside_journal"
      | "source_conflict"
      | "duplicate_target"
      | "target_has_entry"
      | "target_has_draft"
      | "target_path_occupied";
    readonly message: string;
    readonly duplicateFiles?: TFile[];
  };

export interface ChangeEntryDateResult {
  readonly file: TFile;
  readonly oldPath: string;
  readonly newPath: string;
  readonly fromDate: LocalDate;
  readonly targetDate: LocalDate;
  readonly isDraft: boolean;
  readonly mergedRecordOnly: boolean;
  readonly mergedHabitsDone: string[];
  readonly mergedHabitsMini: string[];
}

interface DraftResult {
  file: TFile;
  created: boolean;
}

export interface HabitHistoryTransaction {
  rollback(): Promise<void>;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function yamlFromContent(content: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match?.[1]) return {};
  const parsed: unknown = parseYaml(match[1]);
  return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
}

function cacheToMetadata(cache: CachedMetadata | null | undefined): CachedFileMetadata {
  if (!cache) return { cached: false };
  const frontmatter = cache.frontmatter && typeof cache.frontmatter === "object"
    ? cache.frontmatter as Record<string, unknown>
    : undefined;
  return {
    cached: true,
    frontmatter,
    tags: getAllTags(cache) ?? [],
  };
}

export class JournalService {
  private readonly index: JournalIndex<TFile>;
  private readonly externalIndex: ExternalDailyNotesIndex<TFile>;

  constructor(private readonly app: App, private readonly getSettings: () => EchoJournalSettings) {
    this.index = new JournalIndex<TFile>({
      getFolder: () => this.folder(),
      isJournalPath: (path) => this.isJournalPath(path),
      getMarkdownFiles: () => this.app.vault.getMarkdownFiles(),
      getFileByPath: (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file : null;
      },
      getCachedMetadata: (file) => cacheToMetadata(this.app.metadataCache.getFileCache(file)),
      getResolvedLinks: (path) => Object.keys(this.app.metadataCache.resolvedLinks[path] ?? {}),
      readContent: (file) => this.app.vault.cachedRead(file),
      parseFrontmatter: (content) => yamlFromContent(content),
    });
    this.externalIndex = new ExternalDailyNotesIndex<TFile>({
      getExternalFolder: () => this.externalFolder(),
      getJournalFolder: () => this.folder(),
      isExternalPath: (path) => this.isExternalDailyNotePath(path),
      isEchoPoolPath: (path) => this.isEchoPoolPath(path),
      getMarkdownFiles: () => this.app.vault.getMarkdownFiles(),
      getFileByPath: (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file : null;
      },
      getCachedMetadata: (file) => cacheToMetadata(this.app.metadataCache.getFileCache(file)),
      getResolvedLinks: (path) => Object.keys(this.app.metadataCache.resolvedLinks[path] ?? {}),
      readContent: (file) => this.app.vault.cachedRead(file),
    });
  }

  start(registerEvent: (ref: EventRef) => void): void {
    this.index.markEventDriven();
    this.externalIndex.markEventDriven();
    registerEvent(this.app.metadataCache.on("changed", (file, _data, cache) => {
      const metadata = cacheToMetadata(cache);
      if (metadata.cached) {
        this.index.onMetadataChanged(file, metadata.frontmatter, metadata.tags);
        this.externalIndex.onMetadataChanged(file, metadata.tags, metadata.frontmatter);
      }
    }));
    registerEvent(this.app.vault.on("create", (file) => {
      if (file instanceof TFile) {
        this.index.onFileCreated(file);
        this.externalIndex.onFileCreated(file);
      }
    }));
    registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const target = file instanceof TFile ? file : null;
      this.index.onFileRenamed(target, oldPath);
      this.externalIndex.onFileRenamed(target, oldPath);
    }));
    registerEvent(this.app.vault.on("delete", (file) => {
      this.index.onFileDeleted(file.path);
      this.externalIndex.onFileDeleted(file.path);
    }));
  }

  private folder(): string {
    return normalizePath(this.getSettings().journalFolder).replace(/\/$/, "");
  }

  externalFolder(): string {
    const raw = this.getSettings().externalDailyNotesFolder ?? "";
    const check = validateExternalDailyNotesFolder(raw, this.folder());
    return check.ok && check.normalized ? normalizePath(check.normalized).replace(/\/$/, "") : "";
  }

  isJournalPath(path: string): boolean {
    const folder = this.folder();
    const normalized = normalizePath(path);
    return normalized === folder || normalized.startsWith(`${folder}/`);
  }

  isExternalDailyNotePath(path: string): boolean {
    const folder = this.externalFolder();
    if (!folder) return false;
    const normalized = normalizePath(path);
    if (this.isJournalPath(normalized)) return false;
    return normalized === folder || normalized.startsWith(`${folder}/`);
  }

  isEchoPoolPath(path: string): boolean {
    return this.isJournalPath(path) || this.isExternalDailyNotePath(path);
  }

  entryPath(date: LocalDate): string {
    const settings = this.getSettings();
    const tail = settings.useYearFolders ? `${date.slice(0, 4)}/${date}.md` : `${date}.md`;
    return normalizePath(`${this.folder()}/${tail}`);
  }

  async ensureFolder(path: string): Promise<void> {
    this.validateFolderTarget(path);
    const normalized = normalizePath(path);
    const segments = normalized.split("/").filter(Boolean);
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing && !(existing instanceof TFolder)) throw new Error(t("error.folderOccupied", { path: current }));
      if (!existing) await this.app.vault.createFolder(current);
    }
  }

  validateFolderTarget(path: string): void {
    const normalized = normalizePath(path).replace(/\/$/, "");
    const segments = normalized.split("/").filter(Boolean);
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing && !(existing instanceof TFolder)) {
        throw new JournalConflictError(t("error.folderUnavailable", { path: current }));
      }
    }
  }

  async candidatesByDate(date: LocalDate): Promise<TFile[]> {
    return this.index.candidatesByDate(date);
  }

  async assertJournalDate(file: TFile, expectedDate: LocalDate): Promise<void> {
    const content = await this.app.vault.read(file);
    const actualDate = journalDateFromContent(content);
    if (actualDate !== expectedDate) {
      throw new JournalConflictError(
        t("error.externalDate", { expected: expectedDate, actual: actualDate ?? t("error.missingOrInvalid") }),
      );
    }
  }

  async createOrOpenDraft(date: LocalDate, now = new Date()): Promise<DraftResult> {
    if (date > todayLocal(now)) throw new Error(t("error.futureEntry"));
    const candidates = await this.candidatesByDate(date);
    if (candidates.length > 1) throw new DuplicateJournalDateError(date, candidates);
    if (candidates[0]) return { file: candidates[0], created: false };

    const path = this.entryPath(date);
    const occupied = this.app.vault.getAbstractFileByPath(path);
    if (occupied) {
      if (occupied instanceof TFile) throw new JournalConflictError(t("error.targetFile", { path }));
      throw new JournalConflictError(t("error.targetFolder", { path }));
    }
    await this.ensureFolder(path.split("/").slice(0, -1).join("/"));
    const timestamp = now.toISOString();
    const draft = {
      echo_schema_version: 1,
      journal_draft: true,
      journal_date: date,
      created_at: timestamp,
      updated_at: timestamp,
      backfilled: date < todayLocal(now),
      ...(date < todayLocal(now) ? { backfilled_at: timestamp } : {}),
    };
    const file = await this.app.vault.create(path, `---\n${stringifyYaml(draft)}---\n\n`);
    this.index.upsertDraft(file, date);
    return { file, created: true };
  }

  async openInNativeEditor(date: LocalDate): Promise<TFile> {
    const { file } = await this.createOrOpenDraft(date);
    const existing = this.app.workspace.getLeavesOfType("markdown").find(
      (leaf) => (leaf.view as { file?: TFile | null }).file?.path === file.path,
    );
    if (existing) {
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      await this.app.workspace.revealLeaf(existing);
      return file;
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    await this.app.workspace.revealLeaf(leaf);
    return file;
  }

  async finalize(
    file: TFile, date: LocalDate, moodId: MoodId | undefined,
    checkedHabitIds: Set<string>, now = new Date(), miniHabitIds?: ReadonlySet<string>,
  ): Promise<void> {
    if (!this.isJournalPath(file.path)) throw new JournalConflictError(t("error.outsideJournal"));
    const candidates = (await this.candidatesByDate(date)).filter((candidate) => candidate.path !== file.path);
    if (candidates.length > 0) throw new DuplicateJournalDateError(date, [file, ...candidates]);
    const content = await this.app.vault.read(file);
    const raw = yamlFromContent(content);
    if (raw.journal_date !== date) throw new JournalConflictError(t("error.dateChanged"));
    const settings = this.getSettings();
    const mood = moodId ? moodById(settings.moodAppearance, moodId) : undefined;
    if (moodId && !mood) throw new Error(t("error.unknownMood"));
    if (!mood && !settings.allowSaveWithoutMood) throw new Error(t("editor.chooseMoodError"));
    const existingHabitIds = new Set<string>([
      ...(isStringArray(raw.habits_done) ? raw.habits_done : []),
      ...(isStringArray(raw.habits_not_done) ? raw.habits_not_done : []),
      ...checkedHabitIds,
    ]);
    const activeHabits = checkableHabitsOn(settings.habits, date, existingHabitIds);
    const done = activeHabits.filter((habit) => checkedHabitIds.has(habit.habitId));
    const notDone = activeHabits.filter((habit) => !checkedHabitIds.has(habit.habitId));
    const miniIds = done
      .filter((habit) => miniHabitIds?.has(habit.habitId))
      .map((habit) => habit.habitId);
    const timestamp = now.toISOString();
    let updatedFrontmatter: Record<string, unknown> | null = null;
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      if (frontmatter.journal_date !== date) throw new JournalConflictError(t("error.dateConflictBeforeSave"));
      delete frontmatter.journal_draft;
      frontmatter.echo_schema_version = 1;
      frontmatter.journal = "echo-journal";
      frontmatter.journal_date = date;
      frontmatter.entry_type = "journal";
      if (mood && moodId) {
        frontmatter.mood_id = moodId;
        frontmatter.mood_label = mood.label;
        frontmatter.mood_recorded_at = timestamp;
      } else {
        delete frontmatter.mood_id;
        delete frontmatter.mood_label;
        delete frontmatter.mood_recorded_at;
      }
      frontmatter.habits_done = done.map((habit) => habit.habitId);
      frontmatter.habits_not_done = notDone.map((habit) => habit.habitId);
      if (miniIds.length > 0) frontmatter.habits_mini = miniIds;
      else delete frontmatter.habits_mini;
      frontmatter.habit_labels = activeHabits.map((habit) => `${habit.habitId}:${habit.label}`);
      if (activeHabits.length > 0) frontmatter.habits_recorded_at = timestamp;
      else delete frontmatter.habits_recorded_at;
      frontmatter.created_at = typeof frontmatter.created_at === "string" ? frontmatter.created_at : timestamp;
      frontmatter.updated_at = timestamp;
      const backfilled = date < todayLocal(now);
      frontmatter.backfilled = backfilled;
      if (backfilled && !frontmatter.backfilled_at) frontmatter.backfilled_at = timestamp;
      updatedFrontmatter = { ...frontmatter };
    });
    if (updatedFrontmatter) this.index.upsertFromFrontmatter(file, updatedFrontmatter);
  }

  async finalizeDraftByDate(
    date: LocalDate,
    moodId: MoodId | undefined,
    now = new Date(),
  ): Promise<void> {
    const candidates = await this.candidatesByDate(date);
    if (candidates.length > 1) throw new DuplicateJournalDateError(date, candidates);
    const file = candidates[0];
    if (!file) throw new Error(t("entry.missing"));
    const cached = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const raw = cached ?? yamlFromContent(await this.app.vault.cachedRead(file));
    const checked = new Set<string>(isStringArray(raw.habits_done) ? raw.habits_done : []);
    const mini = new Set<string>(isStringArray(raw.habits_mini) ? raw.habits_mini : []);
    await this.finalize(file, date, moodId, checked, now, mini);
  }

  async readEntry(file: TFile): Promise<JournalEntry | null> {
    const content = await this.app.vault.cachedRead(file);
    const raw = yamlFromContent(content);
    const frontmatter = journalFrontmatter(raw);
    if (!frontmatter) return null;
    const body = bodyFromContent(content);
    this.index.cacheBody(file, body);
    const cache = this.app.metadataCache.getFileCache(file);
    const tags = (cache ? getAllTags(cache) ?? [] : []).map((tag) => tag.replace(/^#/, ""));
    const links = Object.keys(this.app.metadataCache.resolvedLinks[file.path] ?? {})
      .filter((path) => this.isJournalPath(path));
    return {
      path: file.path,
      basename: file.basename,
      date: frontmatter.journal_date,
      body,
      frontmatter,
      tags: [...new Set(tags)],
      links,
      mtime: file.stat.mtime,
    };
  }

  async readBody(path: string): Promise<string> {
    if (this.isExternalDailyNotePath(path)) return this.externalIndex.readBody(path);
    return this.index.readBody(path);
  }

  async hydrateBodies(entries: JournalEntry[]): Promise<JournalEntry[]> {
    return Promise.all(entries.map(async (entry) => {
      if (entry.body) return entry;
      try {
        const body = await this.readBody(entry.path);
        return { ...entry, body };
      } catch (error) {
        console.warn(`[Echo-Journal] Skipped unreadable journal body: ${entry.path}`, error);
        return entry;
      }
    }));
  }

  async listRecords(options: ListRecordsOptions = {}): Promise<JournalEntry[]> {
    return this.index.listRecords(options);
  }

  async listDrafts(): Promise<JournalDraft[]> {
    return this.index.listDrafts();
  }

  async listEntries(options: ListRecordsOptions = {}): Promise<JournalEntry[]> {
    const records = await this.listRecords({ isLinkTarget: options.isLinkTarget });
    const entries = records.filter((entry) => entry.frontmatter.entry_type === "journal");
    if (options.includeBody) return this.hydrateBodies(entries);
    return entries;
  }

  countExternalDailyNotes(): number {
    return this.externalIndex.countEligible();
  }

  externalDailyNotesStats(): ExternalDailyNotesStats {
    return this.externalIndex.stats();
  }

  async listEchoEntries(options: ListRecordsOptions = {}): Promise<JournalEntry[]> {
    const managed = await this.listEntries({ isLinkTarget: (path) => this.isEchoPoolPath(path) });
    const external = this.externalIndex.listEntries();
    const pool = mergeEchoPool(managed, external);
    if (options.includeBody) return this.hydrateBodies(pool);
    return pool;
  }

  async entryByDate(date: LocalDate): Promise<JournalEntry | null> {
    const candidates = await this.candidatesByDate(date);
    if (candidates.length > 1) throw new DuplicateJournalDateError(date, candidates);
    return candidates[0] ? this.readEntry(candidates[0]) : null;
  }

  async managedMarkdownSummary(options: { exhaustive?: boolean } = {}): Promise<{
    count: number;
    inFolderCount: number;
    habitIds: string[];
    inFolderHabitIds: string[];
  }> {
    const habitIds = new Set<string>();
    const inFolderHabitIds = new Set<string>();
    let count = 0;
    let inFolderCount = 0;
    const files = this.app.vault.getMarkdownFiles().filter((file) => {
      if (this.isExternalDailyNotePath(file.path)) return false;
      if (options.exhaustive || this.isJournalPath(file.path)) return true;
      return this.app.metadataCache.getFileCache(file)?.frontmatter?.journal === "echo-journal";
    });
    for (const [index, file] of files.entries()) {
      let raw: Record<string, unknown> | null = null;
      try {
        const cached = this.app.metadataCache.getFileCache(file)?.frontmatter;
        raw = cached && typeof cached === "object"
          ? cached
          : yamlFromContent(await this.app.vault.cachedRead(file));
      } catch (error) {
        console.warn(`[Echo-Journal] Skipped unreadable Markdown during startup scan: ${file.path}`, error);
      }
      if ((index + 1) % 40 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      if (!raw) continue;
      if (raw.journal !== "echo-journal" || !isLocalDate(raw.journal_date)) continue;
      const inFolder = this.isJournalPath(file.path);
      count += 1;
      if (inFolder) inFolderCount += 1;
      for (const id of isStringArray(raw.habits_done) ? raw.habits_done : []) {
        habitIds.add(id);
        if (inFolder) inFolderHabitIds.add(id);
      }
      for (const id of isStringArray(raw.habits_not_done) ? raw.habits_not_done : []) {
        habitIds.add(id);
        if (inFolder) inFolderHabitIds.add(id);
      }
    }
    return {
      count,
      inFolderCount,
      habitIds: [...habitIds].sort(),
      inFolderHabitIds: [...inFolderHabitIds].sort(),
    };
  }

  async applyHabitHistory(
    habit: HabitDefinition,
    changes: ReadonlyMap<LocalDate, HabitCheckValue>,
    now = new Date(),
  ): Promise<HabitHistoryTransaction> {
    const today = todayLocal(now);
    const archiveDate = habitArchivedDate(habit);
    const originals = new Map<string, string>();
    const created = new Set<string>();
    try {
      for (const [date, state] of [...changes.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        if (!isLocalDate(date) || compareDates(date, today) > 0) throw new Error(t("error.futureHabitCheckIn"));
        if (archiveDate && compareDates(date, archiveDate) > 0) throw new Error(t("error.afterHabitArchive"));
        const candidates = await this.candidatesByDate(date);
        if (candidates.length > 1) throw new DuplicateJournalDateError(date, candidates);
        let file = candidates[0];
        if (!file) {
          const path = this.entryPath(date);
          const occupied = this.app.vault.getAbstractFileByPath(path);
          if (occupied) throw new JournalConflictError(t("error.targetFile", { path }));
          await this.ensureFolder(path.split("/").slice(0, -1).join("/"));
          const timestamp = now.toISOString();
          const frontmatter: JournalFrontmatter = {
            echo_schema_version: 1,
            journal: "echo-journal",
            journal_date: date,
            entry_type: "record-only",
            habits_done: [],
            habits_not_done: [],
            habit_labels: [],
            habits_recorded_at: timestamp,
            created_at: timestamp,
            updated_at: timestamp,
            backfilled: date < today,
            ...(date < today ? { backfilled_at: timestamp } : {}),
          };
          file = await this.app.vault.create(path, `---\n${stringifyYaml(frontmatter)}---\n\n`);
          created.add(file.path);
          this.index.upsertFromFrontmatter(file, frontmatter as unknown as Record<string, unknown>);
        } else {
          originals.set(file.path, await this.app.vault.read(file));
        }
        const timestamp = now.toISOString();
        let updatedFrontmatter: Record<string, unknown> | null = null;
        await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
          const merged = mergeHabitRecord({
            habitsDone: isStringArray(frontmatter.habits_done) ? frontmatter.habits_done : [],
            habitsNotDone: isStringArray(frontmatter.habits_not_done) ? frontmatter.habits_not_done : [],
            habitsMini: isStringArray(frontmatter.habits_mini) ? frontmatter.habits_mini : [],
            habitLabels: isStringArray(frontmatter.habit_labels) ? frontmatter.habit_labels : [],
          }, habit.habitId, habit.label, state);
          frontmatter.echo_schema_version = 1;
          frontmatter.journal = "echo-journal";
          frontmatter.journal_date = date;
          if (frontmatter.entry_type !== "journal") frontmatter.entry_type = "record-only";
          delete frontmatter.journal_draft;
          frontmatter.habits_done = merged.habitsDone;
          frontmatter.habits_not_done = merged.habitsNotDone;
          if (merged.habitsMini && merged.habitsMini.length > 0) frontmatter.habits_mini = merged.habitsMini;
          else delete frontmatter.habits_mini;
          frontmatter.habit_labels = merged.habitLabels;
          frontmatter.habits_recorded_at = timestamp;
          frontmatter.created_at = typeof frontmatter.created_at === "string" ? frontmatter.created_at : timestamp;
          frontmatter.updated_at = timestamp;
          const backfilled = date < today;
          frontmatter.backfilled = backfilled;
          if (backfilled && !frontmatter.backfilled_at) frontmatter.backfilled_at = timestamp;
          updatedFrontmatter = { ...frontmatter };
        });
        if (updatedFrontmatter) this.index.upsertFromFrontmatter(file, updatedFrontmatter);
      }
    } catch (error) {
      await this.rollbackHabitHistory(originals, created);
      throw error;
    }
    return { rollback: () => this.rollbackHabitHistory(originals, created) };
  }

  async saveReviewNote(folder: string, fileName: string, content: string): Promise<TFile> {
    const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, "");
    if (cleanFolder) await this.ensureFolder(cleanFolder);
    const stripped = fileName
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\.md$/i, "")
      .trim() || "mood-review";
    const prefix = cleanFolder ? `${normalizePath(cleanFolder)}/` : "";
    let candidate = normalizePath(`${prefix}${stripped}.md`);
    let index = 2;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(`${prefix}${stripped} (${index}).md`);
      index += 1;
    }
    return this.app.vault.create(candidate, content);
  }

  async countHabitCheckIns(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const records = await this.listRecords();
    for (const record of records) {
      for (const id of record.frontmatter.habits_done ?? []) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }

  async purgeHabitRecords(habitId: string): Promise<{ updatedFiles: number; trashedFiles: number }> {
    const records = await this.listRecords();
    let updatedFiles = 0;
    let trashedFiles = 0;

    for (const record of records) {
      const fm = record.frontmatter;
      const inDone = fm.habits_done?.includes(habitId) ?? false;
      const inMini = fm.habits_mini?.includes(habitId) ?? false;
      const inNotDone = fm.habits_not_done?.includes(habitId) ?? false;
      const inLabels = fm.habit_labels?.some((snapshot) => snapshot.startsWith(`${habitId}:`)) ?? false;
      if (!inDone && !inMini && !inNotDone && !inLabels) continue;

      const file = this.app.vault.getAbstractFileByPath(record.path);
      if (!(file instanceof TFile)) continue;

      if (fm.entry_type === "record-only") {
        const check = removeHabitFromRecordFields({
          habitsDone: fm.habits_done ?? [],
          habitsNotDone: fm.habits_not_done ?? [],
          habitsMini: fm.habits_mini ?? [],
          habitLabels: fm.habit_labels ?? [],
        }, habitId);
        if (check.isEmpty) {
          await this.app.fileManager.trashFile(file);
          this.index.onFileDeleted(file.path);
          trashedFiles += 1;
          continue;
        }
      }

      let updatedFrontmatter: Record<string, unknown> | null = null;
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        const { next, changed } = removeHabitFromRecordFields({
          habitsDone: isStringArray(frontmatter.habits_done) ? frontmatter.habits_done : [],
          habitsNotDone: isStringArray(frontmatter.habits_not_done) ? frontmatter.habits_not_done : [],
          habitsMini: isStringArray(frontmatter.habits_mini) ? frontmatter.habits_mini : [],
          habitLabels: isStringArray(frontmatter.habit_labels) ? frontmatter.habit_labels : [],
        }, habitId);
        if (!changed) return;
        frontmatter.habits_done = next.habitsDone;
        frontmatter.habits_not_done = next.habitsNotDone;
        if (next.habitsMini && next.habitsMini.length > 0) frontmatter.habits_mini = next.habitsMini;
        else delete frontmatter.habits_mini;
        frontmatter.habit_labels = next.habitLabels;
        if (next.habitsDone.length === 0 && next.habitsNotDone.length === 0) {
          delete frontmatter.habits_recorded_at;
        }
        updatedFrontmatter = { ...frontmatter };
      });
      if (updatedFrontmatter) {
        this.index.upsertFromFrontmatter(file, updatedFrontmatter);
        updatedFiles += 1;
      }
    }

    return { updatedFiles, trashedFiles };
  }

  async planHistoricalImport(
    sourceFolder: string,
    now = new Date(),
    overrides?: { journalFolder?: string; useYearFolders?: boolean },
  ): Promise<HistoricalImportPlan> {
    const targetJournalFolder = overrides?.journalFolder
      ? normalizePath(overrides.journalFolder).replace(/\/$/, "")
      : this.folder();
    const useYearFolders = overrides?.useYearFolders ?? this.getSettings().useYearFolders;
    const check = validateExternalDailyNotesFolder(sourceFolder, targetJournalFolder);
    if (!check.ok) {
      throw new JournalConflictError(check.reason === "overlap" ? t("settings.externalDailyNotesOverlap") : t("settings.safeFolder"));
    }
    if (!check.normalized) {
      return buildHistoricalImportPlan({
        sourceFolder: "",
        journalFolder: targetJournalFolder,
        useYearFolders,
        today: todayLocal(now),
        files: [],
        existingDates: new Set(),
        existingPaths: new Set(),
      });
    }
    const cleanSource = normalizePath(check.normalized).replace(/\/$/, "");
    const existingTarget = this.app.vault.getAbstractFileByPath(cleanSource);
    if (existingTarget && !(existingTarget instanceof TFolder)) {
      throw new JournalConflictError(t("error.folderUnavailable", { path: cleanSource }));
    }

    const prefix = `${cleanSource}/`;
    const candidates = this.app.vault.getMarkdownFiles().filter((file) => normalizePath(file.path).startsWith(prefix));
    const collected: HistoricalImportSourceFile[] = [];
    let readCount = 0;

    for (const file of candidates) {
      const relative = relativePathInFolder(file.path, cleanSource);
      const cachedFm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      let frontmatter: Record<string, unknown> | undefined = cachedFm && typeof cachedFm === "object"
        ? cachedFm
        : undefined;
      if (!frontmatter && !extractHistoricalDate(relative, file.basename)) {
        try {
          const content = await this.app.vault.cachedRead(file);
          frontmatter = yamlFromContent(content);
          readCount += 1;
          if (readCount % 40 === 0) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          }
        } catch {
          frontmatter = undefined;
        }
      }
      collected.push({
        path: file.path,
        basename: file.basename,
        size: file.stat.size ?? 0,
        ctime: file.stat.ctime ?? file.stat.mtime,
        mtime: file.stat.mtime,
        frontmatter,
      });
    }

    const existingRecords = await this.listRecords();
    const existingDrafts = await this.listDrafts();
    const existingDates = new Set<LocalDate>([
      ...existingRecords.map((record) => record.date),
      ...existingDrafts.map((draft) => draft.date),
    ]);
    const existingPaths = new Set(this.app.vault.getFiles().map((file) => normalizePath(file.path)));

    return buildHistoricalImportPlan({
      sourceFolder: cleanSource,
      journalFolder: targetJournalFolder,
      useYearFolders,
      today: todayLocal(now),
      files: collected,
      existingDates,
      existingPaths,
    });
  }

  async executeHistoricalImport(
    plan: HistoricalImportPlan,
    onProgress?: (done: number, total: number) => void,
    now = new Date(),
  ): Promise<HistoricalImportResult> {
    let imported = 0;
    let skipped = 0;
    const failed: Array<{ path: string; error: string }> = [];

    for (let index = 0; index < plan.importable.length; index += 1) {
      const item = plan.importable[index]!;
      try {
        const sourceFile = this.app.vault.getAbstractFileByPath(item.sourcePath);
        if (!(sourceFile instanceof TFile)) {
          skipped += 1;
        } else if ((await this.candidatesByDate(item.date)).length > 0 || this.app.vault.getAbstractFileByPath(item.targetPath)) {
          skipped += 1;
        } else {
          await this.ensureFolder(item.targetPath.split("/").slice(0, -1).join("/"));
          const rawContent = await this.app.vault.cachedRead(sourceFile);
          const parsedFrontmatter = yamlFromContent(rawContent);
          const content = buildImportedMarkdownContent({
            rawContent,
            date: item.date,
            ctime: sourceFile.stat.ctime ?? sourceFile.stat.mtime,
            mtime: sourceFile.stat.mtime,
            now,
            parsedFrontmatter,
            serializeYaml: (data) => stringifyYaml(data),
          });
          const created = await this.app.vault.create(item.targetPath, content);
          this.index.upsertFromContent(created, content);
          imported += 1;
        }
      } catch (error) {
        failed.push({ path: item.sourcePath, error: error instanceof Error ? error.message : String(error) });
      }
      onProgress?.(index + 1, plan.importable.length);
      if ((index + 1) % 10 === 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }

    return { imported, skipped, failed };
  }

  private extractHabitRecordFields(raw: Record<string, unknown>): HabitRecordFields {
    return {
      habitsDone: isStringArray(raw.habits_done) ? raw.habits_done : [],
      habitsMini: isStringArray(raw.habits_mini) ? raw.habits_mini : [],
      habitsNotDone: isStringArray(raw.habits_not_done) ? raw.habits_not_done : [],
      habitLabels: isStringArray(raw.habit_labels) ? raw.habit_labels : [],
    };
  }

  private hasHabitFields(raw: Record<string, unknown>): boolean {
    return raw.habits_done !== undefined
      || raw.habits_not_done !== undefined
      || raw.habits_mini !== undefined
      || raw.habit_labels !== undefined;
  }

  private async evaluateDateChange(
    file: TFile,
    fromDate: LocalDate,
    targetDate: LocalDate,
    now: Date,
  ): Promise<
    | {
      ok: true;
      fromDate: LocalDate;
      targetDate: LocalDate;
      oldPath: string;
      targetPath: string;
      sourceContent: string;
      sourceRaw: Record<string, unknown>;
      targetRecordOnlyFile?: TFile;
      targetRecordOnlyPath?: string;
      targetRecordOnlyContent?: string;
      targetRecordOnlyRaw?: Record<string, unknown>;
      targetRecordOnlyDoneCount: number;
    }
    | Extract<ChangeEntryDateInspection, { ok: false }>
  > {
    if (!isLocalDate(targetDate)) {
      return { ok: false, reason: "invalid_date", message: t("error.invalidLocalDate") };
    }
    if (targetDate > todayLocal(now)) {
      return { ok: false, reason: "future_date", message: t("changeDate.futureError") };
    }
    if (targetDate === fromDate) {
      return { ok: false, reason: "same_date", message: t("changeDate.sameDateError") };
    }
    if (!this.isJournalPath(file.path)) {
      return { ok: false, reason: "outside_journal", message: t("error.outsideJournal") };
    }
    const sourceContent = await this.app.vault.read(file);
    const actualDate = journalDateFromContent(sourceContent);
    if (actualDate !== fromDate) {
      return {
        ok: false,
        reason: "source_conflict",
        message: t("error.externalDate", { expected: fromDate, actual: actualDate ?? t("error.missingOrInvalid") }),
      };
    }
    const sourceRaw = yamlFromContent(sourceContent);

    const targetCandidates = (await this.candidatesByDate(targetDate)).filter((candidate) => candidate.path !== file.path);
    if (targetCandidates.length > 1) {
      return {
        ok: false,
        reason: "duplicate_target",
        message: t("error.duplicateDate", { count: targetCandidates.length }),
        duplicateFiles: targetCandidates,
      };
    }

    let targetRecordOnlyFile: TFile | undefined;
    let targetRecordOnlyPath: string | undefined;
    let targetRecordOnlyContent: string | undefined;
    let targetRecordOnlyRaw: Record<string, unknown> | undefined;
    let targetRecordOnlyDoneCount = 0;

    if (targetCandidates.length === 1) {
      const targetFile = targetCandidates[0]!;
      const targetContent = await this.app.vault.read(targetFile);
      const targetRaw = yamlFromContent(targetContent);
      const targetBody = bodyFromContent(targetContent).trim();
      const isRecordOnly = targetRaw.journal === "echo-journal"
        && targetRaw.echo_schema_version === 1
        && targetRaw.entry_type === "record-only";
      if (isRecordOnly) {
        if (targetBody !== "") {
          return {
            ok: false,
            reason: "target_has_entry",
            message: t("changeDate.targetRecordHasBody", { date: fullDate(targetDate) }),
          };
        }
        targetRecordOnlyFile = targetFile;
        targetRecordOnlyPath = targetFile.path;
        targetRecordOnlyContent = targetContent;
        targetRecordOnlyRaw = targetRaw;
        targetRecordOnlyDoneCount = isStringArray(targetRaw.habits_done) ? targetRaw.habits_done.length : 0;
      } else if (targetRaw.journal_draft === true && targetRaw.journal === undefined && targetRaw.entry_type === undefined) {
        return {
          ok: false,
          reason: "target_has_draft",
          message: t("changeDate.targetHasDraft", { date: fullDate(targetDate) }),
        };
      } else {
        return {
          ok: false,
          reason: "target_has_entry",
          message: t("changeDate.targetHasEntry", { date: fullDate(targetDate) }),
        };
      }
    }

    const targetPath = this.entryPath(targetDate);
    const occupied = this.app.vault.getAbstractFileByPath(targetPath);
    if (occupied && occupied !== file && occupied !== targetRecordOnlyFile) {
      return {
        ok: false,
        reason: "target_path_occupied",
        message: occupied instanceof TFile
          ? t("error.targetFile", { path: targetPath })
          : t("error.targetFolder", { path: targetPath }),
      };
    }

    const parentFolder = targetPath.split("/").slice(0, -1).join("/");
    if (parentFolder) {
      try {
        this.validateFolderTarget(parentFolder);
      } catch (error) {
        return {
          ok: false,
          reason: "target_path_occupied",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return {
      ok: true,
      fromDate,
      targetDate,
      oldPath: file.path,
      targetPath,
      sourceContent,
      sourceRaw,
      targetRecordOnlyFile,
      targetRecordOnlyPath,
      targetRecordOnlyContent,
      targetRecordOnlyRaw,
      targetRecordOnlyDoneCount,
    };
  }

  async inspectDateChange(
    file: TFile,
    fromDate: LocalDate,
    targetDate: LocalDate,
    now = new Date(),
  ): Promise<ChangeEntryDateInspection> {
    const plan = await this.evaluateDateChange(file, fromDate, targetDate, now);
    if (!plan.ok) return plan;
    return {
      ok: true,
      fromDate: plan.fromDate,
      targetDate: plan.targetDate,
      oldPath: plan.oldPath,
      targetPath: plan.targetPath,
      mergesRecordOnly: Boolean(plan.targetRecordOnlyFile),
      targetRecordOnlyDoneCount: plan.targetRecordOnlyDoneCount,
    };
  }

  async changeEntryDate(
    file: TFile,
    fromDate: LocalDate,
    targetDate: LocalDate,
    now = new Date(),
  ): Promise<ChangeEntryDateResult> {
    const plan = await this.evaluateDateChange(file, fromDate, targetDate, now);
    if (!plan.ok) {
      if (plan.reason === "duplicate_target" && plan.duplicateFiles) {
        throw new DuplicateJournalDateError(targetDate, plan.duplicateFiles);
      }
      if (plan.reason === "invalid_date" || plan.reason === "future_date" || plan.reason === "same_date") {
        throw new Error(plan.message);
      }
      throw new JournalConflictError(plan.message);
    }

    const isDraft = plan.sourceRaw.journal_draft === true
      && plan.sourceRaw.journal === undefined
      && plan.sourceRaw.entry_type === undefined;
    const sourceHabits = this.extractHabitRecordFields(plan.sourceRaw);
    const targetHabits = plan.targetRecordOnlyRaw
      ? this.extractHabitRecordFields(plan.targetRecordOnlyRaw)
      : { habitsDone: [], habitsMini: [], habitsNotDone: [], habitLabels: [] };
    const habitById = new Map(this.getSettings().habits.map((habit) => [habit.habitId, habit]));
    const merged = mergeHabitRecordFields(sourceHabits, targetHabits, {
      keepNotDone: (habitId) => {
        const habit = habitById.get(habitId);
        return !habit || habitIsTrackableOn(habit, targetDate);
      },
    });
    const shouldWriteHabits = Boolean(plan.targetRecordOnlyFile) || this.hasHabitFields(plan.sourceRaw);

    const parentFolder = plan.targetPath.split("/").slice(0, -1).join("/");
    if (parentFolder) await this.ensureFolder(parentFolder);

    const oldPath = plan.oldPath;
    const timestamp = now.toISOString();
    let trashedRecordOnly = false;
    let renamed = false;
    let updatedFrontmatter: Record<string, unknown> | null = null;

    try {
      if (plan.targetRecordOnlyFile && plan.targetRecordOnlyPath) {
        await this.app.fileManager.trashFile(plan.targetRecordOnlyFile);
        this.index.onFileDeleted(plan.targetRecordOnlyPath);
        trashedRecordOnly = true;
      }
      if (oldPath !== plan.targetPath) {
        await this.app.fileManager.renameFile(file, plan.targetPath);
        renamed = true;
      }
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        if (frontmatter.journal_date !== fromDate) {
          throw new JournalConflictError(t("error.dateConflictBeforeSave"));
        }
        frontmatter.journal_date = targetDate;
        frontmatter.updated_at = timestamp;
        const backfilled = targetDate < todayLocal(now);
        frontmatter.backfilled = backfilled;
        if (backfilled && !frontmatter.backfilled_at) {
          frontmatter.backfilled_at = timestamp;
        } else if (!backfilled) {
          delete frontmatter.backfilled_at;
        }

        if (shouldWriteHabits) {
          if (isDraft && merged.habitsDone.length === 0 && merged.habitsNotDone.length === 0) {
            delete frontmatter.habits_done;
            delete frontmatter.habits_not_done;
            delete frontmatter.habits_mini;
            delete frontmatter.habit_labels;
            delete frontmatter.habits_recorded_at;
          } else {
            frontmatter.habits_done = merged.habitsDone;
            frontmatter.habits_not_done = merged.habitsNotDone;
            frontmatter.habit_labels = merged.habitLabels;
            if (merged.habitsMini && merged.habitsMini.length > 0) {
              frontmatter.habits_mini = merged.habitsMini;
            } else {
              delete frontmatter.habits_mini;
            }
            if (merged.habitsDone.length > 0 || merged.habitsNotDone.length > 0) {
              const targetRecordedAt = typeof plan.targetRecordOnlyRaw?.habits_recorded_at === "string"
                ? plan.targetRecordOnlyRaw.habits_recorded_at
                : undefined;
              frontmatter.habits_recorded_at = typeof frontmatter.habits_recorded_at === "string"
                ? frontmatter.habits_recorded_at
                : (targetRecordedAt ?? timestamp);
            } else {
              delete frontmatter.habits_recorded_at;
            }
          }
        }
        updatedFrontmatter = { ...frontmatter };
      });
    } catch (error) {
      if (renamed && file.path !== oldPath) {
        await this.app.fileManager.renameFile(file, oldPath).catch(() => undefined);
      }
      if (trashedRecordOnly && plan.targetRecordOnlyPath && plan.targetRecordOnlyContent !== undefined) {
        const restored = await this.app.vault.create(plan.targetRecordOnlyPath, plan.targetRecordOnlyContent).catch(() => undefined);
        if (restored) {
          this.index.onFileCreated(restored);
        }
      }
      throw error;
    }

    if (oldPath !== file.path) {
      this.index.onFileDeleted(oldPath);
    }
    if (updatedFrontmatter) {
      this.index.upsertFromFrontmatter(file, updatedFrontmatter);
    }

    return {
      file,
      oldPath,
      newPath: file.path,
      fromDate,
      targetDate,
      isDraft,
      mergedRecordOnly: Boolean(plan.targetRecordOnlyFile),
      mergedHabitsDone: merged.habitsDone,
      mergedHabitsMini: merged.habitsMini ?? [],
    };
  }

  private async rollbackHabitHistory(originals: Map<string, string>, created: Set<string>): Promise<void> {
    for (const path of created) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) await this.app.fileManager.trashFile(file);
      this.index.onFileDeleted(path);
    }
    for (const [path, content] of originals) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) {
        await this.app.vault.modify(file, content);
        this.index.upsertFromContent(file, content);
      }
    }
  }
}
