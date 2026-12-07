import type { MoodAppearance, MoodId } from "./models";
import {
  EN_MOOD_LABELS,
  getLocale,
  localizedColorLabels,
  localizedMoodLabels,
  ZH_CN_MOOD_LABELS,
  type AppLocale,
} from "../i18n";

const BASE_MOODS = [
  { id: "excited", icon: "🤩", color: "#d97706" }, { id: "happy", icon: "😊", color: "#ca8a04" },
  { id: "calm", icon: "🌿", color: "#3f8767" }, { id: "bored", icon: "🥱", color: "#7c8794" },
  { id: "low", icon: "😔", color: "#64748b" }, { id: "tense", icon: "😰", color: "#8b5cf6" },
  { id: "irritated", icon: "😣", color: "#dc6b3f" }, { id: "angry", icon: "😡", color: "#c2413b" },
] as const;

export function moodLabelChoices(): Record<MoodId, readonly string[]> { return localizedMoodLabels(); }

export function defaultMoods(): MoodAppearance[] {
  const labels = moodLabelChoices();
  return BASE_MOODS.map((mood, order) => ({ ...mood, label: labels[mood.id][0] ?? mood.id, order }));
}

export const DEFAULT_MOODS: MoodAppearance[] = defaultMoods();

export const MOOD_ICON_CHOICES = [
  "🤩", "😊", "😄", "🙂", "😌", "🥰", "😎", "✨",
  "🌿", "🍃", "🌊", "☀️", "🌙", "☁️", "🌧️", "💛",
  "🥱", "😴", "😔", "😢", "😟", "😰", "😣", "😡",
] as const;
const COLOR_VALUES = ["#d97706", "#ca8a04", "#65a30d", "#3f8767", "#0f766e", "#0891b2", "#2563eb", "#4f46e5", "#8b5cf6", "#a855f7", "#db2777", "#e11d48", "#c2413b", "#dc6b3f", "#c2410c", "#7c8794", "#64748b"] as const;
export function moodColorChoices(): Array<{ label: string; value: string }> {
  const labels = localizedColorLabels();
  return COLOR_VALUES.map((value, index) => ({ value, label: labels[index] ?? value }));
}
export const MOOD_COLOR_CHOICES = moodColorChoices();

export function localizeMoodLabel(id: MoodId, label: string, locale: AppLocale = getLocale()): string {
  const enList = EN_MOOD_LABELS[id] as readonly string[];
  const zhList = ZH_CN_MOOD_LABELS[id] as readonly string[];
  const targetList = locale === "zh-CN" ? zhList : enList;

  const enIndex = enList.indexOf(label);
  if (enIndex >= 0) return targetList[enIndex] ?? label;

  const zhIndex = zhList.indexOf(label);
  if (zhIndex >= 0) return targetList[zhIndex] ?? label;

  return label;
}

export function displayMoodLabel(
  moods: MoodAppearance[],
  moodId: MoodId | undefined,
  savedFrontmatterLabel?: string,
  locale: AppLocale = getLocale(),
): string {
  if (!moodId) return savedFrontmatterLabel ?? "";
  if (savedFrontmatterLabel) {
    const enList = EN_MOOD_LABELS[moodId] as readonly string[];
    const zhList = ZH_CN_MOOD_LABELS[moodId] as readonly string[];
    if (enList.includes(savedFrontmatterLabel) || zhList.includes(savedFrontmatterLabel)) {
      return localizeMoodLabel(moodId, savedFrontmatterLabel, locale);
    }
    return savedFrontmatterLabel;
  }
  const found = moods.find((mood) => mood.id === moodId);
  if (found) return localizeMoodLabel(moodId, found.label, locale);
  const fallbackList = locale === "zh-CN" ? ZH_CN_MOOD_LABELS[moodId] : EN_MOOD_LABELS[moodId];
  return fallbackList[0] ?? moodId;
}

export function sortedMoods(moods: MoodAppearance[]): MoodAppearance[] {
  return [...moods]
    .sort((a, b) => a.order - b.order)
    .map((mood) => ({ ...mood, label: localizeMoodLabel(mood.id, mood.label) }));
}

export function moodById(moods: MoodAppearance[], id: MoodId | undefined): MoodAppearance | undefined {
  const found = id ? moods.find((mood) => mood.id === id) : undefined;
  return found ? { ...found, label: localizeMoodLabel(found.id, found.label) } : undefined;
}

export function normalizeMoods(value: unknown): MoodAppearance[] {
  const fallback = defaultMoods();
  if (!Array.isArray(value)) return fallback;
  const valid = value.filter((candidate): candidate is MoodAppearance => {
    if (!candidate || typeof candidate !== "object") return false;
    const mood = candidate as Partial<MoodAppearance>;
    const original = fallback.find((item) => item.id === mood.id);
    return Boolean(
      original && typeof mood.label === "string" && mood.label.trim()
      && typeof mood.icon === "string" && typeof mood.color === "string" && typeof mood.order === "number",
    );
  });
  if (valid.length !== fallback.length || new Set(valid.map((mood) => mood.id)).size !== 8) {
    return fallback;
  }
  return fallback.map((fixed, order) => {
    const saved = valid.find((mood) => mood.id === fixed.id);
    return { ...(saved ?? fixed), order };
  });
}
