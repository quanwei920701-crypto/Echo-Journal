export interface SettledBatch<T> {
  values: T[];
  failures: Array<{ index: number; reason: unknown }>;
}

export async function collectSettled<T>(tasks: readonly Promise<T | null>[]): Promise<SettledBatch<T>> {
  const results = await Promise.allSettled(tasks);
  const values: T[] = [];
  const failures: Array<{ index: number; reason: unknown }> = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") failures.push({ index, reason: result.reason });
    else if (result.value !== null) values.push(result.value);
  }
  return { values, failures };
}
