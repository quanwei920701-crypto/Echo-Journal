import { EN_COLOR_LABELS, EN_MESSAGES, EN_MOOD_LABELS, type TranslationKey } from "./en";
import { ZH_CN_COLOR_LABELS, ZH_CN_MESSAGES, ZH_CN_MOOD_LABELS } from "./zh-cn";

export type AppLocale = "en" | "zh-CN";
export type InterpolationValues = Record<string, string | number>;

let activeLocale: AppLocale = "en";

export function resolveLocale(language: string | null | undefined): AppLocale {
  const normalized = language?.trim().toLowerCase().replace("_", "-") ?? "";
  return normalized === "zh" || normalized.startsWith("zh-") ? "zh-CN" : "en";
}

export function setLocale(locale: AppLocale): void { activeLocale = locale; }
export function getLocale(): AppLocale { return activeLocale; }

export function t(key: TranslationKey, values: InterpolationValues = {}): string {
  const resource = activeLocale === "zh-CN" ? ZH_CN_MESSAGES : EN_MESSAGES;
  const template = resource[key] ?? EN_MESSAGES[key];
  if (template === undefined) throw new Error(`Missing translation: ${key}`);
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (match, name: string) => (
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
  ));
}

export function tn(one: TranslationKey, other: TranslationKey, count: number, values: InterpolationValues = {}): string {
  return t(count === 1 ? one : other, { ...values, count });
}

export function formatDisplayDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  if (activeLocale === "zh-CN") return `${year}年${month}月${day}日`;
  return new Intl.DateTimeFormat("en", {
    year: "numeric", month: "long", day: "numeric",
  }).format(new Date(year, month - 1, day, 12));
}

export function formatMonthDay(value: string): string {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  if (activeLocale === "zh-CN") return `${month}月${day}日`;
  return new Intl.DateTimeFormat("en", {
    month: "long", day: "numeric",
  }).format(new Date(year, month - 1, day, 12));
}

export function formatTimelineMonth(value: string, includeYear = false): string {
  const [year, month] = value.split("-").map(Number) as [number, number];
  if (includeYear) return `${year}.${String(month).padStart(2, "0")}`;
  if (activeLocale === "zh-CN") return `${month}月`;
  return new Intl.DateTimeFormat("en", { month: "short" }).format(new Date(year, month - 1, 1, 12));
}

export function joinLocalized(values: string[]): string {
  return new Intl.ListFormat(activeLocale === "zh-CN" ? "zh-CN" : "en", { style: "long", type: "conjunction" }).format(values);
}

export function localizedMoodLabels(): typeof EN_MOOD_LABELS | typeof ZH_CN_MOOD_LABELS {
  return activeLocale === "zh-CN" ? ZH_CN_MOOD_LABELS : EN_MOOD_LABELS;
}

export function localizedColorLabels(): readonly string[] {
  return activeLocale === "zh-CN" ? ZH_CN_COLOR_LABELS : EN_COLOR_LABELS;
}

export { EN_MESSAGES, EN_MOOD_LABELS, ZH_CN_MESSAGES, ZH_CN_MOOD_LABELS, type TranslationKey };
