import { EN_STOPWORDS, ZH_STOP_CHARS, ZH_STOPWORDS } from "../i18n/stopwords";

export interface TokenizedDocument {
  readonly plainText: string;
  readonly termFrequencies: ReadonlyMap<string, number>;
  readonly length: number;
}

export interface SimilarDocumentMatch {
  readonly id: string;
  readonly score: number;
  readonly sharedTerms: string[];
}

export interface SnippetSegment {
  readonly text: string;
  readonly highlight: boolean;
}

const CODE_FENCE = /```[\s\S]*?```/g;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;
const IMAGE_LINK = /!\[[^\]]*\]\([^)]*\)/g;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)]*\)/g;
const WIKI_LINK = /\[\[([^\]|]+)\|([^\]]+)\]\]|\[\[([^\]]+)\]\]/g;
const URL_PATTERN = /https?:\/\/\S+/gi;
const INLINE_CODE = /`([^`]*)`/g;
const INLINE_TAG = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;
const HTML_TAG = /<[^>]+>/g;
const LATIN_WORD = /[a-z0-9][a-z0-9'-]{1,}/gi;
const HAN_RUN = /\p{Script=Han}+/gu;

export function plainJournalText(markdown: string): string {
  return markdown
    .replace(FRONTMATTER, " ")
    .replace(CODE_FENCE, " ")
    .replace(IMAGE_LINK, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(WIKI_LINK, (_match, _target, alias: string | undefined, plain: string | undefined) => alias ?? plain ?? "")
    .replace(URL_PATTERN, " ")
    .replace(INLINE_CODE, "$1")
    .replace(INLINE_TAG, "$1$2")
    .replace(HTML_TAG, " ")
    .replace(/[#>*_~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitHanChunks(run: string): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const ch of run) {
    if (ZH_STOP_CHARS.has(ch)) {
      if (current.length >= 2) chunks.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.length >= 2) chunks.push(current);
  return chunks;
}

export function tokenizePlainText(plainText: string): string[] {
  const tokens: string[] = [];

  for (const match of plainText.matchAll(LATIN_WORD)) {
    const cleaned = match[0].toLowerCase().replace(/^['-]+|['-]+$/g, "");
    if (cleaned.length < 3 || /^[\d'-]+$/.test(cleaned) || EN_STOPWORDS.has(cleaned)) continue;
    tokens.push(cleaned);
  }

  for (const match of plainText.matchAll(HAN_RUN)) {
    for (const chunk of splitHanChunks(match[0])) {
      if (chunk.length === 2) {
        if (!ZH_STOPWORDS.has(chunk)) tokens.push(chunk);
        continue;
      }
      for (let i = 0; i <= chunk.length - 2; i += 1) {
        const bigram = chunk.slice(i, i + 2);
        if (!ZH_STOPWORDS.has(bigram)) tokens.push(bigram);
      }
    }
  }

  return tokens;
}

export function tokenizeDocument(markdown: string): TokenizedDocument {
  const plainText = plainJournalText(markdown);
  const tokens = tokenizePlainText(plainText);
  const termFrequencies = new Map<string, number>();
  for (const token of tokens) {
    termFrequencies.set(token, (termFrequencies.get(token) ?? 0) + 1);
  }
  return { plainText, termFrequencies, length: tokens.length };
}

function isHanToken(token: string): boolean {
  return /^\p{Script=Han}+$/u.test(token);
}

/**
 * Merges overlapping CJK bigrams into longer contiguous phrases when the merged
 * phrase literally appears in both documents, yielding clean human-readable terms
 * for explainable echo badges and snippet highlights.
 */
function mergeDisplayTerms(
  rankedTerms: Array<{ term: string; weight: number }>,
  basePlain: string,
  candidatePlain: string,
  maxTerms: number,
): string[] {
  const hanSet = new Set(rankedTerms.filter((item) => isHanToken(item.term)).map((item) => item.term));
  const mergedPhrases: Array<{ term: string; weight: number }> = [];
  const consumedHan = new Set<string>();

  if (hanSet.size > 0) {
    const weightByTerm = new Map(rankedTerms.map((item) => [item.term, item.weight]));
    // Expand contiguous matched bigrams in basePlain and confirm they also appear in candidatePlain
    for (const match of basePlain.matchAll(HAN_RUN)) {
      for (const chunk of splitHanChunks(match[0])) {
        if (chunk.length < 2) continue;
        let runStart = -1;
        let runEnd = -1;
        let runWeight = 0;
        const flush = (): void => {
          if (runStart < 0) return;
          const phrase = chunk.slice(runStart, runEnd);
          if (phrase.length >= 2 && !ZH_STOPWORDS.has(phrase) && candidatePlain.includes(phrase)) {
            mergedPhrases.push({ term: phrase, weight: runWeight });
            for (let i = runStart; i <= runEnd - 2; i += 1) {
              consumedHan.add(chunk.slice(i, i + 2));
            }
          }
          runStart = -1;
          runEnd = -1;
          runWeight = 0;
        };

        for (let i = 0; i <= chunk.length - 2; i += 1) {
          const bigram = chunk.slice(i, i + 2);
          if (hanSet.has(bigram)) {
            const candidatePhrase = runStart >= 0 ? chunk.slice(runStart, i + 2) : bigram;
            if (runStart >= 0 && candidatePlain.includes(candidatePhrase)) {
              runEnd = i + 2;
              runWeight += weightByTerm.get(bigram) ?? 0;
            } else {
              flush();
              if (candidatePlain.includes(bigram)) {
                runStart = i;
                runEnd = i + 2;
                runWeight = weightByTerm.get(bigram) ?? 0;
              }
            }
          } else {
            flush();
          }
        }
        flush();
      }
    }
  }

  const combined = new Map<string, number>();
  for (const item of mergedPhrases) {
    combined.set(item.term, Math.max(combined.get(item.term) ?? 0, item.weight));
  }
  for (const item of rankedTerms) {
    if (isHanToken(item.term) && consumedHan.has(item.term)) continue;
    combined.set(item.term, Math.max(combined.get(item.term) ?? 0, item.weight));
  }

  // Deduplicate substrings when a longer merged phrase already covers a shorter one
  const sorted = [...combined.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .map(([term]) => term);

  const selected: string[] = [];
  for (const term of sorted) {
    if (selected.some((existing) => existing.includes(term) || term.includes(existing))) continue;
    selected.push(term);
    if (selected.length >= maxTerms) break;
  }
  return selected;
}

export interface RankOptions {
  maxResults?: number;
  maxSharedTerms?: number;
  relaxed?: boolean;
}

export function rankSimilarDocuments(
  baseId: string,
  baseDoc: TokenizedDocument,
  corpus: ReadonlyArray<{ readonly id: string; readonly doc: TokenizedDocument }>,
  options: RankOptions = {},
): SimilarDocumentMatch[] {
  const relaxed = options.relaxed === true;
  const maxResults = options.maxResults ?? (relaxed ? 12 : 6);
  const maxSharedTerms = options.maxSharedTerms ?? 3;
  if (baseDoc.length === 0 || baseDoc.termFrequencies.size === 0) return [];

  const nonEmptyCorpus = corpus.filter((item) => item.doc.length > 0);
  const docCount = nonEmptyCorpus.length;
  if (docCount < 2) return [];

  const df = new Map<string, number>();
  let totalLength = 0;
  for (const item of nonEmptyCorpus) {
    totalLength += item.doc.length;
    for (const term of item.doc.termFrequencies.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const avgdl = totalLength / docCount;
  const k1 = 1.5;
  const b = 0.75;
  const maxDfRatio = relaxed ? 0.55 : 0.30;

  let baseSelfScore = 0;
  for (const [term, baseTf] of baseDoc.termFrequencies) {
    const termDf = df.get(term) ?? 1;
    if (docCount >= 12 && termDf / docCount > maxDfRatio) continue;
    const idf = Math.log(1 + (docCount - termDf + 0.5) / (termDf + 0.5));
    const norm = baseTf + k1 * (1 - b + b * (baseDoc.length / avgdl));
    const queryBoost = 1 + Math.min(baseTf - 1, 3) * 0.2;
    const weight = idf * ((baseTf * (k1 + 1)) / norm) * queryBoost;
    if (weight > 0) baseSelfScore += weight;
  }

  const minScore = relaxed
    ? (docCount < 8 ? 0.35 : 1.1)
    : (docCount < 8 ? 0.35 : docCount < 20 ? 1.65 : 2.35);
  const minRelativeRatio = relaxed ? 0.04 : (docCount < 12 ? 0.08 : 0.14);
  const matches: SimilarDocumentMatch[] = [];

  for (const candidate of nonEmptyCorpus) {
    if (candidate.id === baseId) continue;
    let score = 0;
    const termWeights: Array<{ term: string; weight: number }> = [];

    for (const [term, baseTf] of baseDoc.termFrequencies) {
      const candTf = candidate.doc.termFrequencies.get(term);
      if (!candTf) continue;
      const termDf = df.get(term) ?? 1;
      if (docCount >= 12 && termDf / docCount > maxDfRatio) continue;
      const idf = Math.log(1 + (docCount - termDf + 0.5) / (termDf + 0.5));
      const norm = candTf + k1 * (1 - b + b * (candidate.doc.length / avgdl));
      const queryBoost = 1 + Math.min(baseTf - 1, 3) * 0.2;
      const weight = idf * ((candTf * (k1 + 1)) / norm) * queryBoost;
      if (weight <= 0) continue;
      score += weight;
      termWeights.push({ term, weight });
    }

    if (termWeights.length === 0 || score < minScore) continue;
    if (baseSelfScore > 0 && score / baseSelfScore < minRelativeRatio) continue;

    const sharedTerms = mergeDisplayTerms(
      termWeights.sort((a, b) => b.weight - a.weight),
      baseDoc.plainText,
      candidate.doc.plainText,
      maxSharedTerms,
    );
    if (sharedTerms.length === 0) continue;

    // On larger vaults, require >= 2 matched tokens (or a genuinely rare strong term)
    const hasSpecificSingleTerm = sharedTerms.some(
      (term) => (!isHanToken(term) && term.length >= (docCount >= 20 && !relaxed ? 6 : 4)) || term.length >= 3,
    );
    if (termWeights.length < 2 && (!hasSpecificSingleTerm || (docCount >= 20 && !relaxed && score < 3.0))) continue;

    matches.push({ id: candidate.id, score, sharedTerms });
  }

  return matches
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, maxResults);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildHighlightRegex(terms: readonly string[]): RegExp | null {
  const unique = [...new Set(terms.map((term) => term.trim()).filter((term) => term.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (unique.length === 0) return null;
  const pattern = unique.map((term) => {
    const escaped = escapeRegExp(term);
    return /^[a-z0-9'-]+$/i.test(term) ? `\\b${escaped}\\b` : escaped;
  }).join("|");
  return new RegExp(pattern, "gi");
}

export function buildContextualSnippet(
  markdown: string,
  highlightTerms: readonly string[],
  maxLength: number,
): SnippetSegment[] {
  const plain = plainJournalText(markdown);
  if (!plain) return [];

  const limit = Math.max(40, maxLength);
  const regex = buildHighlightRegex(highlightTerms);
  if (!regex) {
    const clipped = plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
    return [{ text: clipped, highlight: false }];
  }

  const firstMatch = regex.exec(plain);
  let start = 0;
  let end = Math.min(plain.length, limit);

  if (firstMatch && firstMatch.index >= 0) {
    if (firstMatch.index + firstMatch[0].length > limit) {
      const lead = Math.floor(limit * 0.3);
      start = Math.max(0, firstMatch.index - lead);
      // Avoid starting in the middle of a Latin word
      if (start > 0 && /[a-z0-9]/i.test(plain[start - 1] ?? "") && /[a-z0-9]/i.test(plain[start] ?? "")) {
        const space = plain.indexOf(" ", start);
        if (space > start && space < firstMatch.index) start = space + 1;
      }
      end = Math.min(plain.length, start + limit);
      if (end - start < limit && start > 0) {
        start = Math.max(0, end - limit);
      }
    }
  }

  // Avoid cutting off a Latin word at the end
  if (end < plain.length && /[a-z0-9]/i.test(plain[end - 1] ?? "") && /[a-z0-9]/i.test(plain[end] ?? "")) {
    const space = plain.lastIndexOf(" ", end);
    if (space > start + Math.floor(limit * 0.5)) end = space;
  }

  const slice = plain.slice(start, end);
  const segments: SnippetSegment[] = [];
  if (start > 0) segments.push({ text: "…", highlight: false });

  regex.lastIndex = 0;
  let cursor = 0;
  let match = regex.exec(slice);
  while (match) {
    if (match.index > cursor) {
      segments.push({ text: slice.slice(cursor, match.index), highlight: false });
    }
    if (match[0].length > 0) {
      segments.push({ text: match[0], highlight: true });
      cursor = match.index + match[0].length;
    } else {
      regex.lastIndex += 1;
    }
    match = regex.exec(slice);
  }
  if (cursor < slice.length) {
    segments.push({ text: slice.slice(cursor), highlight: false });
  }
  if (end < plain.length) segments.push({ text: "…", highlight: false });

  return segments;
}
