import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "@/src/lib/rextora/storage/atomicJsonWrite";
import { sanitizeSessionId, withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { PlanV2 } from "./planTypes";
import { diffPlans } from "./planService";

interface PlanLedger {
  sessionId: string;
  plans: PlanV2[];
}

const PLAN_STATUSES = new Set<PlanV2["status"]>([
  "draft",
  "awaiting_approval",
  "approved",
  "superseded",
  "cancelled",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlanForSession(value: unknown, sessionId: string): value is PlanV2 {
  if (!isRecord(value) || !Array.isArray(value.steps)) return false;
  const validSteps = value.steps.every((step) =>
    isRecord(step) &&
    typeof step.stepId === "string" &&
    typeof step.toolId === "string" &&
    isRecord(step.arguments) &&
    Array.isArray(step.dependsOn) &&
    step.dependsOn.every((dependency) => typeof dependency === "string") &&
    typeof step.requiresApproval === "boolean",
  );
  return value.schemaVersion === 2 &&
    value.sessionId === sessionId &&
    typeof value.planId === "string" && value.planId.length > 0 &&
    Number.isSafeInteger(value.revision) && Number(value.revision) > 0 &&
    typeof value.status === "string" && PLAN_STATUSES.has(value.status as PlanV2["status"]) &&
    typeof value.goal === "string" &&
    isRecord(value.parameters) &&
    isRecord(value.display) &&
    validSteps &&
    typeof value.meaningfulHash === "string" && value.meaningfulHash.length > 0 &&
    (value.approvalId === null || typeof value.approvalId === "string") &&
    (value.supersedesPlanId === null || typeof value.supersedesPlanId === "string") &&
    (value.supersededByPlanId === null || typeof value.supersededByPlanId === "string") &&
    typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt)) &&
    typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt));
}

function filePath(sessionId: string): string {
  const root = process.env.REXTORA_AGENT_PLANS_DIR?.trim()
    ? path.resolve(process.env.REXTORA_AGENT_PLANS_DIR)
    : path.join(rextoraDataRoot(), "agent-plans-v2");
  return path.join(root, `${sanitizeSessionId(sessionId)}.json`);
}

export function readPlanLedger(sessionId: string): PlanLedger {
  const file = filePath(sessionId);
  let serialized: string;
  try {
    serialized = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { sessionId, plans: [] };
    }
    throw new Error("AGENT_PLAN_LEDGER_UNREADABLE", { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (error) {
    throw new Error("AGENT_PLAN_LEDGER_CORRUPT", { cause: error });
  }
  if (
    !isRecord(parsed) ||
    parsed.sessionId !== sessionId ||
    !Array.isArray(parsed.plans) ||
    !parsed.plans.every((plan) => isPlanForSession(plan, sessionId))
  ) {
    throw new Error("AGENT_PLAN_LEDGER_CORRUPT");
  }
  return parsed as unknown as PlanLedger;
}

export function savePlanV2(plan: PlanV2): void {
  const file = filePath(plan.sessionId);
  const root = path.dirname(file);
  return withAgentSessionWriteLock(plan.sessionId, () => {
    recoverAtomicJsonFile(file);
    const ledger = readPlanLedger(plan.sessionId);
    const plans = ledger.plans.filter((item) => item.planId !== plan.planId);
    plans.push(plan);
    writeAtomicJsonFile(file, JSON.stringify({ sessionId: plan.sessionId, plans }, null, 2));
  }, root);
}

export function findPlanV2(sessionId: string, planId: string): PlanV2 | null {
  return readPlanLedger(sessionId).plans.find((plan) => plan.planId === planId) ?? null;
}

export function latestPlanComparison(sessionId: string): {
  available: boolean;
  summaryKo: string;
  meaningfulChanged: boolean;
} {
  const plans = readPlanLedger(sessionId).plans;
  if (plans.length < 2) {
    return { available: false, summaryKo: "비교할 이전 계획이 아직 없습니다.", meaningfulChanged: false };
  }
  const before = plans[plans.length - 2];
  const after = plans[plans.length - 1];
  const diff = diffPlans(before, after);
  const naturalNames = new Set<string>();
  for (const entry of diff.entries.filter((item) => item.meaningful)) {
    if (entry.path.includes("timeframe")) naturalNames.add("시간봉");
    else if (entry.path.includes("selectedSpaceIds") || entry.path.includes("patterns")) naturalNames.add("패턴 조합");
    else if (entry.path.includes("symbol")) naturalNames.add("대상 종목");
    else if (entry.path.includes("toolId")) naturalNames.add("실행 순서");
    else naturalNames.add("탐색 조건");
  }
  const fields = [...naturalNames];
  return {
    available: true,
    meaningfulChanged: diff.meaningfulChanged,
    summaryKo: diff.meaningfulChanged
      ? `이전 계획과 비교해 ${fields.join("·") || "탐색 조건"}이 달라졌습니다. 변경된 계획은 다시 승인이 필요합니다.`
      : "표시 방식만 달라졌고 실제 실행 조건은 같습니다. 기존 승인은 그대로 유효합니다.",
  };
}
