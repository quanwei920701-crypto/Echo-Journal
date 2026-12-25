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

function habitStateMap(fields: HabitRecordFields): Map<string, HabitCheckState> {
  const states = new Map<string, HabitCheckState>();
  for (const id of unique(fields.habitsNotDone)) states.set(id, "not_done");
  const miniSet = new Set(unique(fields.habitsMini ?? []));
  for (const id of unique(fields.habitsDone)) {
    states.set(id, miniSet.has(id) ? "mini" : "done");
  }
  return states;
}

const STATE_PRIORITY: Record<HabitCheckState, number> = {
  not_done: 1,
  mini: 2,
  done: 3,
};

export function mergeHabitRecordFields(
  source: HabitRecordFields,
  target: HabitRecordFields,
  options: { keepNotDone?: (habitId: string) => boolean } = {},
): HabitRecordFields {
  const sourceStates = habitStateMap(source);
  const targetStates = habitStateMap(target);
  const targetIds = new Set([...targetStates.keys()]);
  const allIds = unique([...targetStates.keys(), ...sourceStates.keys()]);

  const habitsDone: string[] = [];
  const habitsMini: string[] = [];
  const habitsNotDone: string[] = [];

  for (const id of allIds) {
    const srcState = sourceStates.get(id);
    const tgtState = targetStates.get(id);
    let merged: HabitCheckState | undefined;
    if (srcState && tgtState) {
      merged = STATE_PRIORITY[srcState] >= STATE_PRIORITY[tgtState] ? srcState : tgtState;
    } else {
      merged = tgtState ?? srcState;
    }
    if (!merged) continue;
    if (merged === "done") {
      habitsDone.push(id);
    } else if (merged === "mini") {
      habitsDone.push(id);
      habitsMini.push(id);
    } else {
      if (!targetIds.has(id) && options.keepNotDone && !options.keepNotDone(id)) {
        continue;
      }
      habitsNotDone.push(id);
    }
  }

  const keptIds = new Set([...habitsDone, ...habitsNotDone]);
  const labels = new Map<string, string>();
  for (const snapshot of target.habitLabels) {
    const separator = snapshot.indexOf(":");
    if (separator > 0) labels.set(snapshot.slice(0, separator), snapshot.slice(separator + 1));
  }
  for (const snapshot of source.habitLabels) {
    const separator = snapshot.indexOf(":");
    if (separator > 0) labels.set(snapshot.slice(0, separator), snapshot.slice(separator + 1));
  }

  const habitLabels = [...labels]
    .filter(([id]) => keptIds.has(id))
    .map(([id, label]) => `${id}:${label}`);

  return {
    habitsDone: unique(habitsDone),
    habitsMini: unique(habitsMini),
    habitsNotDone: unique(habitsNotDone),
    habitLabels,
  };
}
