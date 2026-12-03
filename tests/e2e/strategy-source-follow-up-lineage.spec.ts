import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("strategy-source follow-up persists the owner-authorized canonical identity before execution", async ({ page }) => {
  test.setTimeout(30_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: "격리된 후속 탐색 원본", strategyType: "safe_params", timeframe: "15m" },
    headers: {
      Origin: origin,
      "Idempotency-Key": `e2e-strategy-source-${randomUUID()}`,
    },
  });
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; strategyHash?: string; paramsHash?: string; ownerUserId?: string; name?: string };
  };
  const strategyId = strategyBody.data?.id;
  expect(strategyId).toBeTruthy();
  expect(strategyBody.data?.ownerUserId).toBe(ownerUserId);

  const proposalResponse = await page.request.post(`${origin}/api/rextora/strategy-search/follow-up`, {
    data: { source: "strategy", strategyId },
    headers: { Origin: origin },
  });
  expect(proposalResponse.ok(), await proposalResponse.text()).toBe(true);
  const proposal = await proposalResponse.json() as {
    data?: { suggestedCreateJobBody?: Record<string, unknown> };
  };
  const createBody = proposal.data?.suggestedCreateJobBody;
  expect(createBody?.autoStart).toBe(false);
  expect(createBody?.researchBasis).toMatchObject({
    source: "strategy",
    strategyId,
    strategyHash: strategyBody.data?.strategyHash,
    paramsHash: strategyBody.data?.paramsHash,
  });

  const createResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: {
      Origin: origin,
      "Idempotency-Key": `e2e-strategy-follow-up-create-${randomUUID()}`,
    },
  });
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const created = await createResponse.json() as {
    data?: { id?: string; status?: string; ownerUserId?: string; executionActive?: boolean };
  };
  const jobId = created.data?.id;
  expect(created.data).toMatchObject({
    status: "queued",
    ownerUserId,
    executionActive: false,
  });

  const planPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.plan.json`);
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as {
    strategyResearchBasis?: Record<string, unknown>;
  };
  expect(plan.strategyResearchBasis).toMatchObject({
    source: "strategy",
    strategyId,
    strategyHash: strategyBody.data?.strategyHash,
    paramsHash: strategyBody.data?.paramsHash,
    sourceOwnerUserId: ownerUserId,
    strategyName: strategyBody.data?.name,
  });

  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  await page.reload();
  const persistedJob = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(persistedJob.ok(), await persistedJob.text()).toBe(true);
  const persisted = await persistedJob.json() as { data?: { id?: string; status?: string; ownerUserId?: string } };
  expect(persisted.data).toMatchObject({ id: jobId, status: "queued", ownerUserId });
});
