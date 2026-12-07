import { isLocalDate } from "./date";
import { journalDateFromContent } from "./journal-integrity";
import { MOOD_IDS, type JournalDraft, type JournalEntry, type JournalFrontmatter, type LocalDate, type MoodId } from "./models";
import { collectSettled } from "./settled";

export interface JournalFileLike {
  readonly path: string;
  readonly basename: string;
  readonly stat: { readonly mtime: number };
}

export type CachedFileMetadata =
  | { readonly cached: true; readonly frontmatter?: Record<string, unknown>; readonly tags: string[] }
  | { readonly cached: false };

export interface JournalIndexAdapter<F extends JournalFileLike> {
  getFolder(): string;
  isJournalPath(path: string): boolean;
  getMarkdownFiles(): F[];
  getFileByPath(path: string): F | null;
  getCachedMetadata(file: F): CachedFileMetadata;
  getResolvedLinks(path: string): string[];
  readContent(file: F): Promise<string>;
  parseFrontmatter(content: string): Record<string, unknown>;
}

export interface ListRecordsOptions {
  includeBody?: boolean;
  isLinkTarget?: (path: string) => boolean;
}

interface IndexedJournalRecord {
  path: string;
  basename: string;
  date: LocalDate;
  frontmatter: JournalFrontmatter;
  tags: string[];
  mtime: number;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isMoodId(value: unknown): value is MoodId {
  return typeof value === "string" && (MOOD_IDS as readonly string[]).includes(value);
}

export function bodyFromContent(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export function journalFrontmatter(raw: Record<string, unknown>): JournalFrontmatter | null {
  if (raw.journal !== "echo-journal" || raw.echo_schema_version !== 1 || !isLocalDate(raw.journal_date)) return null;
  if (typeof raw.created_at !== "string" || typeof raw.updated_at !== "string") return null;
  if (raw.entry_type !== "journal" && raw.entry_type !== "record-only") return null;
  const frontmatter: JournalFrontmatter = {
    echo_schema_version: 1,
    journal: "echo-journal",
    journal_date: raw.journal_date,
    entry_type: raw.entry_type,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    backfilled: raw.backfilled === true,
  };
  if (isMoodId(raw.mood_id)) frontmatter.mood_id = raw.mood_id;
  if (typeof raw.mood_label === "string") frontmatter.mood_label = raw.mood_label;
  if (typeof raw.mood_recorded_at === "string") frontmatter.mood_recorded_at = raw.mood_recorded_at;
  if (isStringArray(raw.habits_done)) frontmatter.habits_done = raw.habits_done;
  if (isStringArray(raw.habits_mini)) frontmatter.habits_mini = raw.habits_mini;
  if (isStringArray(raw.habits_not_done)) frontmatter.habits_not_done = raw.habits_not_done;
  if (isStringArray(raw.habit_labels)) frontmatter.habit_labels = raw.habit_labels;
  if (typeof raw.habits_recorded_at === "string") frontmatter.habits_recorded_at = raw.habits_recorded_at;
  if (typeof raw.backfilled_at === "string") frontmatter.backfilled_at = raw.backfilled_at;
  if (isStringArray(raw.tags)) frontmatter.tags = raw.tags;
  return frontmatter;
}

function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.replace(/^#/, "")).filter(Boolean))];
}

export class JournalIndex<F extends JournalFileLike> {
  private indexedFolder: string | null = null;
  private eventDriven = false;
  private readonly recordsByPath = new Map<string, IndexedJournalRecord>();
  private readonly draftsByPath = new Map<string, JournalDraft>();
  private readonly dateByPath = new Map<string, LocalDate>();
  private readonly pathsByDate = new Map<LocalDate, Set<string>>();
  private readonly filesByPath = new Map<string, F>();
  private readonly indexedMtimeByPath = new Map<string, number>();
  private readonly pendingPaths = new Set<string>();
  private readonly bodyCache = new Map<string, { mtime: number; body: string }>();

  constructor(private readonly adapter: JournalIndexAdapter<F>) {}

  markEventDriven(): void {
    this.eventDriven = true;
  }

  invalidateAll(): void {
    this.indexedFolder = null;
    this.recordsByPath.clear();
    this.draftsByPath.clear();
    this.dateByPath.clear();
    this.pathsByDate.clear();
    this.filesByPath.clear();
    this.indexedMtimeByPath.clear();
    this.pendingPaths.clear();
    this.bodyCache.clear();
  }

  onMetadataChanged(file: F, frontmatter: Record<string, unknown> | undefined, tags: string[]): void {
    this.bodyCache.delete(file.path);
    if (this.indexedFolder === null) return;
    if (!this.adapter.isJournalPath(file.path)) {
      this.removePath(file.path);
      return;
    }
    this.pendingPaths.delete(file.path);
    this.applyRawMetadata(file, frontmatter ?? {}, normalizeTags(tags));
  }

  onFileCreated(file: F): void {
    if (this.indexedFolder === null) return;
    if (!this.adapter.isJournalPath(file.path)) return;
    this.filesByPath.set(file.path, file);
    const cached = this.adapter.getCachedMetadata(file);
    if (cached.cached) {
      this.pendingPaths.delete(file.path);
      this.applyRawMetadata(file, cached.frontmatter ?? {}, normalizeTags(cached.tags));
    } else {
      this.pendingPaths.add(file.path);
    }
  }

  onFileRenamed(file: F | null, oldPath: string): void {
    this.removePath(oldPath);
    if (file) this.onFileCreated(file);
  }

  onFileDeleted(path: string): void {
    this.removePath(path);
  }

  upsertDraft(file: F, date: LocalDate): void {
    this.bodyCache.delete(file.path);
    if (this.indexedFolder === null) return;
    if (!this.adapter.isJournalPath(file.path)) return;
    this.pendingPaths.delete(file.path);
    this.filesByPath.set(file.path, file);
    this.indexedMtimeByPath.set(file.path, file.stat.mtime);
    this.recordsByPath.delete(file.path);
    this.draftsByPath.set(file.path, {
      path: file.path,
      basename: file.basename,
      date,
      mtime: file.stat.mtime,
    });
    this.setPathDate(file.path, date);
  }

  upsertFromFrontmatter(file: F, raw: Record<string, unknown>, tags?: string[]): void {
    this.bodyCache.delete(file.path);
    if (this.indexedFolder === null) return;
    if (!this.adapter.isJournalPath(file.path)) return;
    this.pendingPaths.delete(file.path);
    const cached = this.adapter.getCachedMetadata(file);
    const resolvedTags = tags
      ?? (cached.cached ? cached.tags : undefined)
      ?? (isStringArray(raw.tags) ? raw.tags : []);
    this.applyRawMetadata(file, raw, normalizeTags(resolvedTags));
  }

  upsertFromContent(file: F, content: string): void {
    const body = bodyFromContent(content);
    this.bodyCache.set(file.path, { mtime: file.stat.mtime, body });
    if (this.indexedFolder === null) return;
    if (!this.adapter.isJournalPath(file.path)) return;
    this.pendingPaths.delete(file.path);
    const raw = this.adapter.parseFrontmatter(content);
    const fallbackDate = isLocalDate(raw.journal_date) ? raw.journal_date : journalDateFromContent(content);
    const cached = this.adapter.getCachedMetadata(file);
    const tags = cached.cached ? cached.tags : (isStringArray(raw.tags) ? raw.tags : []);
    this.applyRawMetadata(file, raw, normalizeTags(tags), fallbackDate);
  }

  async ensureIndex(): Promise<void> {
    const folder = this.adapter.getFolder();
    if (this.indexedFolder !== folder) {
      this.rebuildClear(folder);
      const files = this.adapter.getMarkdownFiles().filter((file) => this.adapter.isJournalPath(file.path));
      await collectSettled(files.map((file) => this.indexFile(file)));
      return;
    }

    if (this.eventDriven) {
      if (this.pendingPaths.size === 0) return;
      const pending = [...this.pendingPaths];
      this.pendingPaths.clear();
      const targets: F[] = [];
      for (const path of pending) {
        const file = this.adapter.getFileByPath(path) ?? this.filesByPath.get(path);
        if (file && this.adapter.isJournalPath(file.path)) targets.push(file);
        else this.removePath(path);
      }
      await collectSettled(targets.map((file) => this.indexFile(file)));
      return;
    }

    // Standalone / non-event-driven sync: inspect metadataCache without reading disk when cached.
    const currentFiles = this.adapter.getMarkdownFiles().filter((file) => this.adapter.isJournalPath(file.path));
    const currentPaths = new Set<string>();
    const toIndex: F[] = [];
    for (const file of currentFiles) {
      currentPaths.add(file.path);
      const previousMtime = this.indexedMtimeByPath.get(file.path);
      if (previousMtime === undefined || previousMtime !== file.stat.mtime || this.pendingPaths.has(file.path)) {
        this.pendingPaths.delete(file.path);
        toIndex.push(file);
      }
    }
    for (const path of [...this.filesByPath.keys()]) {
      if (!currentPaths.has(path)) this.removePath(path);
    }
    if (toIndex.length > 0) {
      await collectSettled(toIndex.map((file) => this.indexFile(file)));
    }
  }

  async candidatesByDate(date: LocalDate): Promise<F[]> {
    await this.ensureIndex();
    const paths = this.pathsByDate.get(date);
    if (!paths || paths.size === 0) return [];
    const candidates: F[] = [];
    for (const path of paths) {
      const file = this.adapter.getFileByPath(path) ?? this.filesByPath.get(path);
      if (file && this.adapter.isJournalPath(file.path)) candidates.push(file);
    }
    return candidates.sort((a, b) => a.path.localeCompare(b.path));
  }

  async listRecords(options: ListRecordsOptions = {}): Promise<JournalEntry[]> {
    await this.ensureIndex();
    const isLinkTarget = options.isLinkTarget ?? ((path: string) => this.adapter.isJournalPath(path));
    const entries: JournalEntry[] = [];
    for (const record of this.recordsByPath.values()) {
      const links = this.adapter.getResolvedLinks(record.path).filter((path) => isLinkTarget(path));
      entries.push({
        path: record.path,
        basename: record.basename,
        date: record.date,
        body: "",
        frontmatter: record.frontmatter,
        tags: record.tags,
        links,
        mtime: record.mtime,
      });
    }
    entries.sort((a, b) => b.date.localeCompare(a.date));
    if (options.includeBody) return this.hydrateBodies(entries);
    return entries;
  }

  async listDrafts(): Promise<JournalDraft[]> {
    await this.ensureIndex();
    return [...this.draftsByPath.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  async readBody(path: string): Promise<string> {
    const file = this.adapter.getFileByPath(path) ?? this.filesByPath.get(path);
    if (!file) return "";
    const cached = this.bodyCache.get(path);
    if (cached && cached.mtime === file.stat.mtime) return cached.body;
    const content = await this.adapter.readContent(file);
    const body = bodyFromContent(content);
    this.bodyCache.set(path, { mtime: file.stat.mtime, body });
    return body;
  }

  cacheBody(file: F, body: string): void {
    this.bodyCache.set(file.path, { mtime: file.stat.mtime, body });
  }

  async hydrateBodies(entries: JournalEntry[]): Promise<JournalEntry[]> {
    const hydrated = await Promise.all(entries.map(async (entry) => {
      if (entry.body) return entry;
      try {
        const body = await this.readBody(entry.path);
        return { ...entry, body };
      } catch (error) {
        console.warn(`[Echo-Journal] Skipped unreadable journal body: ${entry.path}`, error);
        return entry;
      }
    }));
    return hydrated;
  }

  private rebuildClear(folder: string): void {
    this.indexedFolder = folder;
    this.recordsByPath.clear();
    this.draftsByPath.clear();
    this.dateByPath.clear();
    this.pathsByDate.clear();
    this.filesByPath.clear();
    this.indexedMtimeByPath.clear();
    this.pendingPaths.clear();
  }

  private async indexFile(file: F): Promise<void> {
    const cached = this.adapter.getCachedMetadata(file);
    if (cached.cached) {
      this.applyRawMetadata(file, cached.frontmatter ?? {}, normalizeTags(cached.tags));
      return;
    }
    try {
      const content = await this.adapter.readContent(file);
      const raw = this.adapter.parseFrontmatter(content);
      const fallbackDate = isLocalDate(raw.journal_date) ? raw.journal_date : journalDateFromContent(content);
      const tags = isStringArray(raw.tags) ? normalizeTags(raw.tags) : [];
      this.applyRawMetadata(file, raw, tags, fallbackDate);
    } catch (error) {
      console.warn(`[Echo-Journal] Skipped unreadable journal file: ${file.path}`, error);
      this.removePath(file.path);
    }
  }

  private applyRawMetadata(
    file: F,
    raw: Record<string, unknown>,
    tags: string[],
    explicitDate?: LocalDate | null,
  ): void {
    this.filesByPath.set(file.path, file);
    this.indexedMtimeByPath.set(file.path, file.stat.mtime);

    const date = explicitDate !== undefined
      ? explicitDate
      : (isLocalDate(raw.journal_date) ? raw.journal_date : null);
    this.setPathDate(file.path, date);

    const frontmatter = journalFrontmatter(raw);
    if (!frontmatter) {
      this.recordsByPath.delete(file.path);
      if (raw.journal_draft === true && date) {
        this.draftsByPath.set(file.path, {
          path: file.path,
          basename: file.basename,
          date,
          mtime: file.stat.mtime,
        });
      } else {
        this.draftsByPath.delete(file.path);
      }
      return;
    }

    this.draftsByPath.delete(file.path);
    this.recordsByPath.set(file.path, {
      path: file.path,
      basename: file.basename,
      date: frontmatter.journal_date,
      frontmatter,
      tags,
      mtime: file.stat.mtime,
    });
  }

  private setPathDate(path: string, date: LocalDate | null): void {
    const previous = this.dateByPath.get(path);
    if (previous && previous !== date) {
      const bucket = this.pathsByDate.get(previous);
      if (bucket) {
        bucket.delete(path);
        if (bucket.size === 0) this.pathsByDate.delete(previous);
      }
    }
    if (!date) {
      this.dateByPath.delete(path);
      return;
    }
    this.dateByPath.set(path, date);
    let bucket = this.pathsByDate.get(date);
    if (!bucket) {
      bucket = new Set<string>();
      this.pathsByDate.set(date, bucket);
    }
    bucket.add(path);
  }

  private removePath(path: string): void {
    this.setPathDate(path, null);
    this.recordsByPath.delete(path);
    this.draftsByPath.delete(path);
    this.filesByPath.delete(path);
    this.indexedMtimeByPath.delete(path);
    this.pendingPaths.delete(path);
    this.bodyCache.delete(path);
  }
}
