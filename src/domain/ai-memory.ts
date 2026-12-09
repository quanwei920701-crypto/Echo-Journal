import { isLocalDate, todayLocal } from "./date";
import { daysBetweenDates } from "./echo";
import type { JournalEntry, LocalDate } from "./models";
import { displayMoodLabel } from "./moods";
import { plainJournalText, tokenizeDocument } from "./text-similarity";
import type { AiChatMessages, ParsedAiEchoMatch } from "./ai-providers";
import type { AiHabitReflection, AiMoodReflection, CachedAiReflection } from "./reflections";
import { aiMemoryBatchPromptTemplate } from "../i18n/ai-prompts";
import type { AppLocale } from "../i18n";

export const MIN_INDEXABLE_CHARS = 10;

export interface AiMemoryRecord {
  readonly path: string;
  readonly date: LocalDate;
  readonly mtime: number;
  readonly themes: string[];
  readonly emotion: string;
  readonly gist: string;
  readonly bestQuote: string;
  readonly skipped?: boolean;
  readonly indexedAt: string;
}

export interface CachedAiEchoResult {
  readonly cacheKey: string;
  readonly updatedAt: number;
  readonly matches: ParsedAiEchoMatch[];
}

export interface AiMemoryCacheDocument {
  readonly version: 1;
  readonly memories: Record<string, AiMemoryRecord>;
  readonly echoResults: Record<string, CachedAiEchoResult>;
  readonly moodReflections?: Record<string, CachedAiReflection<AiMoodReflection>>;
  readonly habitReflections?: Record<string, CachedAiReflection<AiHabitReflection>>;
}

export type AiIndexScope = "lastYear" | "batch50" | "all" | "custom";

export interface AiIndexCustomRange {
  readonly start: LocalDate;
  readonly end: LocalDate;
}

export interface MemoryEchoCandidate {
  readonly entry: JournalEntry;
  readonly memory: AiMemoryRecord;
  readonly score: number;
  readonly sharedThemes: string[];
  readonly sameEmotion: boolean;
}

export function emptyAiMemoryCache(): AiMemoryCacheDocument {
  return { version: 1, memories: {}, echoResults: {}, moodReflections: {}, habitReflections: {} };
}

function normalizeStringArray(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, maxLen))
    .slice(0, maxItems);
}

function normalizeMoodReflections(
  raw: unknown,
): Record<string, CachedAiReflection<AiMoodReflection>> {
  const out: Record<string, CachedAiReflection<AiMoodReflection>> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (typeof item.cacheKey !== "string" || !item.cacheKey) continue;
    if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) continue;
    if (!item.data || typeof item.data !== "object" || Array.isArray(item.data)) continue;
    const d = item.data as Record<string, unknown>;
    const overview = typeof d.overview === "string" ? d.overview.trim().slice(0, 320) : "";
    const uplifters = normalizeStringArray(d.uplifters, 4, 140);
    const drainers = normalizeStringArray(d.drainers, 4, 140);
    const turningPoint = typeof d.turningPoint === "string" ? d.turningPoint.trim().slice(0, 260) : "";
    const gentleNote = typeof d.gentleNote === "string" ? d.gentleNote.trim().slice(0, 200) : "";
    const keyDates: Array<{ date: LocalDate; label: string }> = [];
    if (Array.isArray(d.keyDates)) {
      for (const kd of d.keyDates) {
        if (!kd || typeof kd !== "object" || Array.isArray(kd)) continue;
        const rec = kd as Record<string, unknown>;
        if (typeof rec.date !== "string" || !isLocalDate(rec.date)) continue;
        keyDates.push({
          date: rec.date,
          label: typeof rec.label === "string" ? rec.label.trim().slice(0, 60) : rec.date,
        });
        if (keyDates.length >= 4) break;
      }
    }
    if (!overview && uplifters.length === 0 && drainers.length === 0) continue;
    out[key] = {
      cacheKey: item.cacheKey,
      updatedAt: item.updatedAt,
      data: { overview, uplifters, drainers, turningPoint, gentleNote, keyDates },
    };
  }
  return pruneReflectionCache(out, 40);
}

function normalizeHabitReflections(
  raw: unknown,
): Record<string, CachedAiReflection<AiHabitReflection>> {
  const out: Record<string, CachedAiReflection<AiHabitReflection>> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (typeof item.cacheKey !== "string" || !item.cacheKey) continue;
    if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) continue;
    if (!item.data || typeof item.data !== "object" || Array.isArray(item.data)) continue;
    const d = item.data as Record<string, unknown>;
    const rhythmSummary = typeof d.rhythmSummary === "string" ? d.rhythmSummary.trim().slice(0, 320) : "";
    const frictionPatterns = normalizeStringArray(d.frictionPatterns, 4, 150);
    const tweakSuggestions = normalizeStringArray(d.tweakSuggestions, 4, 160);
    const encouragement = typeof d.encouragement === "string" ? d.encouragement.trim().slice(0, 200) : "";
    if (!rhythmSummary && tweakSuggestions.length === 0 && frictionPatterns.length === 0) continue;
    out[key] = {
      cacheKey: item.cacheKey,
      updatedAt: item.updatedAt,
      data: { rhythmSummary, frictionPatterns, tweakSuggestions, encouragement },
    };
  }
  return pruneReflectionCache(out, 40);
}

export function normalizeAiMemoryCache(raw: unknown): AiMemoryCacheDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyAiMemoryCache();
  const doc = raw as Record<string, unknown>;
  const memories: Record<string, AiMemoryRecord> = {};
  if (doc.memories && typeof doc.memories === "object" && !Array.isArray(doc.memories)) {
    for (const [path, value] of Object.entries(doc.memories as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      if (typeof item.date !== "string" || !isLocalDate(item.date)) continue;
      if (typeof item.mtime !== "number" || !Number.isFinite(item.mtime)) continue;
      const skipped = item.skipped === true;
      const themes = Array.isArray(item.themes)
        ? item.themes.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim()).slice(0, 5)
        : [];
      const emotion = typeof item.emotion === "string" ? item.emotion.trim().slice(0, 32) : "";
      const gist = typeof item.gist === "string" ? item.gist.trim().slice(0, 120) : "";
      const bestQuote = typeof item.bestQuote === "string" ? item.bestQuote.trim().slice(0, 180) : "";
      if (!skipped && themes.length === 0 && !gist) continue;
      memories[path] = {
        path,
        date: item.date,
        mtime: item.mtime,
        themes,
        emotion,
        gist,
        bestQuote,
        ...(skipped ? { skipped: true } : {}),
        indexedAt: typeof item.indexedAt === "string" ? item.indexedAt : new Date(0).toISOString(),
      };
    }
  }

  const echoResults: Record<string, CachedAiEchoResult> = {};
  if (doc.echoResults && typeof doc.echoResults === "object" && !Array.isArray(doc.echoResults)) {
    for (const [path, value] of Object.entries(doc.echoResults as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      if (typeof item.cacheKey !== "string" || !item.cacheKey) continue;
      if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) continue;
      if (!Array.isArray(item.matches)) continue;
      const matches: ParsedAiEchoMatch[] = [];
      for (const m of item.matches) {
        if (!m || typeof m !== "object" || Array.isArray(m)) continue;
        const rec = m as Record<string, unknown>;
        if (typeof rec.date !== "string" || !isLocalDate(rec.date)) continue;
        matches.push({
          date: rec.date,
          quote: typeof rec.quote === "string" ? rec.quote.trim().slice(0, 180) : "",
          cue: typeof rec.cue === "string" ? rec.cue.trim().slice(0, 140) : "",
        });
      }
      echoResults[path] = {
        cacheKey: item.cacheKey,
        updatedAt: item.updatedAt,
        matches,
      };
    }
  }

  return {
    version: 1,
    memories,
    echoResults: pruneEchoResultCache(echoResults, 200),
    moodReflections: normalizeMoodReflections(doc.moodReflections),
    habitReflections: normalizeHabitReflections(doc.habitReflections),
  };
}

export function pruneReflectionCache<T>(
  results: Record<string, CachedAiReflection<T>>,
  maxEntries = 40,
): Record<string, CachedAiReflection<T>> {
  const entries = Object.entries(results);
  if (entries.length <= maxEntries) return results;
  const kept = entries
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, maxEntries);
  return Object.fromEntries(kept);
}

export function pruneEchoResultCache(
  results: Record<string, CachedAiEchoResult>,
  maxEntries = 200,
): Record<string, CachedAiEchoResult> {
  const entries = Object.entries(results);
  if (entries.length <= maxEntries) return results;
  const kept = entries
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, maxEntries);
  return Object.fromEntries(kept);
}

const REASONING_MODEL_PATTERN = /(?:kimi[-_]?k3|kimi[-_]?k2\.5|deepseek[-_]?reasoner|deepseek[-_]?r1|\bo[134](?:[-_]|$)|thinking|reasoner)/i;

export function isReasoningModelName(model: string): boolean {
  return REASONING_MODEL_PATTERN.test(model.trim());
}

export function selectUnindexedEntries(
  pool: readonly JournalEntry[],
  memories: Readonly<Record<string, AiMemoryRecord>>,
  scope: AiIndexScope,
  now = new Date(),
  customRange?: AiIndexCustomRange,
): JournalEntry[] {
  const today = todayLocal(now);
  const unindexed = pool
    .filter((entry) => {
      const existing = memories[entry.path];
      if (existing && existing.mtime === entry.mtime) return false;
      if (scope === "lastYear") {
        const ageDays = daysBetweenDates(today, entry.date);
        if (ageDays > 365) return false;
      } else if (scope === "custom" && customRange) {
        if (entry.date < customRange.start || entry.date > customRange.end) return false;
      }
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  if (scope === "batch50") return unindexed.slice(0, 50);
  return unindexed;
}

export function estimateRemainingSeconds(
  processedItems: number,
  totalItems: number,
  elapsedMs: number,
  fallbackSecondsPerItem = 2.5,
): number {
  const remaining = Math.max(0, totalItems - processedItems);
  if (remaining === 0) return 0;
  if (processedItems <= 0 || elapsedMs <= 0) {
    return Math.ceil(remaining * fallbackSecondsPerItem);
  }
  const msPerItem = elapsedMs / processedItems;
  return Math.max(1, Math.ceil((remaining * msPerItem) / 1000));
}

function cleanSnippet(body: string, maxChars: number): string {
  const plain = plainJournalText(body);
  return plain.length <= maxChars ? plain : `${plain.slice(0, maxChars).trimEnd()}…`;
}

export function buildAiMemoryBatchMessages(
  batch: readonly JournalEntry[],
  locale: AppLocale,
): AiChatMessages {
  const template = aiMemoryBatchPromptTemplate(locale);
  const lines = batch.map((entry) => {
    const mood = displayMoodLabel([], entry.frontmatter.mood_id, entry.frontmatter.mood_label, locale) || "-";
    return `- [${entry.date}] (mood: ${mood}): ${cleanSnippet(entry.body, 480)}`;
  });
  return {
    system: template.system,
    user: [template.userIntro, ...lines, "", template.instructions].join("\n"),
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

export function parseAiMemoryBatchResponse(
  rawText: string,
  batch: readonly JournalEntry[],
  nowIso: string,
): AiMemoryRecord[] {
  const jsonText = extractJsonObject(rawText);
  if (!jsonText) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawItems = (parsed as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) return [];

  const byDate = new Map(batch.map((entry) => [entry.date, entry]));
  const seen = new Set<string>();
  const records: AiMemoryRecord[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const date = typeof rec.date === "string" ? rec.date.trim() : "";
    const entry = byDate.get(date);
    if (!entry || seen.has(entry.path)) continue;
    const themes = Array.isArray(rec.themes)
      ? rec.themes
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 24))
          .slice(0, 4)
      : [];
    const emotion = typeof rec.emotion === "string" ? rec.emotion.trim().slice(0, 24) : "";
    const gist = typeof rec.gist === "string" ? rec.gist.trim().slice(0, 90) : "";
    const bestQuote = typeof rec.bestQuote === "string" ? rec.bestQuote.trim().slice(0, 140) : "";
    if (themes.length === 0 && !gist) continue;
    seen.add(entry.path);
    records.push({
      path: entry.path,
      date: entry.date,
      mtime: entry.mtime,
      themes,
      emotion,
      gist,
      bestQuote,
      indexedAt: nowIso,
    });
  }
  return records;
}

function normalizeTheme(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Zero-latency local semantic matching across pre-indexed AI Memory Cards.
 * Runs in < 5ms for 1,000+ entries without any network call.
 */
export function rankMemoryMatches(
  base: JournalEntry,
  baseMemory: AiMemoryRecord | undefined,
  pool: readonly JournalEntry[],
  memories: Readonly<Record<string, AiMemoryRecord>>,
  maxResults = 6,
): MemoryEchoCandidate[] {
  const baseTextForTokens = baseMemory
    ? `${baseMemory.themes.join(" ")} ${baseMemory.emotion} ${baseMemory.gist} ${base.body}`
    : base.body;
  const baseTokens = tokenizeDocument(baseTextForTokens).termFrequencies;
  if (baseTokens.size === 0 && (!baseMemory || baseMemory.themes.length === 0)) return [];

  const baseThemes = new Set((baseMemory?.themes ?? []).map(normalizeTheme));
  const baseEmotion = baseMemory?.emotion ? normalizeTheme(baseMemory.emotion) : "";
  const results: MemoryEchoCandidate[] = [];

  for (const entry of pool) {
    if (entry.path === base.path || daysBetweenDates(base.date, entry.date) < 2) continue;
    const memory = memories[entry.path];
    if (!memory || memory.skipped) continue;

    const sharedThemes: string[] = [];
    let score = 0;

    for (const theme of memory.themes) {
      const normalized = normalizeTheme(theme);
      if (baseThemes.has(normalized)) {
        sharedThemes.push(theme);
        score += 5;
        continue;
      }
      const themeTokens = tokenizeDocument(theme).termFrequencies;
      let overlap = 0;
      for (const token of themeTokens.keys()) {
        if (baseTokens.has(token)) overlap += 1;
      }
      if (overlap > 0 && themeTokens.size > 0 && overlap / themeTokens.size >= 0.5) {
        sharedThemes.push(theme);
        score += 3;
      }
    }

    const sameEmotion = Boolean(
      baseEmotion && memory.emotion && normalizeTheme(memory.emotion) === baseEmotion,
    );
    if (sameEmotion) score += 2;

    const gistTokens = tokenizeDocument(`${memory.themes.join(" ")} ${memory.gist}`).termFrequencies;
    let gistOverlap = 0;
    for (const token of gistTokens.keys()) {
      if (baseTokens.has(token)) gistOverlap += 1;
    }
    if (gistOverlap >= 2) score += Math.min(4, gistOverlap * 0.9);

    if (score >= 3 && (sharedThemes.length > 0 || gistOverlap >= 2)) {
      results.push({
        entry,
        memory,
        score,
        sharedThemes: [...new Set(sharedThemes)].slice(0, 3),
        sameEmotion,
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || b.entry.date.localeCompare(a.entry.date))
    .slice(0, maxResults);
}
