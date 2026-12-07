import { isLocalDate } from "./date";
import type { LocalDate } from "./models";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const JOURNAL_DATE = /^journal_date:\s*["']?([0-9]{4}-[0-9]{2}-[0-9]{2})["']?\s*(?:#.*)?$/m;

export function journalDateFromContent(content: string): LocalDate | null {
  const block = FRONTMATTER.exec(content)?.[1];
  const value = block ? JOURNAL_DATE.exec(block)?.[1] : undefined;
  return value && isLocalDate(value) ? value : null;
}

export function journalDateFromBasename(basename: string): LocalDate | null {
  return isLocalDate(basename) ? basename : null;
}
