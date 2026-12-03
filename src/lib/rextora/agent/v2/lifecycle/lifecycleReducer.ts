import type { AgentEvent } from "../events/eventTypes";
import { TERMINAL_TASK_STATES, type EmployeeTask, type EmployeeTaskState } from "../tasks/taskTypes";

export function taskStateForEvent(type: AgentEvent["type"]): EmployeeTaskState | null {
  if (["approval.created"].includes(type)) return "awaiting_approval";
  if (["approval.approved", "tool.started", "search.created", "backtest.started"].includes(type)) return "executing";
  if (["paper.prepared"].includes(type)) return "awaiting_approval";
  if (["search.started", "search.progress", "paper.activated"].includes(type)) return "monitoring";
  if (["search.paused", "paper.paused"].includes(type)) return "paused";
  if (type === "paper.risk_halted") return "needs_attention";
  if (type === "search.interrupted") return "interrupted";
  if (["search.completed", "backtest.completed"].includes(type)) return "analyzing";
  if (["strategy.promoted", "paper.stopped"].includes(type)) return "completed";
  if (["search.cancelled", "backtest.cancelled", "approval.cancelled", "approval.expired", "plan.superseded"].includes(type)) return "cancelled";
  if (["tool.failed", "tool.denied", "search.failed", "backtest.failed", "paper.failed"].includes(type)) return "failed";
  return null;
}

export function reduceTaskWithEvent(task: EmployeeTask, event: AgentEvent): EmployeeTask {
  // A persisted approval transition predates execution outcome resolution. It
  // must not rewind a task already marked outcome_unknown by a claimed write
  // receipt after process loss; only authoritative engine reconciliation can
  // resolve that state.
  if (task.state === "outcome_unknown" && ["approval.created", "approval.approved"].includes(event.type)) {
    return task;
  }
  const sameSearch = event.entityId !== null && task.engineRefs.searchJobId === event.entityId;
  const sameBacktest = event.entityId !== null && task.engineRefs.backtestRunId === event.entityId;
  if (
    sameBacktest && event.type.startsWith("backtest.") &&
    TERMINAL_TASK_STATES.has(task.state)
  ) {
    return task;
  }
  const isNonterminalSearchEvent = ["search.created", "search.started", "search.progress", "search.paused", "search.interrupted"].includes(event.type);
  if (
    sameSearch && isNonterminalSearchEvent &&
    (task.state === "analyzing" || TERMINAL_TASK_STATES.has(task.state))
  ) {
    return task;
  }
  if (
    sameSearch && (task.state === "paused" || task.state === "interrupted") &&
    event.type !== "search.started" && event.type !== "search.interrupted"
  ) return task;

  const candidateBacktestStillPlanned = event.type === "strategy.promoted" && task.steps.some((step) =>
    step.toolId === "backtest.run" &&
    step.status !== "completed" && step.status !== "failed" && step.status !== "cancelled",
  );
  const nextState = event.type === "search.cancelled" && !event.taskId && task.steps.some((step) => step.toolId === "search.create")
    ? "executing"
    : candidateBacktestStillPlanned
      ? "executing"
      : taskStateForEvent(event.type);
  const failedSearchJob = event.type === "search.failed" && event.source !== "tool";
  const confirmsSearchCreate = event.entityId !== null && (
    [
      "search.created", "search.started", "search.progress", "search.paused",
      "search.interrupted", "search.completed", "search.cancelled",
    ].includes(event.type) || failedSearchJob
  );
  const confirmsSearchStart = event.entityId !== null && (
    [
      "search.started", "search.progress", "search.paused", "search.interrupted",
      "search.completed", "search.cancelled",
    ].includes(event.type) || failedSearchJob
  );
  const searchCreateSteps = task.steps.filter((step) => step.toolId === "search.create");
  const searchStartSteps = task.steps.filter((step) => step.toolId === "search.start");
  const nextSearchSteps = confirmsSearchCreate || confirmsSearchStart
    ? task.steps.map((step) => {
        const isUniqueSearchStep = step.toolId === "search.create"
          ? confirmsSearchCreate && searchCreateSteps.length === 1
          : step.toolId === "search.start" && confirmsSearchStart && searchStartSteps.length === 1;
        if (
          !isUniqueSearchStep ||
          (step.status !== "pending" && step.status !== "executing")
        ) return step;
        return { ...step, status: "completed" as const, resultRef: event.entityId };
      })
    : task.steps;
  const pendingBacktestSteps = task.steps.filter((step) =>
    step.toolId === "backtest.run" &&
    step.status !== "completed" && step.status !== "failed" && step.status !== "cancelled",
  );
  const reconciledBacktestStatus: "completed" | "failed" | "cancelled" | null = event.type === "backtest.completed"
    ? "completed"
    : event.type === "backtest.failed"
      ? "failed"
      : event.type === "backtest.cancelled"
        ? "cancelled"
        : null;
  const nextSteps = reconciledBacktestStatus && event.entityId && pendingBacktestSteps.length === 1
    ? nextSearchSteps.map((step) => step.stepId === pendingBacktestSteps[0]?.stepId
      ? { ...step, status: reconciledBacktestStatus, resultRef: event.entityId }
      : step)
    : nextSearchSteps;
  const searchJobId = event.type.startsWith("search.") && event.entityId ? event.entityId : task.engineRefs.searchJobId;
  const backtestRunId = event.type.startsWith("backtest.") && event.entityId ? event.entityId : task.engineRefs.backtestRunId;
  const paperSessionId = event.type.startsWith("paper.") && event.entityId ? event.entityId : task.engineRefs.paperSessionId;
  if (!nextState && nextSteps === task.steps && searchJobId === task.engineRefs.searchJobId && backtestRunId === task.engineRefs.backtestRunId && paperSessionId === task.engineRefs.paperSessionId) return task;
  return {
    ...task,
    state: nextState ?? task.state,
    revision: task.revision + 1,
    engineRefs: { searchJobId, backtestRunId, paperSessionId },
    steps: nextSteps,
    updatedAt: event.at,
  };
}
