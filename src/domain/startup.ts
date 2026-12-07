export interface StartupManagedSummary {
  count: number;
  inFolderCount: number;
  habitIds: string[];
  inFolderHabitIds: string[];
}

export interface StartupDecisionInput {
  settingsSourceValid: boolean;
  onboardingComplete: boolean;
  knownHabitIds: ReadonlySet<string>;
  managed: StartupManagedSummary;
  discoveryFailed?: boolean;
}

export type StartupAction =
  | { readonly kind: "recovery"; readonly missingHabitIds: string[]; readonly managedCount: number }
  | { readonly kind: "onboarding" }
  | { readonly kind: "converge-onboarding" }
  | { readonly kind: "ready" };

/**
 * Resolves the post-layout startup state without leaving the plugin in a
 * half-initialized state (`onboardingComplete: false` with no modal shown).
 */
export function resolveStartupAction(input: StartupDecisionInput): StartupAction {
  const habitIdsToCheck = input.settingsSourceValid
    ? input.managed.inFolderHabitIds
    : input.managed.habitIds;
  const missingHabitIds = habitIdsToCheck.filter((id) => !input.knownHabitIds.has(id));
  if (
    (!input.settingsSourceValid && (input.managed.count > 0 || input.discoveryFailed))
    || missingHabitIds.length > 0
  ) {
    return {
      kind: "recovery",
      missingHabitIds,
      managedCount: input.settingsSourceValid ? input.managed.inFolderCount : input.managed.count,
    };
  }
  if (!input.onboardingComplete) {
    return input.managed.inFolderCount === 0
      ? { kind: "onboarding" }
      : { kind: "converge-onboarding" };
  }
  return { kind: "ready" };
}
