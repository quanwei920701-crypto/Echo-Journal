import { extractHistoricalDate, selectHistoricalDateWinners, type DateSourceRank } from "./historical-date";
import { bodyFromContent, type CachedFileMetadata, type JournalFileLike } from "./journal-index";
import type { JournalEntry, LocalDate } from "./models";

export interface ExternalDailyNoteFileLike extends JournalFileLike {
  readonly stat: { readonly mtime: number; readonly ctime?: number; readonly size?: number };
}

export interface ExternalDailyNotesAdapter<F extends ExternalDailyNoteFileLike> {
  getExternalFolder(): string;
  getJournalFolder(): string;
  isExternalPath(path: string): boolean;
  isEchoPoolPath(path: string): boolean;
  getMarkdownFiles(): F[];
  getFileByPath(path: string): F | null;
  getCachedMetadata(file: F): CachedFileMetadata;
  getResolvedLinks(path: string): string[];
  readContent(file: F): Promise<string>;
}

export type ExternalFolderValidation =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: "unsafe" | "overlap" };

export interface ExternalDailyNotesStats {
  readonly indexed: number;
  readonly duplicateSkipped: number;
  readonly unrecognized: number;
  readonly totalScanned: number;
}

interface IndexedExternalNote {
  path: string;
  basename: string;
  date: LocalDate;
  sourceRank: DateSourceRank;
  size: number;
  tags: string[];
  mtime: number;
  ctime: number;
}

function cleanFolder(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/$/, "");
}

export function validateExternalDailyNotesFolder(raw: string, journalFolder: string): ExternalFolderValidation {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, normalized: "" };
  if (trimmed.includes("..") || trimmed.startsWith("/")) return { ok: false, reason: "unsafe" };
  const normalized = cleanFolder(trimmed);
  const journal = cleanFolder(journalFolder);
  if (!normalized) return { ok: true, normalized: "" };
  if (
    normalized === journal
    || normalized.startsWith(`${journal}/`)
    || journal.startsWith(`${normalized}/`)
  ) {
    return { ok: false, reason: "overlap" };
  }
  return { ok: true, normalized };
}

function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.replace(/^#/, "")).filter(Boolean))];
}

function isoTime(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

export function relativePathInFolder(filePath: string, folder: string): string {
  const cleanFile = cleanFolder(filePath);
  const cleanBase = cleanFolder(folder);
  if (cleanBase && cleanFile.startsWith(`${cleanBase}/`)) {
    return cleanFile.slice(cleanBase.length + 1);
  }
  return cleanFile;
}

export function mergeEchoPool(managedEntries: JournalEntry[], externalEntries: JournalEntry[]): JournalEntry[] {
  const managedDates = new Set(managedEntries.map((entry) => entry.date));
  const merged: JournalEntry[] = [...managedEntries];
  const seenExternalDates = new Set<LocalDate>();
  const sortedExternal = [...externalEntries].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sortedExternal) {
    if (managedDates.has(entry.date) || seenExternalDates.has(entry.date)) continue;
    seenExternalDates.add(entry.date);
    merged.push(entry);
  }
  return merged.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Read-only in-memory index for historical Daily Notes matching multiple unambiguous date
 * conventions inside a user-configured external folder. Never mutates or creates files.
 */
export class ExternalDailyNotesIndex<F extends ExternalDailyNoteFileLike> {
  private indexedKey: string | null = null;
  private eventDriven = false;
  private readonly scannedPaths = new Set<string>();
  private readonly candidatesByPath = new Map<string, IndexedExternalNote>();
  private readonly filesByPath = new Map<string, F>();
  private readonly bodyCache = new Map<string, { mtime: number; body: string }>();
  private winners: IndexedExternalNote[] = [];
  private duplicateCount = 0;

  constructor(private readonly adapter: ExternalDailyNotesAdapter<F>) {}

  markEventDriven(): void {
    this.eventDriven = true;
  }

  onMetadataChanged(file: F, tags: string[], frontmatter?: Record<string, unknown>): void {
    this.bodyCache.delete(file.path);
    if (this.indexedKey === null) return;
    if (!this.adapter.isExternalPath(file.path)) {
      this.deletePath(file.path);
      this.recomputeWinners();
      return;
    }
    this.scannedPaths.add(file.path);
    const cached = this.adapter.getCachedMetadata(file);
    const fm = frontmatter ?? (cached.cached ? cached.frontmatter : undefined);
    this.evaluateAndStore(file, normalizeTags(tags), fm);
    this.recomputeWinners();
  }

  onFileCreated(file: F): void {
    if (this.indexedKey === null) return;
    if (!this.adapter.isExternalPath(file.path)) return;
    this.scannedPaths.add(file.path);
    const cached = this.adapter.getCachedMetadata(file);
    this.evaluateAndStore(
      file,
      cached.cached ? normalizeTags(cached.tags) : [],
      cached.cached ? cached.frontmatter : undefined,
    );
    this.recomputeWinners();
  }

  onFileRenamed(file: F | null, oldPath: string): void {
    this.deletePath(oldPath);
    if (file && this.adapter.isExternalPath(file.path)) {
      this.scannedPaths.add(file.path);
      const cached = this.adapter.getCachedMetadata(file);
      this.evaluateAndStore(
        file,
        cached.cached ? normalizeTags(cached.tags) : [],
        cached.cached ? cached.frontmatter : undefined,
      );
    }
    this.recomputeWinners();
  }

  onFileDeleted(path: string): void {
    this.deletePath(path);
    this.recomputeWinners();
  }

  listEntries(): JournalEntry[] {
    this.ensureIndex();
    const entries: JournalEntry[] = [];
    for (const note of this.winners) {
      const links = this.adapter.getResolvedLinks(note.path).filter((path) => this.adapter.isEchoPoolPath(path));
      entries.push({
        path: note.path,
        basename: note.basename,
        date: note.date,
        body: "",
        source: "external",
        frontmatter: {
          echo_schema_version: 1,
          journal: "echo-journal",
          journal_date: note.date,
          entry_type: "journal",
          created_at: isoTime(note.ctime),
          updated_at: isoTime(note.mtime),
          backfilled: false,
          ...(note.tags.length > 0 ? { tags: note.tags } : {}),
        },
        tags: note.tags,
        links,
        mtime: note.mtime,
      });
    }
    return entries.sort((a, b) => b.date.localeCompare(a.date));
  }

  stats(): ExternalDailyNotesStats {
    this.ensureIndex();
    const totalScanned = this.scannedPaths.size;
    return {
      indexed: this.winners.length,
      duplicateSkipped: this.duplicateCount,
      unrecognized: Math.max(0, totalScanned - this.candidatesByPath.size),
      totalScanned,
    };
  }

  countEligible(): number {
    return this.stats().indexed;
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

  private ensureIndex(): void {
    const ext = this.adapter.getExternalFolder();
    const journal = this.adapter.getJournalFolder();
    const key = `${ext}\u0000${journal}`;
    if (!ext) {
      if (this.indexedKey !== key) {
        this.clear(key);
      }
      return;
    }
    if (this.indexedKey !== key) {
      this.clear(key);
      for (const file of this.adapter.getMarkdownFiles()) {
        if (!this.adapter.isExternalPath(file.path)) continue;
        this.scannedPaths.add(file.path);
        const cached = this.adapter.getCachedMetadata(file);
        this.evaluateAndStore(
          file,
          cached.cached ? normalizeTags(cached.tags) : [],
          cached.cached ? cached.frontmatter : undefined,
        );
      }
      this.recomputeWinners();
      return;
    }
    if (this.eventDriven) return;

    const currentPaths = new Set<string>();
    let dirty = false;
    for (const file of this.adapter.getMarkdownFiles()) {
      if (!this.adapter.isExternalPath(file.path)) continue;
      currentPaths.add(file.path);
      const existing = this.candidatesByPath.get(file.path);
      const knownScanned = this.scannedPaths.has(file.path);
      if (!knownScanned || !existing || existing.mtime !== file.stat.mtime) {
        this.scannedPaths.add(file.path);
        const cached = this.adapter.getCachedMetadata(file);
        this.evaluateAndStore(
          file,
          cached.cached ? normalizeTags(cached.tags) : [],
          cached.cached ? cached.frontmatter : undefined,
        );
        dirty = true;
      }
    }
    for (const path of [...this.scannedPaths]) {
      if (!currentPaths.has(path)) {
        this.deletePath(path);
        dirty = true;
      }
    }
    if (dirty) this.recomputeWinners();
  }

  private evaluateAndStore(file: F, tags: string[], frontmatter?: Record<string, unknown>): void {
    const ext = this.adapter.getExternalFolder();
    const relativePath = relativePathInFolder(file.path, ext);
    const extracted = extractHistoricalDate(relativePath, file.basename, frontmatter);
    if (!extracted) {
      this.candidatesByPath.delete(file.path);
      this.filesByPath.delete(file.path);
      return;
    }
    this.filesByPath.set(file.path, file);
    this.candidatesByPath.set(file.path, {
      path: file.path,
      basename: file.basename,
      date: extracted.date,
      sourceRank: extracted.sourceRank,
      size: file.stat.size ?? 0,
      tags,
      mtime: file.stat.mtime,
      ctime: file.stat.ctime ?? file.stat.mtime,
    });
  }

  private recomputeWinners(): void {
    const { winners, duplicates } = selectHistoricalDateWinners([...this.candidatesByPath.values()]);
    this.winners = winners;
    this.duplicateCount = duplicates.length;
  }

  private deletePath(path: string): void {
    this.scannedPaths.delete(path);
    this.candidatesByPath.delete(path);
    this.filesByPath.delete(path);
    this.bodyCache.delete(path);
  }

  private clear(key: string): void {
    this.indexedKey = key;
    this.scannedPaths.clear();
    this.candidatesByPath.clear();
    this.filesByPath.clear();
    this.bodyCache.clear();
    this.winners = [];
    this.duplicateCount = 0;
  }
}
