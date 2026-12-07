import { datesBetween } from "./date";
import { MOOD_IDS, type DateRange, type EchoJournalSettings, type JournalEntry, type LocalDate, type MoodId, type MoodTimeline } from "./models";
import { moodById } from "./moods";

export const MOOD_TIMELINE_VALUES: Readonly<Record<MoodId, number>> = {
  excited: 3,
  happy: 2,
  calm: 1,
  bored: 0,
  low: -1,
  tense: -2,
  irritated: -3,
  angry: -4,
};

function validMoodId(value: unknown): value is MoodId {
  return typeof value === "string" && (MOOD_IDS as readonly string[]).includes(value);
}

export function buildMoodTimeline(
  entries: readonly JournalEntry[],
  range: DateRange,
  settings: Pick<EchoJournalSettings, "moodAppearance">,
): MoodTimeline {
  const formalByDate = new Map<LocalDate, JournalEntry[]>();
  for (const entry of entries) {
    if (entry.date < range.start || entry.date > range.end || entry.frontmatter.entry_type !== "journal") continue;
    const group = formalByDate.get(entry.date) ?? [];
    group.push(entry);
    formalByDate.set(entry.date, group);
  }
  const points = datesBetween(range).map((date) => {
    const candidates = formalByDate.get(date) ?? [];
    const id = candidates.length === 1 && validMoodId(candidates[0]!.frontmatter.mood_id)
      ? candidates[0]!.frontmatter.mood_id
      : null;
    const appearance = id ? moodById(settings.moodAppearance, id) : undefined;
    return {
      date,
      moodId: id,
      displayValue: id ? MOOD_TIMELINE_VALUES[id] : 0,
      recorded: id !== null,
      label: appearance?.label ?? null,
      color: appearance?.color ?? null,
    };
  });
  return { range, points };
}
