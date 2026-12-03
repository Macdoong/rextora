import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

let backtestsIndexBackup: {
  filePath: string;
  existed: boolean;
  contents: Buffer | null;
  mode: number | null;
} | null = null;

test.afterEach(() => {
  if (!backtestsIndexBackup) return;
  const backup = backtestsIndexBackup;
  backtestsIndexBackup = null;
  if (backup.existed && backup.contents) {
    fs.writeFileSync(backup.filePath, backup.contents, {
      mode: backup.mode ?? undefined,
    });
  } else if (fs.existsSync(backup.filePath)) {
    fs.unlinkSync(backup.filePath);
  }
});

test("unreadable saved evidence is explicit in onboarding and AI Desk", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data", "rextora"));

  const backtestsDir = path.join(dataRoot, "backtests");
  fs.mkdirSync(backtestsDir, { recursive: true });
  const backtestsIndexPath = path.join(backtestsDir, "index.json");
  const backtestsIndexExists = fs.existsSync(backtestsIndexPath);
  backtestsIndexBackup = {
    filePath: backtestsIndexPath,
    existed: backtestsIndexExists,
    contents: backtestsIndexExists ? fs.readFileSync(backtestsIndexPath) : null,
    mode: backtestsIndexExists ? fs.statSync(backtestsIndexPath).mode : null,
  };
  fs.writeFileSync(backtestsIndexPath, "{ invalid isolated fixture");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const statusResponse = await page.request.get(`${origin}/api/rextora/first-run`);
  expect(statusResponse.ok()).toBe(true);
  const statusBody = await statusResponse.json();
  expect(statusBody.data?.status).toMatchObject({
    mode: "UNAVAILABLE",
    evidenceReadStatus: "unavailable",
  });
  expect(statusBody.data.status.readErrorSources).toContain("backtest_store");

  await page.goto("/dashboard");
  const unavailableBanner = page.getByTestId("first-run-evidence-unavailable");
  await expect(unavailableBanner).toBeVisible();
  await expect(unavailableBanner).toContainText("비어 있는지 판단할 수 없습니다");
  await expect(page.getByTestId("first-run-demo-cta")).toHaveCount(0);
  await expect(page.getByTestId("first-run-real-cta")).toHaveCount(0);

  await page.goto("/ai-desk");
  const workspace = page.locator(
    '[data-testid="dashboard-agent-workspace"][data-agent-variant="workspace"]',
  );
  await expect(workspace).toBeVisible();
  const input = workspace.getByRole("textbox", { name: "에이전트에게 질문" });
  const query = "현재 연구 상태와 다음에 진행할 일을 알려주세요.";
  await input.fill(query);
  const send = workspace.getByRole("button", { name: "전송" });
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await send.click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const responseBody = await response.json();
  const safeAgentEvidence = {
    intentType: responseBody.intentType,
    conversationRoute: responseBody.conversationRoute ? {
      mode: responseBody.conversationRoute.mode,
      topic: responseBody.conversationRoute.topic,
      reason: responseBody.conversationRoute.reason,
      legacyIntent: responseBody.conversationRoute.legacyIntent,
    } : null,
    lifecycleStage: responseBody.lifecycleStage,
    conclusionKo: responseBody.conclusionKo,
    explanationKo: responseBody.explanationKo,
    workspace: responseBody.workspace ? {
      stage: responseBody.workspace.stage,
      evidenceReadStatus: responseBody.workspace.evidenceReadStatus,
      evidenceNoteKo: responseBody.workspace.evidenceNoteKo,
    } : null,
    facts: (responseBody.facts ?? []).map((fact: { labelKo?: string; value?: string }) => ({
      labelKo: fact.labelKo,
      value: fact.value,
    })),
  };
  expect(safeAgentEvidence, JSON.stringify(safeAgentEvidence)).toMatchObject({
    lifecycleStage: "unknown",
    workspace: { stage: "unknown" },
  });
  expect(["partial", "unavailable"]).toContain(
    safeAgentEvidence.workspace?.evidenceReadStatus,
  );
  expect(safeAgentEvidence.workspace?.evidenceNoteKo).toMatch(/읽지 못|확인할 수 없/);
  const lastTurn = workspace.getByTestId("agent-message-turn").last();
  await expect(lastTurn).toContainText("저장된 연구 근거를 읽을 수 없어");
  await expect(lastTurn).not.toContainText("데모로 둘러보기");
  await expect(lastTurn).not.toContainText("전략 탐색 시작");
});
