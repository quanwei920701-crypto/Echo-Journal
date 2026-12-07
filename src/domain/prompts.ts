import type { LocalDate } from "./models";
import { getLocale, type AppLocale } from "../i18n";
import { EN_DAILY_PROMPTS, ZH_CN_DAILY_PROMPTS } from "../i18n/prompts";

function promptList(locale: AppLocale): readonly string[] {
  return locale === "zh-CN" ? ZH_CN_DAILY_PROMPTS : EN_DAILY_PROMPTS;
}

function dateSeed(date: LocalDate): number {
  let hash = 2166136261;
  for (let index = 0; index < date.length; index += 1) {
    hash ^= date.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function dailyPromptCount(locale: AppLocale = getLocale()): number {
  return promptList(locale).length;
}

export function dailyPromptForDate(
  date: LocalDate,
  offset = 0,
  locale: AppLocale = getLocale(),
): string {
  const prompts = promptList(locale);
  const length = prompts.length;
  if (length === 0) return "";
  const normalizedOffset = ((offset % length) + length) % length;
  const index = (dateSeed(date) + normalizedOffset) % length;
  return prompts[index] ?? prompts[0] ?? "";
}
