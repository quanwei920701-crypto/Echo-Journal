import { parseLocalDate } from "./date";
import type { JournalEntry, LocalDate, MoodId } from "./models";

export type EchoKind = "mood" | "anniversary" | "super";

export type EchoReason =
  | { readonly kind: "same-mood"; readonly moodId: MoodId }
  | { readonly kind: "anniversary"; readonly yearsDelta: number }
  | { readonly kind: "shared-tags"; readonly tags: string[] }
  | { readonly kind: "direct-link" }
  | { readonly kind: "shared-terms"; readonly terms: string[] }
  | { readonly kind: "ai-memory"; readonly themes: string[] }
  | { readonly kind: "ai-semantic" };

export interface EchoMatch {
  readonly entry: JournalEntry;
  readonly daysDelta: number;
  readonly reasons: EchoReason[];
  readonly highlightTerms: string[];
  readonly score: number;
  readonly aiCue?: string;
  readonly aiQuote?: string;
  readonly followups?: JournalEntry[];
}

const MS_PER_DAY = 86_400_000;

/**
 * Positive when candidate is earlier than base ("N days ago");
 * negative when candidate is later than base ("N days later", possible in Past Echoes).
 */
export function daysBetweenDates(baseDate: LocalDate, candidateDate: LocalDate): number {
  const base = parseLocalDate(baseDate);
  const candidate = parseLocalDate(candidateDate);
  const baseUtc = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate());
  const candUtc = Date.UTC(candidate.getFullYear(), candidate.getMonth(), candidate.getDate());
  return Math.round((baseUtc - candUtc) / MS_PER_DAY);
}

/**
 * Returns chronological follow-up entries written within (targetDate, targetDate + windowDays]
 * for the "What happened in the next 7 days" rearview mirror.
 */
export function findFollowupEntries(
  targetDate: LocalDate,
  pool: readonly JournalEntry[],
  options: { windowDays?: number; maxCount?: number; excludeDate?: LocalDate } = {},
): JournalEntry[] {
  const windowDays = options.windowDays ?? 7;
  const maxCount = options.maxCount ?? 3;
  const matches: JournalEntry[] = [];
  for (const entry of pool) {
    if (options.excludeDate && entry.date === options.excludeDate) continue;
    const delta = daysBetweenDates(entry.date, targetDate);
    if (delta >= 1 && delta <= windowDays) {
      matches.push(entry);
    }
  }
  return matches
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, maxCount);
}

export function echoMatches(kind: EchoKind, base: JournalEntry, candidate: JournalEntry): boolean {
  if (candidate.path === base.path || candidate.date === base.date) return false;
  if (kind === "mood") {
    if (candidate.source === "external" || base.source === "external") return false;
    return Boolean(base.frontmatter.mood_id && candidate.frontmatter.mood_id === base.frontmatter.mood_id);
  }
  if (kind === "anniversary") return base.date.slice(5) === candidate.date.slice(5) && base.date.slice(0, 4) !== candidate.date.slice(0, 4);
  const sharedTag = base.tags.some((tag) => candidate.tags.includes(tag));
  const linked = base.links.includes(candidate.path) || candidate.links.includes(base.path);
  return sharedTag || linked;
}

export function findEchoes(kind: EchoKind, base: JournalEntry, entries: JournalEntry[]): JournalEntry[] {
  return entries.filter((entry) => echoMatches(kind, base, entry)).sort((a, b) => b.date.localeCompare(a.date));
}
