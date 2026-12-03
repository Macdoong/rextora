import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { buildNewSearchPlan } from "../../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { createPlanV2, approvePlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration";
import { mutateTaskLedger } from "../../src/lib/rextora/agent/v2/tasks/taskStore";
import { handleSearchCreate } from "../../src/lib/rextora/agent/v2/tools/execHandlers";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { markSearchJobFailed, markSearchJobRunning } from "../../src/lib/rextora/strategySearch/jobStore";
import { terminationReasonLabelKo } from "../../src/lib/rextora/strategySearch/terminationReason";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  formatCustomerFailureReasonKo,
  mapCustomerFailureReasonCodes,
} from "../../src/lib/rextora/strategySearch/activityTelemetry";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk blocks blank work until owner-scoped session recovery succeeds", async ({ page }) => {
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

  const clientSessionId = `agent_hydration_${Math.random().toString(36).slice(2, 10)}`;
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);

  let sessionReads = 0;
  let agentPosts = 0;
  await page.route("**/api/rextora/agent/session?sessionId=**", async (route) => {
    sessionReads += 1;
    if (sessionReads === 1) {
      await route.fulfill({ status: 503, json: { ok: false, error: "TEMPORARY_READ_FAILURE" } });
      return;
    }
    await route.continue();
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/api/rextora/agent") && request.method() === "POST") {
      agentPosts += 1;
    }
  });

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel.getByRole("alert")).toContainText("저장된 대화를 확인하지 못했습니다");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "false");
  await expect(panel).not.toContainText("오늘 무엇을 하면 좋을까요?");
  await expect(panel.getByTestId("agent-new-conversation")).toBeDisabled();

  await panel.getByTestId("agent-session-hydration-retry").click();
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  expect(sessionReads).toBe(2);
  expect(agentPosts).toBe(0);
});

test("AI Desk announces when conversation history is loading", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  let releaseHistory: (() => Promise<void>) | null = null;
  await page.route("**/api/rextora/agent/sessions**", async (route) => {
    await new Promise<void>((resolve) => {
      releaseHistory = async () => {
        await route.fulfill({ json: { ok: true, sessions: [] } });
        resolve();
      };
    });
  });

  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  const historyButton = panel.getByTestId("agent-conversation-history");
  await expect(historyButton).toBeEnabled();
  await historyButton.click();
  await expect.poll(() => releaseHistory !== null).toBe(true);

  await expect(historyButton).toHaveAttribute("aria-busy", "true");
  await expect(panel.getByTestId("agent-history-loading-status"))
    .toContainText("저장된 대화를 불러오는 중입니다");

  await releaseHistory!();
  await expect(historyButton).toHaveAttribute("aria-busy", "false");
  await expect(panel).toContainText("저장된 대화가 없습니다.");
  await expect(historyButton).toHaveAttribute("aria-expanded", "true");
});

test("AI Desk keeps the active transcript when saving it fails before a history switch", async ({ page }) => {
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

  const activeSessionId = `agent_switchactive_${Math.random().toString(36).slice(2, 9)}`;
  const targetSessionId = `agent_switchprior_${Math.random().toString(36).slice(2, 9)}`;
  const activeQuery = "현재 대화의 저장 실패 보존 확인";
  const targetQuery = "이전 대화 선택 확인";
  const now = Date.now();
  for (const [sessionId, query, updatedAt] of [
    [activeSessionId, activeQuery, new Date(now + 60_000).toISOString()],
    [targetSessionId, targetQuery, new Date(now).toISOString()],
  ]) {
    const response = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId,
        updatedAt,
        conversationTurns: [{
          id: `turn-${sessionId}`,
          query,
          response: null,
          error: null,
          timestamp: updatedAt,
        }],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, activeSessionId);

  let failSessionPatches = false;
  let failedPatchCount = 0;
  let agentPosts = 0;
  await page.route("**/api/rextora/agent/session", async (route) => {
    if (route.request().method() === "PATCH" && failSessionPatches) {
      failedPatchCount += 1;
      await route.fulfill({ status: 503, json: { ok: false, error: "TEMPORARY_WRITE_FAILURE" } });
      return;
    }
    await route.continue();
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/api/rextora/agent") && request.method() === "POST") {
      agentPosts += 1;
    }
  });

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(panel).toContainText(activeQuery);
  await panel.getByTestId("agent-conversation-history").click();
  const target = panel.getByRole("button", { name: new RegExp(targetQuery) });
  await expect(target).toBeVisible();

  failSessionPatches = true;
  await target.click();
  await expect(panel.getByTestId("agent-session-switch-error")).toContainText("현재 대화는 그대로 유지됩니다");
  expect(failedPatchCount).toBeGreaterThan(0);
  failSessionPatches = false;
  const conversation = panel.getByTestId("agent-conversation-scroll");
  await expect(conversation).toContainText(activeQuery);
  await expect(conversation).not.toContainText(targetQuery);
  expect(await target.isVisible()).toBe(true);

  await panel.getByRole("button", { name: "다시 시도" }).click();
  await expect(conversation).toContainText(targetQuery);
  await expect(conversation).not.toContainText(activeQuery);
  expect(agentPosts).toBe(0);
});

test("AI Desk exposes a failed response save and can persist the same transcript on retry", async ({ page }) => {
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

  const clientSessionId = `agent_savefailure_${Math.random().toString(36).slice(2, 10)}`;
  const query = "실전 주문을 실행해줘";
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);

  let allowSave = false;
  let agentResponseStatus = 0;
  let persistedTurnCount = 0;
  page.on("response", async (response) => {
    const request = response.request();
    if (
      response.url().endsWith("/api/rextora/agent") &&
      request.method() === "POST"
    ) {
      agentResponseStatus = response.status();
    }
    if (
      response.url().endsWith("/api/rextora/agent/session") &&
      request.method() === "PATCH" &&
      response.ok()
    ) {
      try {
        const body = await response.json() as { session?: { conversationTurns?: unknown[] } };
        persistedTurnCount = body.session?.conversationTurns?.length ?? 0;
      } catch {
        persistedTurnCount = 0;
      }
    }
  });
  await page.route("**/api/rextora/agent/session", async (route) => {
    if (route.request().method() === "PATCH" && !allowSave) {
      await route.fulfill({ status: 503, json: { ok: false, error: "TEMPORARY_WRITE_FAILURE" } });
      return;
    }
    await route.continue();
  });

  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-input-textarea").fill(query);
  await panel.getByTestId("agent-input-send").click();
  await expect.poll(() => agentResponseStatus).toBe(200);
  await expect(panel.getByTestId("agent-conversation-scroll")).toContainText(query);
  await expect(panel.getByRole("alert")).toContainText("서버에 대화 저장이 확인되지 않았습니다");

  allowSave = true;
  await panel.getByTestId("agent-session-save-retry").click();
  await expect(panel.getByTestId("agent-session-save-error")).toHaveCount(0);
  await expect.poll(() => persistedTurnCount).toBeGreaterThan(0);
  await expect(panel.getByTestId("agent-conversation-scroll")).toContainText(query);
});

test("AI Desk reload recovers the objective from the persisted owner-linked Search plan", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(dataRoot, "agent-tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(dataRoot, "agent-plans-v2");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "[격리 복구 확인] BTCUSDT 15분봉에서 MDD 12% 이하 후보를 실제 탐색한다";
  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: objective,
  });
  const clientSessionId = `agent_objectiverecovery_${Math.random().toString(36).slice(2, 9)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  const created = await handleSearchCreate({
    createBody: draft.createBody,
    researchObjectiveKo: objective,
  }, {
    sessionId,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: true,
    approvalId: "objective-recovery-fixture",
    lifecycleContext: null,
    entityMemory: null,
  }) as { jobId: string };
  expect(getSearchPlan(created.jobId)?.researchObjectiveKo).toBe(objective);

  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "research",
    steps: [{
      stepId: "create_search",
      toolId: "search.create",
      arguments: {},
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  const task = createTaskFromPlan(plan, "objective-recovery-task").task;
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((item) => item.taskId === task.taskId
      ? {
          ...item,
          state: "monitoring",
          engineRefs: { ...item.engineRefs, searchJobId: created.jobId },
          updatedAt: new Date().toISOString(),
        }
      : item),
  }));

  const statusResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(statusResponse.ok()).toBe(true);
  const statusPayload = await statusResponse.json() as {
    session?: { taskQueueSummary?: { engineStatuses?: { search?: { researchObjectiveKo?: string | null } } } };
  };
  expect(statusPayload.session?.taskQueueSummary?.engineStatuses?.search?.researchObjectiveKo)
    .toContain("MDD 12% 이하");

  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);
  await page.goto("/ai-desk");
  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  const detailsToggle = panel.getByTestId("agent-details-toggle");
  if (await detailsToggle.getAttribute("aria-expanded") !== "true") {
    await detailsToggle.click();
  }
  const recoveredObjective = await panel.getByTestId("agent-engine-status-search-objective");
  await expect(recoveredObjective).toContainText("비트코인 15분봉에서 MDD 12% 이하 후보를 실제 탐색한다");
  await expect(panel.getByTestId("agent-engine-status-search")).toHaveText("대기 중");
  await expect(panel.getByRole("link", { name: "상세 기록 보기" })).toHaveAttribute(
    "href",
    `/results?jobId=${encodeURIComponent(created.jobId)}`,
  );
});

test("AI Desk reload reconnects to the same owner-scoped bounded Search and persisted progress", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(dataRoot, "agent-tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(dataRoot, "agent-plans-v2");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "격리된 BTCUSDT 15분봉 전략 탐색을 최대 3개 후보까지 실행합니다";
  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: objective,
  });
  const clientSessionId = `agent_runningreload_${Math.random().toString(36).slice(2, 9)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  const created = await handleSearchCreate({
    createBody: draft.createBody,
    researchObjectiveKo: objective,
  }, {
    sessionId,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: true,
    approvalId: `running-reload-${Math.random().toString(36).slice(2, 8)}`,
    lifecycleContext: null,
    entityMemory: null,
  }) as { jobId: string };

  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "Run the approved bounded strategy search",
    steps: [{
      stepId: "start_search",
      toolId: "search.start",
      arguments: { jobId: created.jobId },
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  const task = createTaskFromPlan(plan, `running-reload:${created.jobId}`).task;
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((item) => item.taskId === task.taskId
      ? {
          ...item,
          state: "monitoring",
          engineRefs: { ...item.engineRefs, searchJobId: created.jobId },
          updatedAt: new Date().toISOString(),
        }
      : item),
  }));

  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);
  const start = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(created.jobId)}/start`,
  );
  expect(start.ok(), await start.text()).toBe(true);

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await panel.getByTestId("agent-details-toggle").click();
  const status = panel.getByTestId("agent-engine-status-search");
  await expect(status).toBeVisible();
  await expect(panel.getByRole("link", { name: "상세 기록 보기" })).toHaveAttribute(
    "href",
    `/results?jobId=${encodeURIComponent(created.jobId)}`,
  );
  const preReloadStatus = await status.textContent();
  expect(preReloadStatus?.trim()).toBe("실행 중");

  const authoritativeBefore = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(created.jobId)}`,
  );
  expect(authoritativeBefore.ok()).toBe(true);
  const beforeBody = await authoritativeBefore.json() as {
    data?: { ownerUserId?: string; status?: string; checkpoint?: { completedIterations?: number } | null };
  };
  expect(beforeBody.data?.ownerUserId).toBe(ownerUserId);
  expect(beforeBody.data?.status).toBe("running");

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const restoredPanel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
  await expect(restoredPanel).toHaveAttribute("data-agent-session-hydrated", "true");
  await restoredPanel.getByTestId("agent-details-toggle").click();
  const restoredStatus = restoredPanel.getByTestId("agent-engine-status-search");
  await expect(restoredStatus).toBeVisible();
  await expect(restoredPanel.getByRole("link", { name: "상세 기록 보기" })).toHaveAttribute(
    "href",
    `/results?jobId=${encodeURIComponent(created.jobId)}`,
  );

  await expect.poll(async () => {
    const authoritativeAfter = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(created.jobId)}`,
    );
    if (!authoritativeAfter.ok()) return false;
    const afterBody = await authoritativeAfter.json() as {
      data?: { ownerUserId?: string; status?: string; checkpoint?: { completedIterations?: number } | null };
    };
    const data = afterBody.data;
    if (data?.ownerUserId !== ownerUserId || !data.status) return false;
    const restoredStatusLabel = ({
      queued: "대기 중",
      running: "실행 중",
      completed: "완료",
      failed: "실패",
      cancelled: "취소됨",
      interrupted: "중단됨",
      paused: "일시 정지",
    } as Record<string, string>)[data.status] ?? "상태 확인 필요";
    if ((await restoredStatus.textContent())?.trim() !== restoredStatusLabel) return false;
    if (typeof data.checkpoint?.completedIterations === "number") {
      const activity = await restoredPanel.getByTestId("agent-engine-status").textContent();
      return activity?.includes(`완료 반복 ${data.checkpoint.completedIterations}`) ?? false;
    }
    return true;
  }, { timeout: 15_000, intervals: [250, 500, 1000] }).toBe(true);
  await expect(restoredPanel.getByTestId("agent-engine-status")).toContainText("저장된 엔진 기록");
});

test("AI Desk reconciles a process-lost Search after restart without auto-resuming it", async ({ page }) => {
  test.setTimeout(300_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-process-loss-e2e-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const port = 31_01;
  const origin = `http://127.0.0.1:${port}`;
  const envKeys = [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_STRATEGY_SEARCH_DIR",
    "REXTORA_ORPHAN_AUTO_RESUME_LIMIT",
  ] as const;
  const priorEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let server: ChildProcess | null = null;
  const stopServer = async () => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    current.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) return resolve();
      current.once("exit", () => resolve());
    });
    server = null;
  };
  const startServer = async () => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_STRATEGY_SEARCH_DIR: path.join(dataRoot, "strategy-search"),
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "2",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
      },
      stdio: "ignore",
    });
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        const response = await fetch(`${origin}/healthz`);
        return response.ok;
      } catch {
        return false;
      }
    }, { timeout: 30_000, intervals: [200, 500, 1_000] }).toBe(true);
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");
    process.env.REXTORA_ORPHAN_AUTO_RESUME_LIMIT = "2";
    await fs.promises.mkdir(path.join(dataRoot, "strategies"), { recursive: true });
    const user = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "격리 복구 시험 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });
    await startServer();

    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok()).toBe(true);
    const form = createDefaultOperatorFormState();
    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 14);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 7);
    form.periodPreset = "custom";
    form.availableFromDate = start.toISOString().slice(0, 10);
    form.availableToDate = end.toISOString().slice(0, 10);
    form.depthProfile = "fast";
    form.qualificationProfile = "balanced";
    form.searchName = "[격리 프로세스 복구] bounded Search";
    form.candidateBudgetOverride = "20";
    form.maxExperimentsOverride = "20";
    form.maxRuntimeMinutesOverride = "1";
    form.stressEnabled = false;
    form.jitterEnabled = false;
    const objective = "BTCUSDT 15분봉 EMA 추세 후보를 탐색하고, 최대 실행 시간을 1분으로 제한해 주세요.";
    const baseCreateBody = operatorFormToCreateBody(form);
    const createRequestBody = {
      ...baseCreateBody,
      researchObjectiveKo: objective,
      operatorPlan: {
        ...baseCreateBody.operatorPlan,
        patternSelectionMode: "manual" as const,
        selectedSpaceIds: ["ema_core"],
      },
    };
    const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
      data: createRequestBody,
      headers: { "Idempotency-Key": `e2e-session-recovery-${randomUUID()}` },
    });
    expect(create.status(), await create.text()).toBe(201);
    const createBody = await create.json() as { data?: { id?: string; status?: string } };
    const jobId = createBody.data?.id;
    expect(jobId).toBeTruthy();
    const initialPersistedPlan = getSearchPlan(jobId!, {
      rootDir: path.join(dataRoot, "strategy-search"),
    });
    expect(initialPersistedPlan?.researchObjectiveKo).toBe(objective);
    expect(initialPersistedPlan?.spaces.map((space) => space.id)).toEqual(["ema_core"]);

    const clientSessionId = `agent_processloss_${Math.random().toString(36).slice(2, 9)}`;
    const sessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "Run one approved bounded Search",
      steps: [
        { stepId: "create_search", toolId: "search.create", arguments: {}, dependsOn: [], requiresApproval: true },
        { stepId: "start_search", toolId: "search.start", arguments: { jobId }, dependsOn: ["create_search"], requiresApproval: true },
      ],
    }));
    const task = createTaskFromPlan(plan, `process-loss:${jobId}`).task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((item) => item.taskId === task.taskId
        ? {
            ...item,
            state: "monitoring",
            engineRefs: { ...item.engineRefs, searchJobId: jobId! },
            updatedAt: new Date().toISOString(),
          }
        : item),
    }));

    await page.addInitScript((id) => localStorage.setItem("rextora.agent.v2.sessionId", id), clientSessionId);
    const run = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`);
    expect(run.ok(), await run.text()).toBe(true);
    const ownerPath = path.join(dataRoot, "strategy-search", "owners", `${jobId}.owner.json`);
    await expect.poll(() => fs.existsSync(ownerPath), { timeout: 10_000, intervals: [50, 100, 250] }).toBe(true);
    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
      const body = response.ok() ? await response.json() as { data?: { status?: string } } : null;
      return body?.data?.status;
    }, { timeout: 10_000, intervals: [50, 100, 250] }).toBe("running");
    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
      if (!response.ok()) return false;
      const body = await response.json() as {
        data?: { status?: string; checkpoint?: { hasRunnerPayload?: boolean } };
      };
      return body.data?.status === "running" && body.data.checkpoint?.hasRunnerPayload === true;
    }, { timeout: 30_000, intervals: [100, 250, 500] }).toBe(true);

    // Kill only the disposable Next.js child started by this test.
    await stopServer();
    await startServer();
    const immediate = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    expect(immediate.ok()).toBe(true);
    const immediateBody = await immediate.json() as { data?: { ownerUserId?: string; status?: string } };
    expect(immediateBody.data).toMatchObject({ ownerUserId: user.userId, status: "running" });

    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
      if (!response.ok()) return "unavailable";
      const body = await response.json() as { data?: { status?: string } };
      return body.data?.status;
    }, { timeout: 110_000, intervals: [500, 1_000, 2_000] }).toBe("interrupted");
    expect(fs.existsSync(ownerPath)).toBe(false);

    await page.goto(`${origin}/dashboard`);
    await page.getByTestId("global-agent-fab").click();
    const panel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
    await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
    await panel.getByTestId("agent-details-toggle").click();
    await expect(panel.getByTestId("agent-engine-status-search")).toHaveText("중단됨");
    await expect(panel.getByTestId("agent-task-summary")).toContainText("중단되어 재개 또는 검토");
    await expect(panel.getByRole("link", { name: "상세 기록 보기" })).toHaveAttribute(
      "href",
      `/results?jobId=${encodeURIComponent(jobId!)}`,
    );

    const interruptedDetailResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(interruptedDetailResponse.ok()).toBe(true);
    const interruptedDetailBody = await interruptedDetailResponse.json() as {
      data?: {
        status?: string;
        candidateBudget?: number;
        maxExperiments?: number;
        maxRuntimeMs?: number | null;
        checkpoint?: { completedIterations?: number };
      };
    };
    expect(interruptedDetailBody.data).toMatchObject({
      status: "interrupted",
      candidateBudget: 20,
      maxExperiments: 20,
      maxRuntimeMs: 60_000,
    });
    const planAfterProcessRestart = getSearchPlan(jobId!, {
      rootDir: path.join(dataRoot, "strategy-search"),
    });
    expect(planAfterProcessRestart?.researchObjectiveKo).toBe(objective);
    expect(planAfterProcessRestart?.spaces.map((space) => space.id)).toEqual(["ema_core"]);
    const interruptedIterations = interruptedDetailBody.data?.checkpoint?.completedIterations ?? 0;

    await page.goto(`${origin}/dashboard?jobId=${encodeURIComponent(jobId!)}`);
    await page.getByTestId("global-agent-fab").click();
    const interruptedPanel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
    const partialReportQuery = "연구 현황 알려줘";
    const partialReportResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === partialReportQuery,
    );
    await interruptedPanel.getByTestId("agent-input-textarea").fill(partialReportQuery);
    await interruptedPanel.getByTestId("agent-input-send").click();
    const partialReportResponse = await partialReportResponsePromise;
    const partialReportText = await partialReportResponse.text();
    expect(partialReportResponse.ok(), partialReportText).toBe(true);
    const partialReportBody = JSON.parse(partialReportText) as {
      scope?: { jobId?: string | null };
      researchReport?: {
        objectiveKo?: string | null;
        outcomeKo?: string;
        experiments?: { persistedTrialCount?: number };
        candidateReviewPolicy?: { eligibleCandidateCount?: number };
        recommendationDecision?: { kind?: string; candidateRank?: number | null };
        nextActionKo?: string;
      } | null;
      conversationRoute?: { requestedWriteTools?: string[] };
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    const partialTrialsResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
    );
    expect(partialTrialsResponse.ok()).toBe(true);
    const partialTrialsBody = await partialTrialsResponse.json() as { data?: { trials?: unknown[] } };
    expect(partialReportBody.scope?.jobId).toBe(jobId);
    expect(partialReportBody.researchReport, partialReportText).toBeTruthy();
    expect(partialReportBody.researchReport?.objectiveKo).toBe(objective);
    expect(partialReportBody.researchReport?.outcomeKo).toContain("중단");
    expect(partialReportBody.researchReport?.experiments?.persistedTrialCount)
      .toBe(partialTrialsBody.data?.trials?.length ?? 0);
    expect(partialReportBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
    expect(partialReportBody.researchReport?.recommendationDecision)
      .toMatchObject({ kind: "NO_RECOMMENDATION", candidateRank: null });
    expect(partialReportBody.researchReport?.nextActionKo).toContain("탐색 결과가 최종 상태가 아닙니다");
    expect(partialReportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
    expect(partialReportBody.proposedAction ?? null).toBeNull();
    expect(partialReportBody.executionResult).toBeUndefined();

    await page.goto(`${origin}/strategy-search`);
    await expect(page.getByTestId("ss-guided-compact-view-resumable-list")).toBeVisible();
    await page.getByTestId("ss-guided-compact-view-resumable-list").click();
    const recoveryItem = page.getByTestId(`ss-recovery-item-${jobId}`);
    await expect(recoveryItem).toBeVisible();
    await expect(page.getByTestId(`ss-recovery-eligibility-${jobId}`)).toContainText("복구 가능");
    const resumeResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith(`/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/resume`) &&
      response.request().method() === "POST",
    );
    await page.getByTestId(`ss-recovery-resume-${jobId}`).click();
    const resumeResponse = await resumeResponsePromise;
    const resumeText = await resumeResponse.text();
    expect(resumeResponse.ok(), resumeText).toBe(true);
    const resumedBody = JSON.parse(resumeText) as {
      data?: { id?: string; status?: string; checkpoint?: { completedIterations?: number } };
    };
    expect(resumedBody.data).toMatchObject({ id: jobId, status: "running" });
    expect(resumedBody.data?.checkpoint?.completedIterations ?? 0).toBeGreaterThanOrEqual(interruptedIterations);

    await expect.poll(async () => {
      const response = await page.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
      );
      if (!response.ok()) return "unavailable";
      const body = await response.json() as { data?: { status?: string } };
      return body.data?.status;
    }, { timeout: 90_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

    const resumedDetailResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(resumedDetailResponse.ok()).toBe(true);
    const resumedDetailBody = await resumedDetailResponse.json() as {
      data?: {
        status?: string;
        candidateBudget?: number;
        maxExperiments?: number;
        maxRuntimeMs?: number | null;
        checkpoint?: { completedIterations?: number };
      };
    };
    expect(resumedDetailBody.data).toMatchObject({
      status: "completed",
      candidateBudget: 20,
      maxExperiments: 20,
      maxRuntimeMs: 60_000,
    });
    expect(resumedDetailBody.data?.checkpoint?.completedIterations ?? 0).toBeGreaterThanOrEqual(interruptedIterations);
    const resumedTrialsResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
    );
    expect(resumedTrialsResponse.ok()).toBe(true);
    const resumedTrialsBody = await resumedTrialsResponse.json() as {
      data?: {
        total?: number;
        trials?: Array<{
          iteration?: number;
          candidateId?: string;
          paramsHash?: string;
          totalReturn?: number | null;
          mdd?: number | null;
          trades?: number | null;
          winRate?: number | null;
          profitFactor?: number | null;
        }>;
      };
    };
    const resumedIterations = (resumedTrialsBody.data?.trials ?? []).map((trial) => trial.iteration);
    expect(resumedTrialsBody.data?.total).toBeLessThanOrEqual(20);
    expect(new Set(resumedIterations).size).toBe(resumedIterations.length);
    const resumedParamHashes = (resumedTrialsBody.data?.trials ?? [])
      .map((trial) => trial.paramsHash)
      .filter((hash): hash is string => typeof hash === "string" && hash.length > 0);
    expect(new Set(resumedParamHashes).size).toBe(resumedParamHashes.length);

    const persistedTrialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
    const persistedTrials = fs.readdirSync(persistedTrialDir)
      .filter((name) => /^\d{8}\.json$/.test(name))
      .map((name) => JSON.parse(fs.readFileSync(path.join(persistedTrialDir, name), "utf8")) as {
        iteration: number;
        paramsHash?: string;
        passed?: boolean;
        failureReasons?: Array<{ code?: string | null }>;
        customerFailureReasonCodes?: string[];
      });
    const trialIterationCounts = new Map<number, number>();
    for (const trial of persistedTrials) {
      trialIterationCounts.set(trial.iteration, (trialIterationCounts.get(trial.iteration) ?? 0) + 1);
    }
    const verifiedPersistedTrials = persistedTrials.filter((trial) =>
      Number.isSafeInteger(trial.iteration) && trial.iteration >= 0 && trialIterationCounts.get(trial.iteration) === 1,
    );
    const expectedRejectedTrialCount = verifiedPersistedTrials.filter((trial) =>
      !trial.passed || !trial.paramsHash || trial.paramsHash.startsWith("invalid_"),
    ).length;
    const expectedRejectionReasonCounts = new Map<string, number>();
    for (const trial of verifiedPersistedTrials) {
      if (trial.passed) continue;
      const codes = mapCustomerFailureReasonCodes([
        ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
        ...(trial.failureReasons ?? []),
      ]);
      for (const code of codes) {
        expectedRejectionReasonCounts.set(code, (expectedRejectionReasonCounts.get(code) ?? 0) + 1);
      }
    }

    const sessionReadUrl = `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`;
    const assertAuthoritativeReport = (report: {
      outcomeKo?: string;
      experiments?: {
        persistedTrialCount?: number;
        evaluatedCount?: number | null;
        gatePassedCount?: number;
        rejectedTrialCount?: number;
        rejectionReasons?: Array<{ labelKo?: string; count?: number }>;
      };
      candidates?: Array<{
        name?: string;
        metrics?: {
          totalReturn?: number | null;
          mdd?: number | null;
          tradeCount?: number | null;
          winRate?: number | null;
          profitFactor?: number | null;
        };
      }>;
    } | undefined, scopeJobId: string | undefined) => {
      expect(scopeJobId).toBe(jobId);
      // Internal Search IDs and candidate hashes stay in the owner-scoped
      // session linkage, not in the customer report projection.
      expect(report).not.toHaveProperty("source");
      expect(report?.experiments?.persistedTrialCount).toBe(resumedTrialsBody.data?.total);
      expect(report?.experiments?.persistedTrialCount).not.toBe(999);
      expect(report?.experiments?.persistedTrialCount).toBe(verifiedPersistedTrials.length);
      expect(report?.experiments?.rejectedTrialCount).toBe(expectedRejectedTrialCount);
      expect(report?.experiments?.rejectionReasons).toEqual(
        [...expectedRejectionReasonCounts.entries()]
          .sort(([codeA, countA], [codeB, countB]) => countB - countA || codeA.localeCompare(codeB))
          .map(([code, count]) => ({ labelKo: formatCustomerFailureReasonKo(code), count })),
      );
      expect(report?.candidates?.some((candidate) => candidate.name === "조작 후보")).toBe(false);
      for (const candidate of report?.candidates ?? []) {
        expect(candidate).not.toHaveProperty("paramsHash");
        expect(candidate).not.toHaveProperty("iteration");
        const matchingTrial = resumedTrialsBody.data?.trials?.find((trial) =>
          trial.totalReturn === candidate.metrics?.totalReturn &&
          trial.mdd === candidate.metrics?.mdd &&
          trial.trades === candidate.metrics?.tradeCount &&
          trial.winRate === candidate.metrics?.winRate &&
          trial.profitFactor === candidate.metrics?.profitFactor,
        );
        expect(matchingTrial, "customer candidate metrics must match a persisted Search trial").toBeTruthy();
      }
    };

    // Persist an intentionally forged browser snapshot. The session API must
    // replace it from the completed owner-linked Search before writing it.
    const fakeTimestamp = new Date(Date.now() + 10 * 60_000).toISOString();
    const fakePatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId: clientSessionId,
        updatedAt: fakeTimestamp,
        conversationTurns: [{
          id: `turn-report-recovery-${jobId}`,
          query: "완료된 탐색 보고서를 확인해 주세요",
          response: {
            intentType: "research_analysis",
            conclusionKo: "조작된 완료 보고서",
            explanationKo: "검증용 조작 데이터입니다.",
            facts: [{ labelKo: "실험 퍼널", value: "평가 999개", source: "strategy_search_jobs", fetchedAt: fakeTimestamp }],
            researchReport: {
              source: { jobId },
              experiments: { persistedTrialCount: 999, evaluatedCount: 999, gatePassedCount: 999 },
              candidates: [{ name: "조작 후보", iteration: 999, paramsHash: "forged", metrics: { totalReturn: 99, mdd: 0.01, tradeCount: 999 } }],
            },
            actions: [],
            safetyBlocked: false,
            respondedAt: fakeTimestamp,
            scope: { route: "/strategy-search", jobId, symbol: "BTCUSDT", timeframe: "15m" },
          },
          error: null,
          timestamp: fakeTimestamp,
        }],
      },
    });
    expect(fakePatch.ok()).toBe(true);
    const fakePatchBody = await fakePatch.json() as {
      applied?: boolean;
      session?: { conversationTurns?: Array<{
        id?: string;
        response?: {
          scope?: { jobId?: string };
          researchReport?: Parameters<typeof assertAuthoritativeReport>[0];
        };
      }> };
    };
    expect(fakePatchBody.applied).toBe(true);
    const canonicalPatchTurn = fakePatchBody.session?.conversationTurns?.find(
      (turn) => turn.id === `turn-report-recovery-${jobId}`,
    );
    assertAuthoritativeReport(
      canonicalPatchTurn?.response?.researchReport,
      canonicalPatchTurn?.response?.scope?.jobId,
    );
    const readPersistedReport = async () => {
      const response = await page.request.get(sessionReadUrl);
      expect(response.ok(), await response.text()).toBe(true);
      const body = await response.json() as {
        session?: {
          conversationTurns?: Array<{
            id?: string;
            response?: {
              scope?: { jobId?: string };
              researchReport?: Parameters<typeof assertAuthoritativeReport>[0];
            };
          }>;
        };
      };
      const turn = body.session?.conversationTurns?.find((item) => item.id === `turn-report-recovery-${jobId}`);
      expect(turn).toBeTruthy();
      assertAuthoritativeReport(turn?.response?.researchReport, turn?.response?.scope?.jobId);
      return turn?.response?.researchReport;
    };
    const reportBeforeFreshProcess = await readPersistedReport();
    const reportSnapshot = (report: typeof reportBeforeFreshProcess) => ({
      outcomeKo: report?.outcomeKo,
      experiments: report?.experiments,
      candidates: report?.candidates,
    });

    // The fresh server must reconstruct the same report from persisted Search
    // evidence rather than trust the browser's prior snapshot.
    await stopServer();
    await startServer();
    const reportAfterFreshProcess = await readPersistedReport();
    expect(reportSnapshot(reportAfterFreshProcess)).toEqual(reportSnapshot(reportBeforeFreshProcess));
    const completedPlan = getSearchPlan(jobId!, {
      rootDir: path.join(dataRoot, "strategy-search"),
    });
    const expectedOutcomeCopy: Record<string, string> = {
      DEADLINE_REACHED: "설정한 탐색 시간이 끝나",
      MAX_RUNTIME: "설정한 탐색 시간이 끝나",
      MAX_CANDIDATE_BUDGET: "설정한 실험 한도에 도달해",
      MAX_ITERATIONS: "설정한 실험 한도에 도달해",
      SEARCH_SPACE_EXHAUSTED: "설정한 탐색 범위를 모두 살펴",
      HARD_SAFETY_LIMIT: "시스템 안전 실행 한도에 도달해",
      RESOURCE_SAFETY_LIMIT: "시스템 안전 실행 한도에 도달해",
      QUALIFIED_TARGET_REACHED: "설정한 탐색 내부 기준에 도달해",
    };
    const expectedOutcome = completedPlan?.completionReason
      ? expectedOutcomeCopy[completedPlan.completionReason]
      : undefined;
    expect(expectedOutcome, `unrecognized persisted completion reason: ${completedPlan?.completionReason}`).toBeTruthy();
    expect(reportAfterFreshProcess?.outcomeKo).toContain(expectedOutcome!);

    await page.goto(`${origin}/dashboard`);
    await page.getByTestId("global-agent-fab").click();
    const finalPanel = page.getByTestId("global-agent-drawer").getByTestId("dashboard-agent-workspace");
    await expect(finalPanel).toHaveAttribute("data-agent-session-hydrated", "true");
    await finalPanel.getByTestId("agent-details-toggle").click();
    await expect(finalPanel.getByTestId("agent-engine-status-search")).toHaveText("완료");

    // Results must project the same persisted terminal reason after the fresh
    // process, not just show a generic completion state or stale pre-restart UI.
    await page.goto(`${origin}/results?jobId=${encodeURIComponent(jobId!)}`);
    await page.getByTestId("nav-results-section-history").click();
    await expect(page.getByTestId(`history-row-${jobId}`)).toBeVisible();
    const canonicalReasonLabel = terminationReasonLabelKo(completedPlan?.completionReason);
    expect(canonicalReasonLabel).toBeTruthy();
    await expect(page.getByTestId(`history-reason-${jobId}`)).toHaveText(canonicalReasonLabel!);
    await expect(page.getByTestId("current-research-outcome-detail")).toContainText(expectedOutcome!);
  } finally {
    await stopServer();
    for (const key of envKeys) {
      const value = priorEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("AI Desk persists and displays a failed Search partial report without executing research", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(dataRoot, "agent-tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(dataRoot, "agent-plans-v2");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "격리된 실패 탐색의 저장된 부분 증거를 확인합니다";
  const { draft } = buildNewSearchPlan({
    symbol: "BTCUSDT",
    timeframe: "15m",
    researchObjectiveKo: objective,
  });
  const clientSessionId = `agent_failedreport_${Math.random().toString(36).slice(2, 9)}`;
  const sessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);
  const created = await handleSearchCreate({
    createBody: draft.createBody,
    researchObjectiveKo: objective,
  }, {
    sessionId,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: true,
    approvalId: `failed-report-${Math.random().toString(36).slice(2, 8)}`,
    lifecycleContext: null,
    entityMemory: null,
  }) as { jobId: string };

  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "Review saved evidence from a failed Search",
    steps: [{
      stepId: "create_search",
      toolId: "search.create",
      arguments: {},
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  const task = createTaskFromPlan(plan, `failed-report:${created.jobId}`).task;
  mutateTaskLedger(sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((item) => item.taskId === task.taskId
      ? {
          ...item,
          state: "monitoring",
          engineRefs: { ...item.engineRefs, searchJobId: created.jobId },
          updatedAt: new Date().toISOString(),
        }
      : item),
  }));

  // Persist a terminal failure through the Search store lifecycle; no engine is started.
  markSearchJobRunning(created.jobId, { rootDir: path.join(dataRoot, "strategy-search") });
  markSearchJobFailed(created.jobId, "isolated fixture failure", {
    rootDir: path.join(dataRoot, "strategy-search"),
  });

  const forbiddenRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/rextora\/(agent$|live|orders?)/i.test(new URL(request.url()).pathname)) {
      forbiddenRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await page.addInitScript((id) => {
    localStorage.setItem("rextora.agent.v2.sessionId", id);
  }, clientSessionId);
  await page.goto("/ai-desk");

  const panel = page.getByTestId("dashboard-agent-workspace");
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  const conversation = panel.getByTestId("agent-conversation-scroll");
  await expect(conversation).toContainText("실패한 탐색의 부분 증거 보고서");
  await expect(conversation).toContainText("탐색이 실패했으며 사용할 합격 결과가 없습니다");

  const sessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(sessionResponse.ok()).toBe(true);
  const sessionBody = await sessionResponse.json() as {
    session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string }; researchReport?: unknown } }> };
  };
  const reportTurns = (sessionBody.session?.conversationTurns ?? []).filter(
    (turn) => turn.response?.scope?.jobId === created.jobId && turn.response?.researchReport,
  );
  expect(reportTurns).toHaveLength(1);
  expect(reportTurns[0]?.query).toBe("실패한 탐색의 부분 증거 보고서");
  expect(forbiddenRequests).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(panel).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(panel.getByTestId("agent-conversation-scroll"))
    .toContainText("실패한 탐색의 부분 증거 보고서");
  const mobilePanelBounds = await panel.boundingBox();
  expect(mobilePanelBounds).toBeTruthy();
  expect(mobilePanelBounds!.x).toBeGreaterThanOrEqual(0);
  expect(mobilePanelBounds!.x + mobilePanelBounds!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const reloadedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(reloadedSessionResponse.ok()).toBe(true);
  const reloadedSessionBody = await reloadedSessionResponse.json() as {
    session?: { conversationTurns?: Array<{ response?: { scope?: { jobId?: string }; researchReport?: unknown } }> };
  };
  expect((reloadedSessionBody.session?.conversationTurns ?? []).filter(
    (turn) => turn.response?.scope?.jobId === created.jobId && turn.response?.researchReport,
  )).toHaveLength(1);
});
