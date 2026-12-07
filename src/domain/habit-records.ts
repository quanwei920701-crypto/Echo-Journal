export type HabitCheckState = "done" | "mini" | "not_done";
export type HabitCheckValue = boolean | HabitCheckState;

export interface HabitRecordFields {
  habitsDone: string[];
  habitsMini?: string[];
  habitsNotDone: string[];
  habitLabels: string[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function normalizeHabitCheckState(value: HabitCheckValue): HabitCheckState {
  if (value === true || value === "done") return "done";
  if (value === "mini") return "mini";
  return "not_done";
}

export function mergeHabitRecord(
  current: HabitRecordFields,
  habitId: string,
  habitLabel: string,
  value: HabitCheckValue,
): HabitRecordFields {
  const done = new Set(unique(current.habitsDone));
  const mini = new Set(unique(current.habitsMini ?? []));
  const notDone = new Set(unique(current.habitsNotDone));
  const state = normalizeHabitCheckState(value);
  if (state === "done") {
    done.add(habitId);
    mini.delete(habitId);
    notDone.delete(habitId);
  } else if (state === "mini") {
    done.add(habitId);
    mini.add(habitId);
    notDone.delete(habitId);
  } else {
    done.delete(habitId);
    mini.delete(habitId);
    notDone.add(habitId);
  }

  const labels = new Map<string, string>();
  for (const snapshot of current.habitLabels) {
    const separator = snapshot.indexOf(":");
    if (separator > 0) labels.set(snapshot.slice(0, separator), snapshot.slice(separator + 1));
  }
  labels.set(habitId, habitLabel);
  return {
    habitsDone: [...done],
    habitsMini: [...mini],
    habitsNotDone: [...notDone],
    habitLabels: [...labels].map(([id, label]) => `${id}:${label}`),
  };
}

export function removeHabitFromRecordFields(
  current: HabitRecordFields,
  habitId: string,
): { next: HabitRecordFields; changed: boolean; isEmpty: boolean } {
  const habitsDone = unique(current.habitsDone).filter((id) => id !== habitId);
  const habitsMini = unique(current.habitsMini ?? []).filter((id) => id !== habitId);
  const habitsNotDone = unique(current.habitsNotDone).filter((id) => id !== habitId);
  const labelPrefix = `${habitId}:`;
  const habitLabels = current.habitLabels.filter((snapshot) => !snapshot.startsWith(labelPrefix));

  const changed = habitsDone.length !== current.habitsDone.length
    || habitsMini.length !== (current.habitsMini?.length ?? 0)
    || habitsNotDone.length !== current.habitsNotDone.length
    || habitLabels.length !== current.habitLabels.length;
  const isEmpty = habitsDone.length === 0 && habitsNotDone.length === 0 && habitsMini.length === 0;

  return {
    next: {
      habitsDone,
      habitsMini,
      habitsNotDone,
      habitLabels,
    },
    changed,
    isEmpty,
  };
}
