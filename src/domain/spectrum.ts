import type { LocalDate, MoodId } from "./models";

export interface SpectrumDayPoint {
  readonly date: LocalDate;
  readonly moodId?: MoodId;
  readonly moodColor?: string;
  readonly moodIcon?: string;
  readonly moodLabel?: string;
  readonly hasEntry: boolean;
}

export interface ContinuousSpectrumModel {
  readonly gradientCss: string;
  readonly highlightMaskCss: string | null;
  readonly stopCount: number;
  readonly hasAnyMood: boolean;
}

export const MAX_SPECTRUM_STOPS = 60;
const SPECTRUM_MIST_COLOR = "color-mix(in srgb, var(--text-faint) 18%, var(--background-secondary))";
const SPECTRUM_DIM_MASK_COLOR = "color-mix(in srgb, var(--background-primary-alt, var(--background-secondary)) 82%, transparent)";

interface SampledBucket {
  readonly pos: number;
  readonly moodId?: MoodId;
  readonly color?: string;
  readonly hasMatched: boolean;
}

export function buildContinuousSpectrum(
  days: readonly SpectrumDayPoint[],
  highlightMoodId?: MoodId,
): ContinuousSpectrumModel {
  if (days.length === 0 || !days.some((day) => Boolean(day.moodColor))) {
    return {
      gradientCss: SPECTRUM_MIST_COLOR,
      highlightMaskCss: null,
      stopCount: 0,
      hasAnyMood: false,
    };
  }

  const sampleCount = Math.min(days.length, MAX_SPECTRUM_STOPS);
  const step = days.length > MAX_SPECTRUM_STOPS ? days.length / MAX_SPECTRUM_STOPS : 1;
  const buckets: SampledBucket[] = [];

  for (let s = 0; s < sampleCount; s += 1) {
    const startIdx = Math.floor(s * step);
    const endIdx = s === sampleCount - 1 ? days.length : Math.floor((s + 1) * step);
    const counts = new Map<string, { count: number; color: string; moodId?: MoodId; lastIdx: number }>();
    let hasMatched = false;

    for (let idx = startIdx; idx < endIdx; idx += 1) {
      const point = days[idx]!;
      if (!point.moodColor) continue;
      if (highlightMoodId && point.moodId === highlightMoodId) {
        hasMatched = true;
      }
      const key = point.moodId ?? point.moodColor;
      const prev = counts.get(key);
      counts.set(key, {
        count: (prev?.count ?? 0) + 1,
        color: point.moodColor,
        moodId: point.moodId,
        lastIdx: idx,
      });
    }

    let picked: { count: number; color: string; moodId?: MoodId; lastIdx: number } | undefined;
    for (const candidate of counts.values()) {
      if (
        !picked
        || candidate.count > picked.count
        || (candidate.count === picked.count && candidate.lastIdx > picked.lastIdx)
      ) {
        picked = candidate;
      }
    }

    const pos = sampleCount === 1 ? 0 : (s / (sampleCount - 1)) * 100;
    buckets.push({
      pos,
      moodId: picked?.moodId,
      color: picked?.color,
      hasMatched,
    });
  }

  const stops: string[] = [];
  const maskStops: string[] = [];
  let emptyRun = 0;

  for (let i = 0; i < buckets.length; i += 1) {
    const item = buckets[i]!;
    let color: string;
    if (item.color) {
      emptyRun = 0;
      color = item.color;
    } else {
      emptyRun += 1;
      const prevColor = i > 0 ? buckets[i - 1]?.color : undefined;
      const nextColor = i < buckets.length - 1 ? buckets[i + 1]?.color : undefined;
      if (emptyRun === 1 && prevColor && nextColor && buckets.length <= 35) {
        color = `color-mix(in srgb, ${prevColor} 50%, ${nextColor})`;
      } else {
        color = SPECTRUM_MIST_COLOR;
      }
    }
    const pct = `${item.pos.toFixed(1)}%`;
    stops.push(`${color} ${pct}`);

    if (highlightMoodId) {
      maskStops.push(`${item.hasMatched ? "transparent" : SPECTRUM_DIM_MASK_COLOR} ${pct}`);
    }
  }

  const gradientCss = stops.length === 1
    ? buckets[0]?.color ?? SPECTRUM_MIST_COLOR
    : `linear-gradient(90deg, ${stops.join(", ")})`;

  const highlightMaskCss = !highlightMoodId
    ? null
    : maskStops.length === 1
      ? (buckets[0]?.hasMatched ? "transparent" : SPECTRUM_DIM_MASK_COLOR)
      : `linear-gradient(90deg, ${maskStops.join(", ")})`;

  return {
    gradientCss,
    highlightMaskCss,
    stopCount: stops.length,
    hasAnyMood: true,
  };
}
