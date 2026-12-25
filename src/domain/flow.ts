import type { LocalDate } from "./models";
import type { EchoKind } from "../services/echo-service";
import { formatDisplayDate, formatMonthDay, t } from "../i18n";

export interface HomePrimaryActionTarget {
  readonly label: string;
  readonly date: LocalDate;
  readonly kind: "today-write" | "today-draft" | "past-backfill" | "past-draft";
}

export interface HomePrimaryActionInput {
  readonly today: LocalDate;
  readonly selected?: LocalDate;
  readonly hasTodayEntry: boolean;
  readonly hasTodayDraft: boolean;
  readonly hasSelectedEntry?: boolean;
  readonly hasSelectedDraft?: boolean;
}

export function resolveHomePrimaryAction(input: HomePrimaryActionInput): HomePrimaryActionTarget | null {
  if (input.selected && input.selected < input.today && !input.hasSelectedEntry) {
    const dateLabel = input.selected.slice(0, 4) === input.today.slice(0, 4)
      ? formatMonthDay(input.selected)
      : formatDisplayDate(input.selected);
    if (input.hasSelectedDraft) {
      return {
        label: t("home.continueBackfillDate", { date: dateLabel }),
        date: input.selected,
        kind: "past-draft",
      };
    }
    return {
      label: t("home.backfillDate", { date: dateLabel }),
      date: input.selected,
      kind: "past-backfill",
    };
  }
  if (input.hasTodayEntry) return null;
  if (input.hasTodayDraft) {
    return {
      label: t("home.continueTodayDraft"),
      date: input.today,
      kind: "today-draft",
    };
  }
  return {
    label: t("home.write"),
    date: input.today,
    kind: "today-write",
  };
}

export function homePrimaryAction(hasTodayEntry: boolean, hasTodayDraft = false): string | null {
  if (hasTodayEntry) return null;
  return hasTodayDraft ? t("home.continueTodayDraft") : t("home.write");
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
