import { Notice, requestUrl, type App } from "obsidian";
import { daysBetweenDates, selectNonAdjacentEchoes } from "../domain/echo";
import {
  buildAiMemoryBatchMessages,
  emptyAiMemoryCache,
  estimateRemainingSeconds,
  isReasoningModelName,
  MIN_INDEXABLE_CHARS,
  normalizeAiMemoryCache,
  parseAiMemoryBatchResponse,
  pruneEchoResultCache,
  pruneReflectionCache,
  rankMemoryMatches,
  selectUnindexedEntries,
  type AiIndexCustomRange,
  type AiIndexScope,
  type AiMemoryCacheDocument,
  type AiMemoryRecord,
  type MemoryEchoCandidate,
} from "../domain/ai-memory";
import {
  buildAiChatRequest,
  buildAiEchoMessages,
  extractAiChatText,
  getAiProviderPreset,
  isAiEchoConfigured,
  isAiFeatureEnabled,
  parseAiEchoResponse,
  selectAiCandidatePool,
  type AiCandidateItem,
  type AiChatMessages,
  type ParsedAiEchoMatch,
} from "../domain/ai-providers";
import {
  buildAiHabitReflectionMessages,
  buildAiMoodReflectionMessages,
  parseAiHabitReflectionResponse,
  parseAiMoodReflectionResponse,
  type AiHabitReflection,
  type AiMoodReflection,
  type MicroHabitInsight,
} from "../domain/reflections";
import type { AiEchoSettings, DateRange, EchoJournalSettings, JournalEntry, LocalDate, MoodReport } from "../domain/models";
import { plainJournalText } from "../domain/text-similarity";
import { getLocale, t } from "../i18n";
import type { JournalService } from "./journal-service";

export interface AiSemanticResult {
  readonly status: "ok" | "disabled" | "empty" | "error";
  readonly matches: ParsedAiEchoMatch[];
  readonly fromCache?: boolean;
  readonly error?: string;
}

export interface AiReflectionResult<T> {
  readonly status: "ok" | "disabled" | "empty" | "error";
  readonly data?: T;
  readonly fromCache?: boolean;
  readonly updatedAt?: number;
  readonly error?: string;
}

export interface AiConnectionTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface AiIndexProgress {
  readonly running: boolean;
  readonly pausing?: boolean;
  readonly paused: boolean;
  readonly scope: AiIndexScope;
  readonly processedInRun: number;
  readonly totalInRun: number;
  readonly indexedTotal: number;
  readonly skippedTotal: number;
  readonly eligibleTotal: number;
  readonly etaSeconds: number;
  readonly lastError?: string;
}

export interface AiIndexStats {
  readonly eligibleTotal: number;
  readonly indexedTotal: number;
  readonly skippedTotal: number;
  readonly unindexedTotal: number;
  readonly unindexedLastYear: number;
  readonly cacheBytes: number;
  readonly oldestDate?: LocalDate;
  readonly newestDate?: LocalDate;
  readonly running: boolean;
  readonly progress?: AiIndexProgress;
}

const SEMANTIC_TIMEOUT_MS = 28_000;
const BATCH_INDEX_TIMEOUT_MS = 45_000;
const TEST_TIMEOUT_MS = 18_000;
const BATCH_SIZE = 5;

async function requestUrlWithTimeout(
  params: Parameters<typeof requestUrl>[0],
  timeoutMs: number,
): Promise<Awaited<ReturnType<typeof requestUrl>>> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      requestUrl(params),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error(`Timeout (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

export class AiEchoService {
  private doc: AiMemoryCacheDocument = emptyAiMemoryCache();
  private loaded = false;
  private loadPromise?: Promise<void>;
  private cacheBytes = 0;
  private indexing = false;
  private dripping = false;
  private cancelRequested = false;
  private currentProgress?: AiIndexProgress;
  private readonly progressListeners = new Set<(progress: AiIndexProgress) => void>();
  private readonly inFlightEchoRequests = new Map<string, Promise<AiSemanticResult>>();

  constructor(
    private readonly app: App,
    private readonly journals: JournalService,
    private readonly getSettings: () => EchoJournalSettings,
  ) {}

  private cacheFilePath(): string {
    return `${this.app.vault.configDir}/plugins/echo-journal/ai-memory-cache.json`;
  }

  isConfigured(): boolean {
    return isAiEchoConfigured(this.getSettings().aiEcho);
  }

  isEchoEnabled(): boolean {
    return isAiFeatureEnabled(this.getSettings().aiEcho, "echo");
  }

  isMoodReflectionEnabled(): boolean {
    return isAiFeatureEnabled(this.getSettings().aiEcho, "moodReflection");
  }

  isHabitReflectionEnabled(): boolean {
    return isAiFeatureEnabled(this.getSettings().aiEcho, "habitReflection");
  }

  isIndexing(): boolean {
    return this.indexing;
  }

  getCurrentProgress(): AiIndexProgress | undefined {
    return this.currentProgress;
  }

  onProgress(listener: (progress: AiIndexProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => { this.progressListeners.delete(listener); };
  }

  private emitProgress(progress: AiIndexProgress): void {
    this.currentProgress = progress;
    for (const listener of this.progressListeners) {
      try { listener(progress); } catch { /* ignore listener errors */ }
    }
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const adapter = this.app.vault.adapter;
        const path = this.cacheFilePath();
        try {
          if (!await adapter.exists(path)) {
            this.doc = emptyAiMemoryCache();
            this.cacheBytes = 0;
            return;
          }
          const rawText = await adapter.read(path);
          this.cacheBytes = rawText.length;
          this.doc = normalizeAiMemoryCache(JSON.parse(rawText));
        } catch {
          this.doc = emptyAiMemoryCache();
          this.cacheBytes = 0;
        } finally {
          this.loaded = true;
          this.loadPromise = undefined;
        }
      })();
    }
    await this.loadPromise;
  }

  private async persist(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const path = this.cacheFilePath();
    const serialized = JSON.stringify({
      version: 1,
      memories: this.doc.memories,
      echoResults: pruneEchoResultCache(this.doc.echoResults, 200),
      moodReflections: pruneReflectionCache(this.doc.moodReflections ?? {}, 40),
      habitReflections: pruneReflectionCache(this.doc.habitReflections ?? {}, 40),
    });
    this.cacheBytes = serialized.length;
    try {
      await adapter.write(path, serialized);
    } catch (error) {
      console.warn("[Echo-Journal] Could not persist AI cache", error);
    }
  }

  clearCache(): void {
    this.doc = {
      version: 1,
      memories: this.doc.memories,
      echoResults: {},
      moodReflections: {},
      habitReflections: {},
    };
    void this.persist();
  }

  onEntryDateChanged(oldPath: string, newPath: string, newDate: LocalDate): void {
    const apply = (): void => {
      const nextMemories = { ...this.doc.memories };
      const existing = nextMemories[oldPath];
      if (existing) {
        if (oldPath !== newPath) delete nextMemories[oldPath];
        nextMemories[newPath] = { ...existing, path: newPath, date: newDate };
      }
      this.doc = {
        version: 1,
        memories: nextMemories,
        echoResults: {},
        moodReflections: {},
        habitReflections: {},
      };
      void this.persist();
    };
    if (this.loaded) {
      apply();
    } else {
      void this.ensureLoaded().then(apply);
    }
  }

  async clearAllCache(): Promise<void> {
    this.pauseIndexing();
    this.inFlightEchoRequests.clear();
    if (this.loadPromise) await this.loadPromise;
    this.doc = emptyAiMemoryCache();
    this.cacheBytes = 0;
    this.loaded = true;
    this.currentProgress = undefined;
    const adapter = this.app.vault.adapter;
    const path = this.cacheFilePath();
    try {
      if (await adapter.exists(path)) await adapter.remove(path);
    } catch (error) {
      console.warn("[Echo-Journal] Could not remove AI cache file", error);
    }
  }

  pauseIndexing(): void {
    if (!this.indexing || this.cancelRequested) return;
    this.cancelRequested = true;
    if (this.currentProgress) {
      this.emitProgress({
        ...this.currentProgress,
        pausing: true,
      });
    }
  }

  private countCoverage(pool: readonly JournalEntry[]): { indexedTotal: number; skippedTotal: number } {
    let indexedTotal = 0;
    let skippedTotal = 0;
    for (const entry of pool) {
      const rec = this.doc.memories[entry.path];
      if (!rec || rec.mtime !== entry.mtime) continue;
      if (rec.skipped) skippedTotal += 1;
      else indexedTotal += 1;
    }
    return { indexedTotal, skippedTotal };
  }

  async getIndexStats(): Promise<AiIndexStats> {
    await this.ensureLoaded();
    const pool = await this.journals.listEchoEntries();
    const { indexedTotal, skippedTotal } = this.countCoverage(pool);
    const unindexedAll = selectUnindexedEntries(pool, this.doc.memories, "all");
    const unindexedLastYear = selectUnindexedEntries(pool, this.doc.memories, "lastYear");
    const sortedDates = pool.map((entry) => entry.date).sort();
    return {
      eligibleTotal: pool.length,
      indexedTotal,
      skippedTotal,
      unindexedTotal: unindexedAll.length,
      unindexedLastYear: unindexedLastYear.length,
      cacheBytes: this.cacheBytes,
      oldestDate: sortedDates[0],
      newestDate: sortedDates[sortedDates.length - 1],
      running: this.indexing,
      progress: this.currentProgress,
    };
  }

  async countUnindexedInRange(range: AiIndexCustomRange): Promise<number> {
    await this.ensureLoaded();
    const pool = await this.journals.listEchoEntries();
    return selectUnindexedEntries(pool, this.doc.memories, "custom", new Date(), range).length;
  }

  async getInstantMemoryMatches(
    base: JournalEntry,
    pool: readonly JournalEntry[],
  ): Promise<MemoryEchoCandidate[]> {
    await this.ensureLoaded();
    if (Object.keys(this.doc.memories).length === 0) return [];
    const baseMemory = this.doc.memories[base.path];
    const ranked = rankMemoryMatches(base, baseMemory, pool, this.doc.memories, 12);
    return selectNonAdjacentEchoes(ranked, (item) => item.entry.date, base.date, 6);
  }

  private buildEchoCacheKey(base: JournalEntry, aiSettings: AiEchoSettings): string {
    const locale = getLocale();
    return `${base.mtime}:${aiSettings.provider}:${aiSettings.model}:${locale}:v2`;
  }

  async getCachedSemanticMatches(
    base: JournalEntry,
    pool: readonly JournalEntry[],
  ): Promise<ParsedAiEchoMatch[] | null> {
    await this.ensureLoaded();
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings || !isAiFeatureEnabled(aiSettings, "echo")) return null;
    const key = this.buildEchoCacheKey(base, aiSettings);
    const cached = this.doc.echoResults[base.path];
    if (!cached || cached.cacheKey !== key) return null;
    const validDates = new Set(
      pool
        .filter((item) => daysBetweenDates(base.date, item.date) >= 2)
        .map((item) => item.date),
    );
    const validMatches = cached.matches.filter((item) => validDates.has(item.date));
    return selectNonAdjacentEchoes(validMatches, (item) => item.date, base.date, 3);
  }

  private buildCompactCandidates(
    base: JournalEntry,
    hydratedPool: readonly JournalEntry[],
  ): AiCandidateItem[] {
    const memories = this.doc.memories;
    const baseMemory = memories[base.path];
    const memoryRanked = Object.keys(memories).length > 0
      ? rankMemoryMatches(base, baseMemory, hydratedPool, memories, 10)
      : [];

    if (memoryRanked.length >= 3) {
      return memoryRanked.map((item) => ({
        entry: item.entry,
        excerpt: `[${item.memory.themes.join(" / ")}${item.memory.emotion ? ` · ${item.memory.emotion}` : ""}] ${item.memory.gist}${item.memory.bestQuote ? ` | "${item.memory.bestQuote}"` : ""}`,
      }));
    }

    const fallbackPool = selectAiCandidatePool(base, hydratedPool, Object.keys(memories).length > 0 ? 14 : 18);
    return fallbackPool.map((item) => {
      const mem = memories[item.entry.path];
      if (!mem || mem.skipped) return item;
      return {
        entry: item.entry,
        excerpt: `[${mem.themes.join(" / ")}${mem.emotion ? ` · ${mem.emotion}` : ""}] ${mem.gist}${mem.bestQuote ? ` | "${mem.bestQuote}"` : ""}`,
      };
    });
  }

  private async requestChatWithFallback(
    aiSettings: AiEchoSettings,
    messages: AiChatMessages,
    timeoutMs: number,
  ): Promise<Awaited<ReturnType<typeof requestUrl>>> {
    const primary = buildAiChatRequest(aiSettings, messages);
    const response = await requestUrlWithTimeout({
      url: primary.url,
      method: primary.method,
      headers: primary.headers,
      body: primary.body,
      throw: false,
    }, timeoutMs);

    if (
      response.status === 400
      && /(?:reasoning_effort|thinking)/i.test(response.text ?? "")
    ) {
      const fallback = buildAiChatRequest(aiSettings, messages, { reasoningEffort: false });
      return requestUrlWithTimeout({
        url: fallback.url,
        method: fallback.method,
        headers: fallback.headers,
        body: fallback.body,
        throw: false,
      }, timeoutMs);
    }
    return response;
  }

  async findSemanticMatches(
    base: JournalEntry,
    hydratedPool: readonly JournalEntry[],
    options: { forceRefresh?: boolean } = {},
  ): Promise<AiSemanticResult> {
    await this.ensureLoaded();
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings || !isAiFeatureEnabled(aiSettings, "echo")) {
      return { status: "disabled", matches: [] };
    }

    const cacheKey = this.buildEchoCacheKey(base, aiSettings);
    const requestKey = `${base.path}:${cacheKey}`;
    if (!options.forceRefresh) {
      const cached = await this.getCachedSemanticMatches(base, hydratedPool);
      if (cached !== null) return { status: "ok", matches: cached, fromCache: true };
      const pending = this.inFlightEchoRequests.get(requestKey);
      if (pending) return pending;
    }

    const candidates = this.buildCompactCandidates(base, hydratedPool);
    if (candidates.length === 0) {
      return { status: "empty", matches: [] };
    }

    const locale = getLocale();
    const preset = getAiProviderPreset(aiSettings.provider);
    const messages = buildAiEchoMessages(base, candidates, locale);

    const run = (async (): Promise<AiSemanticResult> => {
      try {
        const response = await this.requestChatWithFallback(aiSettings, messages, SEMANTIC_TIMEOUT_MS);
        if (response.status < 200 || response.status >= 300) {
          return { status: "error", matches: [], error: `HTTP ${response.status}` };
        }
        const payload: unknown = response.json ?? JSON.parse(response.text);
        const rawText = extractAiChatText(preset.protocol, payload);
        const allowedDates = new Set<LocalDate>(candidates.map((item) => item.entry.date));
        const parsed = parseAiEchoResponse(rawText, allowedDates, 3, base.date);
        this.doc = {
          ...this.doc,
          echoResults: pruneEchoResultCache({
            ...this.doc.echoResults,
            [base.path]: { cacheKey, updatedAt: Date.now(), matches: parsed },
          }, 200),
        };
        void this.persist();
        return { status: "ok", matches: parsed, fromCache: false };
      } catch (error) {
        return {
          status: "error",
          matches: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })().finally(() => {
      if (this.inFlightEchoRequests.get(requestKey) === run) {
        this.inFlightEchoRequests.delete(requestKey);
      }
    });

    this.inFlightEchoRequests.set(requestKey, run);
    return run;
  }

  private async indexSlice(
    slice: readonly JournalEntry[],
    aiSettings: AiEchoSettings,
    timeoutMs: number,
  ): Promise<{ saved: number; skipped: number; error?: string }> {
    const hydrated = await this.journals.hydrateBodies([...slice]);
    const nowIso = new Date().toISOString();
    const updatedMemories: Record<string, AiMemoryRecord> = { ...this.doc.memories };
    const nonEmpty: JournalEntry[] = [];
    let skipped = 0;

    for (const entry of hydrated) {
      if (plainJournalText(entry.body).length < MIN_INDEXABLE_CHARS) {
        updatedMemories[entry.path] = {
          path: entry.path,
          date: entry.date,
          mtime: entry.mtime,
          themes: [],
          emotion: "",
          gist: "",
          bestQuote: "",
          skipped: true,
          indexedAt: nowIso,
        };
        skipped += 1;
      } else {
        nonEmpty.push(entry);
      }
    }

    let saved = 0;
    let error: string | undefined;

    if (nonEmpty.length > 0) {
      const preset = getAiProviderPreset(aiSettings.provider);
      const messages = buildAiMemoryBatchMessages(nonEmpty, getLocale());
      try {
        const response = await this.requestChatWithFallback(aiSettings, messages, timeoutMs);
        if (response.status >= 200 && response.status < 300) {
          const payload: unknown = response.json ?? JSON.parse(response.text);
          const rawText = extractAiChatText(preset.protocol, payload);
          const parsed = parseAiMemoryBatchResponse(rawText, nonEmpty, nowIso);
          for (const rec of parsed) {
            updatedMemories[rec.path] = rec;
            saved += 1;
          }
          if (parsed.length === 0) {
            error = "Model returned no structured items";
          }
        } else {
          error = `HTTP ${response.status}`;
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }

    if (saved > 0 || skipped > 0) {
      this.doc = { ...this.doc, memories: updatedMemories };
      await this.persist();
    }

    return { saved, skipped, error };
  }

  async startIndexing(scope: AiIndexScope, customRange?: AiIndexCustomRange): Promise<AiIndexProgress> {
    await this.ensureLoaded();
    const aiSettings = this.getSettings().aiEcho;
    const pool = await this.journals.listEchoEntries();
    if (!aiSettings || !isAiEchoConfigured(aiSettings)) {
      const counts = this.countCoverage(pool);
      const idle: AiIndexProgress = {
        running: false,
        pausing: false,
        paused: false,
        scope,
        processedInRun: 0,
        totalInRun: 0,
        indexedTotal: counts.indexedTotal,
        skippedTotal: counts.skippedTotal,
        eligibleTotal: pool.length,
        etaSeconds: 0,
      };
      this.emitProgress(idle);
      return idle;
    }

    if (this.indexing) {
      return this.currentProgress!;
    }

    const targets = selectUnindexedEntries(pool, this.doc.memories, scope, new Date(), customRange);
    if (targets.length === 0) {
      const counts = this.countCoverage(pool);
      const done: AiIndexProgress = {
        running: false,
        pausing: false,
        paused: false,
        scope,
        processedInRun: 0,
        totalInRun: 0,
        indexedTotal: counts.indexedTotal,
        skippedTotal: counts.skippedTotal,
        eligibleTotal: pool.length,
        etaSeconds: 0,
      };
      this.emitProgress(done);
      return done;
    }

    this.indexing = true;
    this.cancelRequested = false;
    const startedAt = Date.now();
    const fallbackPerItem = isReasoningModelName(aiSettings.model) ? 2.8 : 1.5;
    let processed = 0;
    let skippedInRun = 0;
    let lastError: string | undefined;

    const initialCounts = this.countCoverage(pool);
    this.emitProgress({
      running: true,
      pausing: false,
      paused: false,
      scope,
      processedInRun: 0,
      totalInRun: targets.length,
      indexedTotal: initialCounts.indexedTotal,
      skippedTotal: initialCounts.skippedTotal,
      eligibleTotal: pool.length,
      etaSeconds: estimateRemainingSeconds(0, targets.length, 0, fallbackPerItem),
    });

    let wasPaused = false;
    try {
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        if (this.cancelRequested) {
          wasPaused = true;
          break;
        }
        const slice = targets.slice(i, i + BATCH_SIZE);
        const batchResult = await this.indexSlice(slice, aiSettings, BATCH_INDEX_TIMEOUT_MS);
        skippedInRun += batchResult.skipped;
        if (batchResult.error) lastError = batchResult.error;
        processed += slice.length;
        const elapsed = Date.now() - startedAt;
        const counts = this.countCoverage(pool);
        if (this.cancelRequested) {
          wasPaused = true;
          break;
        }
        this.emitProgress({
          running: processed < targets.length,
          pausing: false,
          paused: false,
          scope,
          processedInRun: processed,
          totalInRun: targets.length,
          indexedTotal: counts.indexedTotal,
          skippedTotal: counts.skippedTotal,
          eligibleTotal: pool.length,
          etaSeconds: estimateRemainingSeconds(processed, targets.length, elapsed, fallbackPerItem),
          lastError,
        });
      }
    } finally {
      this.indexing = false;
      const counts = this.countCoverage(pool);
      const finalProgress: AiIndexProgress = {
        running: false,
        pausing: false,
        paused: wasPaused,
        scope,
        processedInRun: processed,
        totalInRun: targets.length,
        indexedTotal: counts.indexedTotal,
        skippedTotal: counts.skippedTotal,
        eligibleTotal: pool.length,
        etaSeconds: 0,
        lastError,
      };
      this.cancelRequested = false;
      this.emitProgress(finalProgress);
      if (processed > 0) {
        if (wasPaused) {
          new Notice(t("settings.aiIndexPausedNotice", { processed, total: targets.length }));
        } else if (skippedInRun === processed && !lastError) {
          new Notice(t("settings.aiIndexAllShortNotice", { count: skippedInRun }));
        } else {
          new Notice(t("settings.aiIndexCompleteNotice", { indexed: counts.indexedTotal, total: pool.length }));
        }
      }
    }
    return this.currentProgress!;
  }

  private clearStaleBatchProgress(): void {
    if (!this.indexing && this.currentProgress && !this.currentProgress.running && !this.currentProgress.paused) {
      this.currentProgress = undefined;
    }
  }

  /**
   * Gentle background drip: quietly pre-organizes up to `maxCount` recent unindexed
   * entries in a single batch when opening EchoView (only when enabled in settings).
   */
  async dripIndexRecent(maxCount = 5): Promise<number> {
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings || !isAiFeatureEnabled(aiSettings, "echo") || aiSettings.autoBackgroundDrip === false) return 0;
    if (this.indexing || this.dripping) return 0;
    this.dripping = true;
    try {
      await this.ensureLoaded();
      const pool = await this.journals.listEchoEntries();
      const recent = selectUnindexedEntries(pool, this.doc.memories, "lastYear").slice(0, maxCount);
      const targets = recent.length > 0
        ? recent
        : selectUnindexedEntries(pool, this.doc.memories, "all").slice(0, maxCount);
      if (targets.length === 0) return 0;
      const result = await this.indexSlice(targets, aiSettings, BATCH_INDEX_TIMEOUT_MS);
      if (result.saved > 0 || result.skipped > 0) this.clearStaleBatchProgress();
      return result.saved + result.skipped;
    } catch {
      return 0;
    } finally {
      this.dripping = false;
    }
  }

  async indexDateInBackground(date: LocalDate): Promise<void> {
    if (!this.isEchoEnabled() || this.indexing) return;
    await this.ensureLoaded();
    const entry = await this.journals.entryByDate(date);
    if (!entry) return;
    if (this.doc.memories[entry.path]?.mtime === entry.mtime) return;
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings) return;
    try {
      const result = await this.indexSlice([entry], aiSettings, SEMANTIC_TIMEOUT_MS);
      if (result.saved > 0 || result.skipped > 0) this.clearStaleBatchProgress();
    } catch {
      // Background single-entry tagging is best-effort and never interrupts writing.
    }
  }

  private reflectionSlotKey(range: DateRange): string {
    return `${range.start}:${range.end}:${getLocale()}`;
  }

  async getCachedMoodReflection(range: DateRange): Promise<{ data: AiMoodReflection; updatedAt: number } | null> {
    await this.ensureLoaded();
    const slotKey = this.reflectionSlotKey(range);
    const cached = this.doc.moodReflections?.[slotKey];
    if (!cached) return null;
    return { data: cached.data, updatedAt: cached.updatedAt };
  }

  async generateMoodReflection(
    range: DateRange,
    report: MoodReport,
    entries: readonly JournalEntry[],
    options: { forceRefresh?: boolean } = {},
  ): Promise<AiReflectionResult<AiMoodReflection>> {
    await this.ensureLoaded();
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings || !isAiFeatureEnabled(aiSettings, "moodReflection")) {
      return { status: "disabled" };
    }
    const slotKey = this.reflectionSlotKey(range);
    if (!options.forceRefresh) {
      const cached = this.doc.moodReflections?.[slotKey];
      if (cached) return { status: "ok", data: cached.data, fromCache: true, updatedAt: cached.updatedAt };
    }

    const inRange = entries.filter(
      (entry) => entry.frontmatter.entry_type === "journal" && entry.date >= range.start && entry.date <= range.end,
    );
    if (inRange.length === 0) return { status: "empty" };

    const needHydrate = inRange.filter((entry) => !entry.body && !this.doc.memories[entry.path]?.gist);
    const hydratedMap = new Map<string, JournalEntry>();
    if (needHydrate.length > 0) {
      const hydrated = await this.journals.hydrateBodies(needHydrate.slice(-36));
      for (const item of hydrated) hydratedMap.set(item.path, item);
    }
    const prepared = inRange.map((entry) => hydratedMap.get(entry.path) ?? entry);
    const allowedDates = new Set<LocalDate>(prepared.map((entry) => entry.date));
    const messages = buildAiMoodReflectionMessages(range, report, prepared, this.doc.memories, getLocale());
    const preset = getAiProviderPreset(aiSettings.provider);

    try {
      const response = await this.requestChatWithFallback(aiSettings, messages, BATCH_INDEX_TIMEOUT_MS);
      if (response.status < 200 || response.status >= 300) {
        return { status: "error", error: `HTTP ${response.status}` };
      }
      const payload: unknown = response.json ?? JSON.parse(response.text);
      const rawText = extractAiChatText(preset.protocol, payload);
      const parsed = parseAiMoodReflectionResponse(rawText, allowedDates);
      if (!parsed) return { status: "error", error: "Model returned invalid reflection format" };
      const updatedAt = Date.now();
      this.doc = {
        ...this.doc,
        moodReflections: pruneReflectionCache({
          ...(this.doc.moodReflections ?? {}),
          [slotKey]: { cacheKey: slotKey, updatedAt, data: parsed },
        }, 40),
      };
      void this.persist();
      return { status: "ok", data: parsed, fromCache: false, updatedAt };
    } catch (error) {
      return { status: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }

  async getCachedHabitReflection(range: DateRange): Promise<{ data: AiHabitReflection; updatedAt: number } | null> {
    await this.ensureLoaded();
    const slotKey = this.reflectionSlotKey(range);
    const cached = this.doc.habitReflections?.[slotKey];
    if (!cached) return null;
    return { data: cached.data, updatedAt: cached.updatedAt };
  }

  async generateHabitReflection(
    range: DateRange,
    insights: readonly MicroHabitInsight[],
    options: { forceRefresh?: boolean } = {},
  ): Promise<AiReflectionResult<AiHabitReflection>> {
    await this.ensureLoaded();
    const aiSettings = this.getSettings().aiEcho;
    if (!aiSettings || !isAiFeatureEnabled(aiSettings, "habitReflection")) {
      return { status: "disabled" };
    }
    const slotKey = this.reflectionSlotKey(range);
    if (!options.forceRefresh) {
      const cached = this.doc.habitReflections?.[slotKey];
      if (cached) return { status: "ok", data: cached.data, fromCache: true, updatedAt: cached.updatedAt };
    }

    const activeInsights = insights.filter((item) => item.validDays > 0);
    if (activeInsights.length === 0) return { status: "empty" };

    const needHydrate: JournalEntry[] = [];
    const seenPath = new Set<string>();
    for (const item of activeInsights) {
      for (const day of item.days.slice(-14)) {
        if (!day.entry || day.entry.body || seenPath.has(day.entry.path)) continue;
        if (this.doc.memories[day.entry.path]?.gist) continue;
        seenPath.add(day.entry.path);
        needHydrate.push(day.entry);
      }
    }
    const hydratedMap = new Map<string, JournalEntry>();
    if (needHydrate.length > 0) {
      const hydrated = await this.journals.hydrateBodies(needHydrate.slice(0, 20));
      for (const entry of hydrated) hydratedMap.set(entry.path, entry);
    }
    const preparedInsights: MicroHabitInsight[] = activeInsights.map((item) => ({
      ...item,
      days: item.days.map((day) => (day.entry && hydratedMap.has(day.entry.path)
        ? { ...day, entry: hydratedMap.get(day.entry.path) }
        : day)),
    }));

    const messages = buildAiHabitReflectionMessages(range, preparedInsights, this.doc.memories, getLocale());
    const preset = getAiProviderPreset(aiSettings.provider);

    try {
      const response = await this.requestChatWithFallback(aiSettings, messages, BATCH_INDEX_TIMEOUT_MS);
      if (response.status < 200 || response.status >= 300) {
        return { status: "error", error: `HTTP ${response.status}` };
      }
      const payload: unknown = response.json ?? JSON.parse(response.text);
      const rawText = extractAiChatText(preset.protocol, payload);
      const parsed = parseAiHabitReflectionResponse(rawText);
      if (!parsed) return { status: "error", error: "Model returned invalid reflection format" };
      const updatedAt = Date.now();
      this.doc = {
        ...this.doc,
        habitReflections: pruneReflectionCache({
          ...(this.doc.habitReflections ?? {}),
          [slotKey]: { cacheKey: slotKey, updatedAt, data: parsed },
        }, 40),
      };
      void this.persist();
      return { status: "ok", data: parsed, fromCache: false, updatedAt };
    } catch (error) {
      return { status: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }

  async testConnection(settings: AiEchoSettings): Promise<AiConnectionTestResult> {
    const started = Date.now();
    const preset = getAiProviderPreset(settings.provider);
    try {
      const response = await this.requestChatWithFallback(
        settings,
        {
          system: "Reply with OK.",
          user: "Ping",
        },
        TEST_TIMEOUT_MS,
      );
      const latencyMs = Math.max(1, Date.now() - started);
      if (response.status < 200 || response.status >= 300) {
        const detail = response.text?.slice(0, 120) || "";
        return { ok: false, latencyMs, error: `HTTP ${response.status}${detail ? ` (${detail})` : ""}` };
      }
      const payload: unknown = response.json ?? JSON.parse(response.text);
      const text = extractAiChatText(preset.protocol, payload);
      if (!text) return { ok: false, latencyMs, error: "Empty response" };
      return { ok: true, latencyMs };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - started),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
