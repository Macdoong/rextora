/**
 * First-run state persistence (operator setup preferences).
 * Lives at data/rextora/first-run.json — never contains secrets.
 */

import fs from "node:fs";
import path from "node:path";
import { firstRunStatePath, rextoraDataRoot } from "../storage/runtimePaths";
import { DEMO_BUNDLE_ID } from "./demoIdentity";

export interface FirstRunPersistedState {
  version: 1;
  setupDismissedAt: string | null;
  setupCompletedAt: string | null;
  demoInitializedAt: string | null;
  demoBundleId: typeof DEMO_BUNDLE_ID | null;
  demoJobId: string | null;
  demoStrategyId: string | null;
  demoRunId: string | null;
  updatedAt: string;
  /** User-scoped onboarding choices; absent in historical state files. */
  onboardingByUser?: Record<string, FirstRunOnboardingPreferences>;
}

export type FirstRunExperienceLevel = "new" | "familiar" | "advanced";
export type FirstRunResearchObjective = "explore" | "test_idea" | "build_strategy" | "improve_process";

export interface FirstRunOnboardingPreferences {
  version: 1;
  experienceLevel: FirstRunExperienceLevel | null;
  researchObjective: FirstRunResearchObjective | null;
  dismissedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export function emptyFirstRunState(): FirstRunPersistedState {
  const now = new Date().toISOString();
  return {
    version: 1,
    setupDismissedAt: null,
    setupCompletedAt: null,
    demoInitializedAt: null,
    demoBundleId: null,
    demoJobId: null,
    demoStrategyId: null,
    demoRunId: null,
    updatedAt: now,
  };
}

export function emptyFirstRunOnboardingPreferences(): FirstRunOnboardingPreferences {
  const now = new Date().toISOString();
  return {
    version: 1,
    experienceLevel: null,
    researchObjective: null,
    dismissedAt: null,
    completedAt: null,
    updatedAt: now,
  };
}

const EXPERIENCE_LEVELS: readonly FirstRunExperienceLevel[] = ["new", "familiar", "advanced"];
const RESEARCH_OBJECTIVES: readonly FirstRunResearchObjective[] = [
  "explore",
  "test_idea",
  "build_strategy",
  "improve_process",
];

function normalizeOnboardingPreferences(value: unknown): FirstRunOnboardingPreferences {
  const empty = emptyFirstRunOnboardingPreferences();
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
  const row = value as Partial<FirstRunOnboardingPreferences>;
  return {
    ...empty,
    version: 1,
    experienceLevel: EXPERIENCE_LEVELS.includes(row.experienceLevel as FirstRunExperienceLevel)
      ? row.experienceLevel as FirstRunExperienceLevel
      : null,
    researchObjective: RESEARCH_OBJECTIVES.includes(row.researchObjective as FirstRunResearchObjective)
      ? row.researchObjective as FirstRunResearchObjective
      : null,
    dismissedAt: typeof row.dismissedAt === "string" ? row.dismissedAt : null,
    completedAt: typeof row.completedAt === "string" ? row.completedAt : null,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : empty.updatedAt,
  };
}

export function loadFirstRunState(): FirstRunPersistedState {
  const fp = firstRunStatePath();
  if (!fs.existsSync(fp)) return emptyFirstRunState();
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as Partial<FirstRunPersistedState>;
    return {
      ...emptyFirstRunState(),
      ...raw,
      version: 1,
      ...(raw.onboardingByUser && typeof raw.onboardingByUser === "object" && !Array.isArray(raw.onboardingByUser)
        ? { onboardingByUser: raw.onboardingByUser as Record<string, FirstRunOnboardingPreferences> }
        : {}),
    };
  } catch {
    return emptyFirstRunState();
  }
}

export function loadFirstRunOnboardingPreferences(userId: string): FirstRunOnboardingPreferences {
  const id = userId.trim();
  if (!id) return emptyFirstRunOnboardingPreferences();
  const all = loadFirstRunState().onboardingByUser;
  return normalizeOnboardingPreferences(all?.[id]);
}

export function saveFirstRunOnboardingPreferences(
  userId: string,
  patch: Partial<Omit<FirstRunOnboardingPreferences, "version" | "updatedAt">>,
): FirstRunOnboardingPreferences {
  const id = userId.trim();
  if (!id) throw new Error("FIRST_RUN_ONBOARDING_USER_REQUIRED");
  const stateFile = firstRunStatePath();
  if (fs.existsSync(stateFile)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid state shape");
      }
    } catch {
      // A personal preference write must never replace an unreadable legacy
      // demo/setup state file. Recovery of that file is a separate operation.
      throw new Error("FIRST_RUN_STATE_UNREADABLE");
    }
  }
  const currentState = loadFirstRunState();
  const all = currentState.onboardingByUser ?? {};
  const current = normalizeOnboardingPreferences(all[id]);
  const next = normalizeOnboardingPreferences({
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  });
  saveFirstRunState({
    onboardingByUser: {
      ...all,
      [id]: next,
    },
  });
  return next;
}

export function saveFirstRunState(
  patch: Partial<FirstRunPersistedState>,
): FirstRunPersistedState {
  fs.mkdirSync(rextoraDataRoot(), { recursive: true });
  const current = loadFirstRunState();
  const next: FirstRunPersistedState = {
    ...current,
    ...patch,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  const fp = firstRunStatePath();
  const tmp = `${fp}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, fp);
  return next;
}

export function clearFirstRunDemoPointers(): FirstRunPersistedState {
  return saveFirstRunState({
    demoInitializedAt: null,
    demoBundleId: null,
    demoJobId: null,
    demoStrategyId: null,
    demoRunId: null,
  });
}
