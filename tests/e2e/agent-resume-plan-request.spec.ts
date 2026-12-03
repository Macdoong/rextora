import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { createPlanV2, approvePlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration";
import { mutateTaskLedger } from "../../src/lib/rextora/agent/v2/tasks/taskStore";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  createStrategySearchJobApi,
  markSearchJobInterrupted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk resume affordance creates an approval plan without resuming Search", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const searchRoot = path.join(dataRoot, "strategy-search");
  const taskRoot = path.join(dataRoot, "agent-tasks");
  fs.mkdirSync(searchRoot, { recursive: true });
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_AGENT_TASKS_DIR = taskRoot;

  const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
  const job = createStrategySearchJobApi(draft.createBody, {
    rootDir: searchRoot,
    ownerUserId,
  });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobInterrupted(job.id, { rootDir: searchRoot });

  const clientSessionId = `agent_resume_plan_${Math.random().toString(36).slice(2, 10)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "기존 Search 재개 승인 요청 검증",
    steps: [{
      stepId: "resume_search",
      toolId: "search.start",
      arguments: { jobId: job.id },
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  const task = createTaskFromPlan(plan, `resume-plan-request:${job.id}`).task;
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((item) => item.taskId === task.taskId
      ? {
          ...item,
          state: "monitoring",
          engineRefs: { ...item.engineRefs, searchJobId: job.id },
          updatedAt: new Date().toISOString(),
        }
      : item),
  }));

  await page.addInitScript(({ sessionKey, sessionValue, jobKey, jobValue }) => {
    localStorage.setItem(sessionKey, sessionValue);
    localStorage.setItem(jobKey, jobValue);
  }, {
    sessionKey: "rextora.agent.v2.sessionId",
    sessionValue: clientSessionId,
    jobKey: "rextora.strategySearch.selectedJobId",
    jobValue: job.id,
  });

  let resumeRequests = 0;
  let searchCreateRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith(`/api/rextora/strategy-search/${encodeURIComponent(job.id)}/resume`)) {
      resumeRequests += 1;
    }
    if (request.method() === "POST" && request.url().endsWith("/api/rextora/strategy-search")) {
      searchCreateRequests += 1;
    }
  });

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-details-toggle").click();
  await expect(panel.getByTestId("agent-engine-status-search")).toHaveText("중단됨");

  const prompt = "현재 저장된 전략 탐색을 재개해줘. 실행 계획만 준비하고, 내가 승인하기 전까지 실행은 시작하지 마.";
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === prompt,
  );
  await panel.getByTestId("agent-search-resume-plan-request").click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    intentType?: string;
    proposedAction?: {
      actionType?: string;
      summary?: string;
      jobId?: string | null;
      requiresApproval?: boolean;
      parameters?: {
        toolPlan?: Array<{
          toolId?: string;
          requiresApproval?: boolean;
          arguments?: { jobId?: string };
        }>;
      };
    } | null;
    entityMemory?: {
      pendingProposedAction?: {
        actionType?: string;
        jobId?: string | null;
        requiresApproval?: boolean;
      } | null;
    };
  };
  const approval = body.entityMemory?.pendingProposedAction;
  expect(body.intentType).toBe("search_resume_request");
  expect(body.proposedAction?.summary).toMatch(/재개|중단/);
  expect(body.proposedAction?.requiresApproval).toBe(true);
  expect(body.proposedAction?.jobId).toBe(job.id);
  expect(body.proposedAction?.parameters?.toolPlan).toMatchObject([{
    toolId: "search.start",
    arguments: { jobId: job.id },
    requiresApproval: true,
  }]);
  expect(approval?.requiresApproval).toBe(true);
  expect(approval?.actionType).toBe("prepare_search_plan");
  expect(approval?.jobId).toBe(job.id);
  await expect(panel.getByTestId("agent-approval-center")).toBeVisible();
  await expect(panel.getByTestId("agent-approval-center")).toContainText(/재개|중단/);

  const current = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(job.id)}`);
  expect(current.ok()).toBe(true);
  const currentBody = await current.json() as { data?: { status?: string } };
  expect(currentBody.data?.status).toBe("interrupted");
  expect(resumeRequests).toBe(0);
  expect(searchCreateRequests).toBe(0);
});
