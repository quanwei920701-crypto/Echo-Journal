import {
  daysBetweenDates,
  findFollowupEntries,
  isPastEchoDate,
  selectNonAdjacentEchoes,
  type EchoKind,
  type EchoMatch,
  type EchoReason,
} from "../domain/echo";
import type { EchoJournalSettings, JournalEntry } from "../domain/models";
import {
  rankSimilarDocuments,
  tokenizeDocument,
  type TokenizedDocument,
} from "../domain/text-similarity";
import type { AiEchoService } from "./ai-echo-service";
import type { JournalService } from "./journal-service";

export type { EchoKind, EchoMatch, EchoReason };

export interface CuratedEchoResult {
  readonly anniversaries: EchoMatch[];
  readonly resonances: EchoMatch[];
  readonly engine: "ai" | "memory" | "offline";
  readonly fromCache?: boolean;
  readonly needsAiRefinement?: boolean;
  readonly aiError?: string;
}

export class EchoService {
  private readonly tokenCache = new Map<string, { mtime: number; doc: TokenizedDocument }>();

  constructor(
    private readonly journals: JournalService,
    private readonly getSettings: () => EchoJournalSettings,
    private readonly aiEchoes?: AiEchoService,
  ) {}

  async find(base: JournalEntry, kind: EchoKind): Promise<JournalEntry[]> {
    return (await this.findDetailed(base, kind)).map((match) => match.entry);
  }

  async findDetailed(base: JournalEntry, kind: EchoKind): Promise<EchoMatch[]> {
    const settings = this.getSettings();
    if (kind === "anniversary" && !settings.anniversaryEchoEnabled) return [];
    if (kind === "super" && !settings.superEchoEnabled) return [];
    const pool = typeof this.journals.listEchoEntries === "function"
      ? await this.journals.listEchoEntries()
      : await this.journals.listEntries();

    if (kind === "mood") return this.findMoodMatches(base, pool);
    if (kind === "anniversary") return this.findAnniversaryMatches(base, pool);
    return this.findSuperMatches(base, pool);
  }

  private async attachFollowups(
    baseDate: string,
    pool: readonly JournalEntry[],
    items: EchoMatch[],
  ): Promise<EchoMatch[]> {
    return Promise.all(items.map(async (match) => {
      const rawFollowups = findFollowupEntries(match.entry.date, pool, {
        windowDays: 7,
        maxCount: 3,
        excludeDate: baseDate,
        beforeDate: baseDate,
      });
      const followups = rawFollowups.length > 0 && typeof this.journals.hydrateBodies === "function"
        ? await this.journals.hydrateBodies(rawFollowups)
        : rawFollowups;
      const hydratedEntry = match.entry.body || typeof this.journals.hydrateBodies !== "function"
        ? match.entry
        : (await this.journals.hydrateBodies([match.entry]))[0] ?? match.entry;
      return { ...match, entry: hydratedEntry, followups };
    }));
  }

  private buildAiMatchesFromParsed(
    hydratedBase: JournalEntry,
    pool: readonly JournalEntry[],
    anniversaryDates: ReadonlySet<string>,
    parsed: ReadonlyArray<{ readonly date: string; readonly quote: string; readonly cue: string }>,
  ): EchoMatch[] {
    const byDate = new Map(pool.map((item) => [item.date, item]));
    const candidates: EchoMatch[] = [];
    for (const item of parsed) {
      const matchedEntry = byDate.get(item.date);
      if (
        !matchedEntry
        || matchedEntry.path === hydratedBase.path
        || !isPastEchoDate(hydratedBase.date, matchedEntry.date)
        || anniversaryDates.has(item.date)
      ) {
        continue;
      }
      const reasons: EchoReason[] = [{ kind: "ai-semantic" }];
      if (
        hydratedBase.source !== "external"
        && matchedEntry.source !== "external"
        && hydratedBase.frontmatter.mood_id
        && matchedEntry.frontmatter.mood_id === hydratedBase.frontmatter.mood_id
      ) {
        reasons.push({ kind: "same-mood", moodId: hydratedBase.frontmatter.mood_id });
      }
      candidates.push({
        entry: matchedEntry,
        daysDelta: daysBetweenDates(hydratedBase.date, matchedEntry.date),
        reasons,
        highlightTerms: [],
        score: 100 - candidates.length,
        aiCue: item.cue || undefined,
        aiQuote: item.quote || undefined,
      });
    }
    return selectNonAdjacentEchoes(candidates, (match) => match.entry.date, hydratedBase.date, 3);
  }

  /**
   * Instant zero-network curated echo pass (< 20ms):
   * 1. Returns persistent cached AI results immediately when available (0ms open).
   * 2. Otherwise returns anniversaries + instant pre-indexed Memory Card matches (or tightened offline matches)
   *    and sets `needsAiRefinement: true` when live AI can further refine cues in the background.
   */
  private isAiEchoActive(): boolean {
    if (!this.aiEchoes) return false;
    const maybeEchoEnabled = (this.aiEchoes as { isEchoEnabled?: () => boolean }).isEchoEnabled;
    if (typeof maybeEchoEnabled === "function") {
      return maybeEchoEnabled.call(this.aiEchoes);
    }
    return this.aiEchoes.isConfigured();
  }

  async findInstantCurated(base: JournalEntry): Promise<CuratedEchoResult> {
    const settings = this.getSettings();
    const pool = typeof this.journals.listEchoEntries === "function"
      ? await this.journals.listEchoEntries()
      : await this.journals.listEntries();

    const anniversariesRaw = settings.anniversaryEchoEnabled
      ? this.findAnniversaryMatches(base, pool)
      : [];
    const anniversaryDates = new Set(anniversariesRaw.map((item) => item.entry.date));

    const hydratedBase = base.body || typeof this.journals.hydrateBodies !== "function"
      ? base
      : (await this.journals.hydrateBodies([base]))[0] ?? base;

    if (!settings.superEchoEnabled) {
      const anniversaries = await this.attachFollowups(hydratedBase.date, pool, anniversariesRaw);
      return { anniversaries, resonances: [], engine: "offline", fromCache: false, needsAiRefinement: false };
    }

    const aiActive = this.isAiEchoActive();
    if (aiActive && this.aiEchoes && typeof this.aiEchoes.getCachedSemanticMatches === "function") {
      const cached = await this.aiEchoes.getCachedSemanticMatches(hydratedBase, pool);
      if (cached !== null) {
        const aiMatches = this.buildAiMatchesFromParsed(hydratedBase, pool, anniversaryDates, cached);
        const [anniversaries, resonances] = await Promise.all([
          this.attachFollowups(hydratedBase.date, pool, anniversariesRaw),
          this.attachFollowups(hydratedBase.date, pool, aiMatches),
        ]);
        return { anniversaries, resonances, engine: "ai", fromCache: true, needsAiRefinement: false };
      }
    }

    let engine: "memory" | "offline" = "offline";
    let resonancesRaw: EchoMatch[] = [];

    if (aiActive && this.aiEchoes && typeof this.aiEchoes.getInstantMemoryMatches === "function") {
      const memMatches = await this.aiEchoes.getInstantMemoryMatches(hydratedBase, pool);
      const filteredMem = memMatches.filter((item) => !anniversaryDates.has(item.entry.date));
      if (filteredMem.length > 0) {
        engine = "memory";
        resonancesRaw = filteredMem.map((item) => {
          const reasons: EchoReason[] = [{
            kind: "ai-memory",
            themes: item.sharedThemes.length > 0 ? item.sharedThemes : item.memory.themes.slice(0, 2),
          }];
          if (
            hydratedBase.source !== "external"
            && item.entry.source !== "external"
            && hydratedBase.frontmatter.mood_id
            && item.entry.frontmatter.mood_id === hydratedBase.frontmatter.mood_id
          ) {
            reasons.push({ kind: "same-mood", moodId: hydratedBase.frontmatter.mood_id });
          }
          return {
            entry: item.entry,
            daysDelta: daysBetweenDates(hydratedBase.date, item.entry.date),
            reasons,
            highlightTerms: item.sharedThemes,
            score: item.score,
            aiQuote: item.memory.bestQuote || undefined,
          };
        });
      }
    }

    if (resonancesRaw.length === 0) {
      const offlineMatches = await this.findSuperMatches(hydratedBase, pool);
      const nonAnniversary = offlineMatches.filter((item) => !anniversaryDates.has(item.entry.date));
      resonancesRaw = selectNonAdjacentEchoes(nonAnniversary, (item) => item.entry.date, hydratedBase.date, 6);
    }

    const [anniversaries, resonances] = await Promise.all([
      this.attachFollowups(hydratedBase.date, pool, anniversariesRaw),
      this.attachFollowups(hydratedBase.date, pool, resonancesRaw),
    ]);

    return {
      anniversaries,
      resonances,
      engine,
      fromCache: false,
      needsAiRefinement: aiActive,
    };
  }

  async findCurated(
    base: JournalEntry,
    options: { forceAiRefresh?: boolean } = {},
  ): Promise<CuratedEchoResult> {
    const settings = this.getSettings();
    const pool = typeof this.journals.listEchoEntries === "function"
      ? await this.journals.listEchoEntries()
      : await this.journals.listEntries();

    const anniversariesRaw = settings.anniversaryEchoEnabled
      ? this.findAnniversaryMatches(base, pool)
      : [];
    const anniversaryDates = new Set(anniversariesRaw.map((item) => item.entry.date));

    let resonancesRaw: EchoMatch[] = [];
    let engine: "ai" | "memory" | "offline" = "offline";
    let fromCache = false;
    let aiError: string | undefined;

    if (settings.superEchoEnabled) {
      const hydratedPool = typeof this.journals.hydrateBodies === "function"
        ? await this.journals.hydrateBodies(pool)
        : pool;
      const hydratedBase = hydratedPool.find((item) => item.path === base.path)
        ?? (base.body || typeof this.journals.hydrateBodies !== "function"
          ? base
          : (await this.journals.hydrateBodies([base]))[0] ?? base);

      if (this.isAiEchoActive() && this.aiEchoes) {
        const aiResult = await this.aiEchoes.findSemanticMatches(hydratedBase, hydratedPool, {
          forceRefresh: options.forceAiRefresh,
        });
        if (aiResult.status === "ok") {
          engine = "ai";
          fromCache = aiResult.fromCache === true;
          resonancesRaw = this.buildAiMatchesFromParsed(hydratedBase, hydratedPool, anniversaryDates, aiResult.matches);
        } else if (aiResult.status === "error") {
          aiError = aiResult.error;
        }
      }

      if (engine !== "ai") {
        const instant = await this.findInstantCurated(hydratedBase);
        engine = instant.engine === "ai" ? "offline" : instant.engine;
        resonancesRaw = instant.resonances;
      }
    }

    const [anniversaries, resonances] = await Promise.all([
      this.attachFollowups(base.date, pool, anniversariesRaw),
      this.attachFollowups(base.date, pool, resonancesRaw),
    ]);

    return { anniversaries, resonances, engine, fromCache, needsAiRefinement: false, aiError };
  }

  private findMoodMatches(base: JournalEntry, pool: JournalEntry[]): EchoMatch[] {
    if (base.source === "external" || !base.frontmatter.mood_id) return [];
    const baseMood = base.frontmatter.mood_id;
    const baseTags = new Set(base.tags);
    const matches: EchoMatch[] = [];

    for (const entry of pool) {
      if (entry.path === base.path || !isPastEchoDate(base.date, entry.date)) continue;
      if (entry.source === "external" || entry.frontmatter.mood_id !== baseMood) continue;
      const sharedTags = entry.tags.filter((tag) => baseTags.has(tag));
      const reasons: EchoReason[] = [{ kind: "same-mood", moodId: baseMood }];
      if (sharedTags.length > 0) reasons.push({ kind: "shared-tags", tags: sharedTags.slice(0, 2) });
      matches.push({
        entry,
        daysDelta: daysBetweenDates(base.date, entry.date),
        reasons,
        highlightTerms: sharedTags,
        score: 1,
      });
    }
    return matches.sort((a, b) => b.entry.date.localeCompare(a.entry.date));
  }

  private findAnniversaryMatches(base: JournalEntry, pool: JournalEntry[]): EchoMatch[] {
    const baseMonthDay = base.date.slice(5);
    const baseYear = Number(base.date.slice(0, 4));
    const matches: EchoMatch[] = [];

    for (const entry of pool) {
      if (entry.path === base.path || !isPastEchoDate(base.date, entry.date)) continue;
      if (entry.date.slice(5) !== baseMonthDay) continue;
      const candYear = Number(entry.date.slice(0, 4));
      if (candYear >= baseYear) continue;
      const reasons: EchoReason[] = [{ kind: "anniversary", yearsDelta: baseYear - candYear }];
      if (
        base.source !== "external"
        && entry.source !== "external"
        && base.frontmatter.mood_id
        && entry.frontmatter.mood_id === base.frontmatter.mood_id
      ) {
        reasons.push({ kind: "same-mood", moodId: base.frontmatter.mood_id });
      }
      matches.push({
        entry,
        daysDelta: daysBetweenDates(base.date, entry.date),
        reasons,
        highlightTerms: [],
        score: 1,
      });
    }
    return matches.sort((a, b) => b.entry.date.localeCompare(a.entry.date));
  }

  private async findSuperMatches(base: JournalEntry, pool: JournalEntry[]): Promise<EchoMatch[]> {
    const hydratedPool = typeof this.journals.hydrateBodies === "function"
      ? await this.journals.hydrateBodies(pool)
      : pool;
    const hydratedBase = hydratedPool.find((item) => item.path === base.path)
      ?? (base.body || typeof this.journals.hydrateBodies !== "function"
        ? base
        : (await this.journals.hydrateBodies([base]))[0] ?? base);

    const corpus = hydratedPool.map((item) => ({
      id: item.path,
      doc: this.getTokenized(item),
    }));
    const baseDoc = this.getTokenized(hydratedBase);
    const textMatches = new Map(
      rankSimilarDocuments(hydratedBase.path, baseDoc, corpus).map((match) => [match.id, match]),
    );

    const baseTags = new Set(hydratedBase.tags);
    const matches: EchoMatch[] = [];

    for (const entry of hydratedPool) {
      if (entry.path === hydratedBase.path || !isPastEchoDate(hydratedBase.date, entry.date)) continue;
      const sharedTags = entry.tags.filter((tag) => baseTags.has(tag));
      const directlyLinked = hydratedBase.links.includes(entry.path) || entry.links.includes(hydratedBase.path);
      const textMatch = textMatches.get(entry.path);
      if (!directlyLinked && sharedTags.length === 0 && !textMatch) continue;

      const reasons: EchoReason[] = [];
      if (directlyLinked) reasons.push({ kind: "direct-link" });
      if (sharedTags.length > 0) reasons.push({ kind: "shared-tags", tags: sharedTags.slice(0, 3) });
      if (textMatch && textMatch.sharedTerms.length > 0) {
        reasons.push({ kind: "shared-terms", terms: textMatch.sharedTerms });
      }
      if (
        hydratedBase.source !== "external"
        && entry.source !== "external"
        && hydratedBase.frontmatter.mood_id
        && entry.frontmatter.mood_id === hydratedBase.frontmatter.mood_id
      ) {
        reasons.push({ kind: "same-mood", moodId: hydratedBase.frontmatter.mood_id });
      }

      const score = (directlyLinked ? 10 : 0) + sharedTags.length * 4 + (textMatch?.score ?? 0);
      const highlightTerms = [...(textMatch?.sharedTerms ?? []), ...sharedTags];

      matches.push({
        entry,
        daysDelta: daysBetweenDates(hydratedBase.date, entry.date),
        reasons,
        highlightTerms,
        score,
      });
    }

    return matches.sort((a, b) => b.score - a.score || b.entry.date.localeCompare(a.entry.date));
  }

  private getTokenized(entry: JournalEntry): TokenizedDocument {
    const cached = this.tokenCache.get(entry.path);
    if (cached && cached.mtime === entry.mtime) return cached.doc;
    const doc = tokenizeDocument(entry.body);
    this.tokenCache.set(entry.path, { mtime: entry.mtime, doc });
    return doc;
  }
}
