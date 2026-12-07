import type { LocalDate } from "./models";
import type { EchoKind } from "../services/echo-service";
import { formatDisplayDate, formatMonthDay, t } from "../i18n";

export function homePrimaryAction(hasTodayEntry: boolean, hasTodayDraft = false): string | null {
  if (hasTodayEntry) return null;
  return hasTodayDraft ? t("home.continueDraft") : t("home.write");
}

export async function finishOnboarding(openHome: () => Promise<void>): Promise<void> {
  await openHome();
}

export function echoIntro(kind: EchoKind, date: LocalDate): string {
  if (kind === "mood") return t("echo.introMood", { date: formatDisplayDate(date) });
  if (kind === "anniversary") return t("echo.introAnniversary", { monthDay: formatMonthDay(date) });
  return t("echo.introConnected", { date: formatDisplayDate(date) });
}

export function heatmapDayAction(hasJournal: boolean): "open-entry" | "notice-empty" {
  return hasJournal ? "open-entry" : "notice-empty";
}
