import { compareDates, formatLocalDate, todayLocal } from "./date";
import type { HabitDefinition, LocalDate } from "./models";
import { t } from "../i18n";

export const MAX_ACTIVE_HABITS = 10;
export function maxActiveMessage(): string { return t("error.habitLimit"); }

export function normalizeHabitLabel(label: string): string {
  return label.trim();
}

export function validateNewHabitLabel(label: string, existingLabels: string[]): string {
  const normalized = normalizeHabitLabel(label);
  if (!normalized) throw new Error(t("error.habitNameRequired"));
  if (existingLabels.some((existing) => normalizeHabitLabel(existing) === normalized)) {
    throw new Error(t("error.habitDuplicate"));
  }
  return normalized;
}

export function habitArchivedDate(habit: HabitDefinition): LocalDate | null {
  if (habit.status !== "archived" || !habit.archivedAt) return null;
  const archived = new Date(habit.archivedAt);
  return Number.isNaN(archived.getTime()) ? null : formatLocalDate(archived);
}

export function habitIsTrackableOn(habit: HabitDefinition, date: LocalDate): boolean {
  if (compareDates(date, habit.trackingOrigin) < 0) return false;
  const archivedDate = habitArchivedDate(habit);
  return !archivedDate || compareDates(date, archivedDate) <= 0;
}

export function activeHabitsOn(habits: HabitDefinition[], date: LocalDate): HabitDefinition[] {
  return habits.filter((habit) => habitIsTrackableOn(habit, date)).sort((a, b) => a.order - b.order);
}

/**
 * Habits shown in the editor and written to journal frontmatter on a given date.
 * Archived habits are excluded for new entries unless already recorded on that date
 * (so archiving a habit earlier today does not pollute today's new journal with it).
 */
export function checkableHabitsOn(
  habits: HabitDefinition[],
  date: LocalDate,
  existingHabitIds?: ReadonlySet<string>,
): HabitDefinition[] {
  return habits
    .filter((habit) => {
      if (!habitIsTrackableOn(habit, date)) return false;
      if (habit.status === "archived") return existingHabitIds?.has(habit.habitId) === true;
      return true;
    })
    .sort((a, b) => a.order - b.order);
}

export function countCurrentlyActive(habits: HabitDefinition[]): number {
  return habits.filter((habit) => habit.status !== "archived").length;
}

export interface CreateHabitOptions {
  miniGoal?: string;
  anchor?: string;
}

export function createHabit(
  label: string,
  habits: HabitDefinition[],
  now = new Date(),
  options: CreateHabitOptions = {},
): HabitDefinition {
  const normalized = validateNewHabitLabel(label, habits.map((habit) => habit.label));
  if (countCurrentlyActive(habits) >= MAX_ACTIVE_HABITS) throw new Error(maxActiveMessage());
  const date = todayLocal(now);
  const miniGoal = options.miniGoal?.trim() || undefined;
  const anchor = options.anchor?.trim() || undefined;
  return {
    habitId: `habit_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    label: normalized,
    ...(miniGoal ? { miniGoal } : {}),
    ...(anchor ? { anchor } : {}),
    createdAt: now.toISOString(),
    trackingOrigin: date,
    status: "active",
    archivedAt: null,
    order: habits.length,
  };
}

export function extendTrackingOrigin(habit: HabitDefinition, date: LocalDate): HabitDefinition {
  return compareDates(date, habit.trackingOrigin) < 0 ? { ...habit, trackingOrigin: date } : habit;
}

export function archiveHabit(habit: HabitDefinition, now = new Date()): HabitDefinition {
  return habit.status === "archived" ? habit : { ...habit, status: "archived", archivedAt: now.toISOString() };
}

export function restoreHabit(habit: HabitDefinition, habits: readonly HabitDefinition[]): HabitDefinition {
  if (habit.status !== "archived") return habit;
  if (countCurrentlyActive([...habits]) >= MAX_ACTIVE_HABITS) throw new Error(maxActiveMessage());
  return { ...habit, status: "active", archivedAt: null };
}

export function removeHabitDefinition(habits: readonly HabitDefinition[], habitId: string): HabitDefinition[] {
  return habits.filter((habit) => habit.habitId !== habitId);
}
