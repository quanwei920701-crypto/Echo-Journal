import type { JournalEntry, LocalDate, MoodId } from "../src/domain/models";

export function entry(date: LocalDate, mood?: MoodId, extra: Partial<JournalEntry> = {}): JournalEntry {
  return {
    path: `回响日记/${date.slice(0, 4)}/${date}.md`, basename: date, date,
    body: `# ${date}\n正文`, tags: [], links: [], mtime: 1,
    frontmatter: {
      echo_schema_version: 1, journal: "echo-journal", journal_date: date,
      entry_type: "journal", ...(mood ? { mood_id: mood, mood_label: mood } : {}),
      created_at: `${date}T12:00:00+08:00`, updated_at: `${date}T12:00:00+08:00`, backfilled: false,
    },
    ...extra,
  };
}
