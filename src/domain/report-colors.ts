const HABIT_REPORT_PALETTE = [
  "#4f8c73", "#a8783e", "#3c829f", "#806ba8", "#526fa8",
  "#a45f65", "#6f8742", "#9a6b3c", "#467b83", "#755d9a",
] as const;

export const DEFAULT_REPORT_MOOD_COLORS = [
  "#d78336", "#b9972f", "#4f8c73", "#7d8791",
  "#637591", "#806ba8", "#be6748", "#a94f52",
] as const;

// Sampled from the approved Figma R5 interior gradient at equal polar positions.
export const R5_LIGHT_SECTOR_COLORS = [
  "#f6f1e5", "#eceee9", "#e3e7e8", "#dddfe5",
  "#d2d5de", "#c7bfce", "#bba6a9", "#eee8e3",
] as const;

export const R5_DARK_SECTOR_COLORS = [
  "#53482e", "#3d493c", "#354043", "#323743",
  "#303445", "#3c2e42", "#3d2325", "#51402e",
] as const;

export const R5_LIGHT_CENTER_COLOR = "#dfe3e6";
export const R5_DARK_CENTER_COLOR = "#333c44";

export function defaultHabitReportColor(habitId: string): string {
  let hash = 2166136261;
  for (const character of habitId) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return HABIT_REPORT_PALETTE[(hash >>> 0) % HABIT_REPORT_PALETTE.length]!;
}

export function habitReportColor(habitId: string, overrides: Readonly<Record<string, string>>): string {
  return overrides[habitId] ?? defaultHabitReportColor(habitId);
}

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}
