import { isLocalDate } from "./date";
import type { LocalDate } from "./models";

export type DateSourceRank = 1 | 2 | 3 | 4;

export interface ExtractedHistoricalDate {
  readonly date: LocalDate;
  readonly sourceRank: DateSourceRank;
}

export interface HistoricalDateCandidate {
  readonly path: string;
  readonly basename: string;
  readonly date: LocalDate;
  readonly sourceRank: DateSourceRank;
  readonly size: number;
}

export interface HistoricalDateDuplicate {
  readonly date: LocalDate;
  readonly skippedPath: string;
  readonly winnerPath: string;
}

const ENGLISH_MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const FRONTMATTER_DATE_KEYS = ["journal_date", "diary_date", "date", "created_at", "created"] as const;

// Trailing separator after a leading date token in a note title.
const TITLE_SEP = "[\\s\\-_:\\u3001\\u00b7\\u2013\\u2014|,\\uff5c(\\uff08\\[\\u3010]";
const LEADING_COMPACT_RE = new RegExp(`^(\\d{4})(\\d{2})(\\d{2})(?=${TITLE_SEP})`);
const LEADING_EN_MDY_RE = new RegExp(`^([A-Za-z]{3,9})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?=${TITLE_SEP})`);
const LEADING_EN_DMY_RE = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+([A-Za-z]{3,9})\\.?,?\\s+(\\d{4})(?=${TITLE_SEP})`);
const LEADING_EN_YMD_RE = new RegExp(`^(\\d{4})[\\s-]+([A-Za-z]{3,9})\\.?[\\s-]+(\\d{1,2})(?:st|nd|rd|th)?(?=${TITLE_SEP})`);
const PATH_DAY_RE = new RegExp(`^(\\d{1,2})(?:[\\u65e5\\u53f7])?(?:$|${TITLE_SEP})`);
const PATH_MD_DASH_RE = new RegExp(`^(\\d{1,2})[-._](\\d{1,2})(?:$|${TITLE_SEP})`);
const PATH_MD_ZH_RE = new RegExp(`^(\\d{1,2})\\u6708(\\d{1,2})[\\u65e5\\u53f7]?(?:$|${TITLE_SEP})`);

export function toValidLocalDate(year: number, month: number, day: number): LocalDate | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isLocalDate(candidate) ? candidate : null;
}

function parseEnglishMonthDate(raw: string): LocalDate | null {
  const trimmed = raw.trim();
  let match = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(trimmed);
  if (match) {
    const month = ENGLISH_MONTHS[match[1]!.toLowerCase()];
    return month ? toValidLocalDate(Number(match[3]), month, Number(match[2])) : null;
  }
  match = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(trimmed);
  if (match) {
    const month = ENGLISH_MONTHS[match[2]!.toLowerCase()];
    return month ? toValidLocalDate(Number(match[3]), month, Number(match[1])) : null;
  }
  match = /^(\d{4})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?$/.exec(trimmed);
  if (match) {
    const month = ENGLISH_MONTHS[match[2]!.toLowerCase()];
    return month ? toValidLocalDate(Number(match[1]), month, Number(match[3])) : null;
  }
  return null;
}

function matchExactBasenameDate(basename: string): LocalDate | null {
  const trimmed = basename.trim();
  if (!trimmed) return null;

  let match = /^(\d{4})[-._](\d{1,2})[-._](\d{1,2})$/.exec(trimmed);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})[\u65e5\u53f7]?$/.exec(trimmed);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  return parseEnglishMonthDate(trimmed);
}

function matchBasenameWithTitleDate(basename: string): LocalDate | null {
  const trimmed = basename.trim();
  if (!trimmed) return null;

  const found = new Set<LocalDate>();
  const record = (date: LocalDate | null): void => {
    if (date) found.add(date);
  };

  // Scan unambiguous delimited numeric dates (YYYY-MM-DD / YYYY.M.D / YYYY_MM_DD) not adjacent to extra digits.
  const delimitedRe = /(?<!\d)(\d{4})[-._](\d{1,2})[-._](\d{1,2})(?!\d)/g;
  for (const m of trimmed.matchAll(delimitedRe)) {
    record(toValidLocalDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }

  // Scan Chinese explicit dates (CJK year/month/day markers).
  const chineseRe = /(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})[\u65e5\u53f7]?/g;
  for (const m of trimmed.matchAll(chineseRe)) {
    record(toValidLocalDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }

  // Scan leading compact 8-digit date followed by a non-digit title separator.
  const compactMatch = LEADING_COMPACT_RE.exec(trimmed);
  if (compactMatch) {
    record(toValidLocalDate(Number(compactMatch[1]), Number(compactMatch[2]), Number(compactMatch[3])));
  }

  // Scan leading English month dates followed by a title separator.
  for (const re of [LEADING_EN_MDY_RE, LEADING_EN_DMY_RE, LEADING_EN_YMD_RE]) {
    const enMatch = re.exec(trimmed);
    if (enMatch) {
      record(parseEnglishMonthDate(enMatch[0]));
    }
  }

  // Range notes (e.g. "2026-01-01 to 2026-01-07 weekly review") contain multiple distinct dates: skip.
  if (found.size !== 1) return null;
  return [...found][0]!;
}

function matchFolderPathDate(relativePath: string): LocalDate | null {
  const normalized = relativePath.trim().replaceAll("\\", "/").replace(/\.md$/i, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length < 2) return null;

  if (segments.length >= 3) {
    const ySeg = segments[segments.length - 3]!;
    const mSeg = segments[segments.length - 2]!;
    const dSeg = segments[segments.length - 1]!;
    const yMatch = /^(\d{4})\u5e74?$/.exec(ySeg);
    const mMatch = /^(\d{1,2})(?:$|\u6708|[\s\-_])/.exec(mSeg);
    const dMatch = PATH_DAY_RE.exec(dSeg);
    if (yMatch && mMatch && dMatch) {
      const valid = toValidLocalDate(Number(yMatch[1]), Number(mMatch[1]), Number(dMatch[1]));
      if (valid) return valid;
    }
  }

  const ySeg = segments[segments.length - 2]!;
  const mdSeg = segments[segments.length - 1]!;
  const yMatch = /^(\d{4})\u5e74?$/.exec(ySeg);
  if (yMatch) {
    const dashMatch = PATH_MD_DASH_RE.exec(mdSeg);
    if (dashMatch) {
      const valid = toValidLocalDate(Number(yMatch[1]), Number(dashMatch[1]), Number(dashMatch[2]));
      if (valid) return valid;
    }
    const zhMatch = PATH_MD_ZH_RE.exec(mdSeg);
    if (zhMatch) {
      const valid = toValidLocalDate(Number(yMatch[1]), Number(zhMatch[1]), Number(zhMatch[2]));
      if (valid) return valid;
    }
  }

  return null;
}

function parseFrontmatterDateValue(value: unknown): LocalDate | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const isUtcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0 && value.getUTCSeconds() === 0;
    const year = isUtcMidnight ? value.getUTCFullYear() : value.getFullYear();
    const month = (isUtcMidnight ? value.getUTCMonth() : value.getMonth()) + 1;
    const day = isUtcMidnight ? value.getUTCDate() : value.getDate();
    return toValidLocalDate(year, month, day);
  }
  if (typeof value !== "string") return null;
  let cleaned = value.trim();
  if ((cleaned.startsWith("\"") && cleaned.endsWith("\"")) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith("[[") && cleaned.endsWith("]]")) {
    cleaned = cleaned.slice(2, -2).trim();
  }
  if (!cleaned) return null;

  let match = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:$|[T\s])/.exec(cleaned);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{4})(\d{2})(\d{2})$/.exec(cleaned);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = /^(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})[\u65e5\u53f7]?(?:$|\s)/.exec(cleaned);
  if (match) return toValidLocalDate(Number(match[1]), Number(match[2]), Number(match[3]));

  return parseEnglishMonthDate(cleaned);
}

function matchFrontmatterDate(frontmatter: Record<string, unknown> | undefined): LocalDate | null {
  if (!frontmatter) return null;
  for (const key of FRONTMATTER_DATE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(frontmatter, key)) continue;
    const parsed = parseFrontmatterDateValue(frontmatter[key]);
    if (parsed) return parsed;
  }
  return null;
}

export function extractHistoricalDate(
  relativePath: string,
  basename: string,
  frontmatter?: Record<string, unknown>,
): ExtractedHistoricalDate | null {
  const exact = matchExactBasenameDate(basename);
  if (exact) return { date: exact, sourceRank: 1 };

  const withTitle = matchBasenameWithTitleDate(basename);
  if (withTitle) return { date: withTitle, sourceRank: 2 };

  const fromPath = matchFolderPathDate(relativePath);
  if (fromPath) return { date: fromPath, sourceRank: 3 };

  const fromFrontmatter = matchFrontmatterDate(frontmatter);
  if (fromFrontmatter) return { date: fromFrontmatter, sourceRank: 4 };

  return null;
}

export function selectHistoricalDateWinners<T extends HistoricalDateCandidate>(
  candidates: readonly T[],
): { winners: T[]; duplicates: HistoricalDateDuplicate[] } {
  const byDate = new Map<LocalDate, T[]>();
  for (const candidate of candidates) {
    const group = byDate.get(candidate.date) ?? [];
    group.push(candidate);
    byDate.set(candidate.date, group);
  }

  const winners: T[] = [];
  const duplicates: HistoricalDateDuplicate[] = [];
  for (const [date, group] of byDate.entries()) {
    const sorted = [...group].sort((left, right) => {
      if (left.sourceRank !== right.sourceRank) return left.sourceRank - right.sourceRank;
      if (left.size !== right.size) return right.size - left.size;
      return left.path.localeCompare(right.path);
    });
    const winner = sorted[0]!;
    winners.push(winner);
    for (let index = 1; index < sorted.length; index += 1) {
      duplicates.push({
        date,
        skippedPath: sorted[index]!.path,
        winnerPath: winner.path,
      });
    }
  }

  winners.sort((a, b) => b.date.localeCompare(a.date));
  duplicates.sort((a, b) => b.date.localeCompare(a.date) || a.skippedPath.localeCompare(b.skippedPath));
  return { winners, duplicates };
}
