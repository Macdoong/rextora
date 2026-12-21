import {
  createDefaultOperatorFormState,
  normalizeAutoSearchObjective,
  type StrategySearchOperatorFormState,
} from "./formDefaults";

export const OPERATOR_FORM_SESSION_KEY = "rextora.strategySearch.operatorForm.v1";
export function operatorFormSessionKey(userId: string): string {
  return `${OPERATOR_FORM_SESSION_KEY}.${encodeURIComponent(userId)}`;
}

export type OperatorFormSessionRecord = {
  schemaVersion: 1;
  updatedAt: string;
  form: StrategySearchOperatorFormState;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function loadOperatorFormSession(userId: string | null | undefined): StrategySearchOperatorFormState | null {
  if (typeof window === "undefined" || !userId?.trim()) {
    if (typeof window !== "undefined") {
      try { sessionStorage.removeItem(OPERATOR_FORM_SESSION_KEY); } catch { /* storage unavailable */ }
    }
    return null;
  }
  try {
    const raw = sessionStorage.getItem(operatorFormSessionKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.schemaVersion !== 1) return null;
    if (!isRecord(parsed.form)) return null;
    const merged = {
      ...createDefaultOperatorFormState(),
      ...(parsed.form as unknown as StrategySearchOperatorFormState),
    };
    merged.autoSearchObjective = normalizeAutoSearchObjective(
      merged.autoSearchObjective,
    );
    return merged;
  } catch {
    return null;
  }
}

export function saveOperatorFormSession(
  form: StrategySearchOperatorFormState,
  userId: string | null | undefined,
): void {
  if (typeof window === "undefined" || !userId?.trim()) {
    if (typeof window !== "undefined") {
      try { sessionStorage.removeItem(OPERATOR_FORM_SESSION_KEY); } catch { /* storage unavailable */ }
    }
    return;
  }
  const record: OperatorFormSessionRecord = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    form,
  };
  try {
    sessionStorage.setItem(operatorFormSessionKey(userId), JSON.stringify(record));
  } catch {
    /* quota / private mode */
  }
}
