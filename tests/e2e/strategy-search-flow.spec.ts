import { expect, test, type Route } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

/**
 * Operator Strategy Search UI checks (intercepted API).
 */

type JobStatus =
  | "queued"
  | "running"
  | "paused"
  | "cancelled"
  | "completed"
  | "failed";

function envelope<T>(data: T) {
  return { ok: true, data, meta: { ts: new Date().toISOString() }, error: null };
}

const COMPLETED_DOM_CONSOLE_PATTERNS =
  /hydration error|validateDOMNesting|cannot be a descendant|cannot contain a nested/i;

function attachCompletedDashboardConsoleGuard(
  page: import("@playwright/test").Page,
) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(msg.text());
    }
  });
  return () => {
    const domNesting = errors.filter((e) => COMPLETED_DOM_CONSOLE_PATTERNS.test(e));
    expect(domNesting, domNesting.join("\n")).toEqual([]);
  };
}

function jobDetail(input: {
  id: string;
  status: JobStatus;
  completedIterations?: number;
  maxIterations?: number;
  executionActive?: boolean;
  failureMessage?: string | null;
  searchSpaceExhausted?: boolean;
  completionReason?: string | null;
  terminationReason?: string | null;
  symbols?: string[];
}) {
  const maxIterations = input.maxIterations ?? 10;
  const completedIterations = input.completedIterations ?? 0;
  const completionReason =
    input.completionReason ??
    (input.searchSpaceExhausted
      ? "SEARCH_SPACE_EXHAUSTED"
      : input.status === "completed"
        ? "DEADLINE_REACHED"
        : input.status === "cancelled"
          ? "USER_CANCELLED"
          : null);
  const terminationReason =
    input.terminationReason ??
    (input.status === "failed" ? "ENGINE_ERROR" : null);
  return {
    id: input.id,
    status: input.status,
    createdAt: "2026-07-22T00:00:00.000Z",
    updatedAt: "2026-07-22T00:00:01.000Z",
    startedAt: input.status === "queued" ? null : "2026-07-22T00:00:01.000Z",
    finishedAt: ["completed", "cancelled", "failed"].includes(input.status)
      ? "2026-07-22T00:00:10.000Z"
      : null,
    maxIterations,
    completedIterations,
    nextIteration: completedIterations,
    progressRatio: maxIterations > 0 ? completedIterations / maxIterations : null,
    statistics: {
      generated: completedIterations,
      evaluated: completedIterations,
      passed: Math.max(0, completedIterations - 1),
      failed: 0,
      stressPassed: completedIterations,
      jitterPassed: 0,
      duplicates: input.searchSpaceExhausted ? 2 : 0,
      errors: 0,
      bestScore: 1.23,
      averageScore: 1.1,
      elapsedMs: 1000,
      remainingEstimateMs: 2000,
    },
    bestScore: 1.23,
    bestCandidateHash: "abc123",
    bestPassedCandidateHash: null,
    failureMessage: input.failureMessage ?? null,
    executionActive: input.executionActive ?? false,
    searchVersion: "1",
    symbols: input.symbols ?? ["BTCUSDT"],
    timeframe: "15m",
    seed: 42,
    searchName: "전략 탐색",
    searchSpaceExhausted: input.searchSpaceExhausted ?? false,
    completionReason,
    terminationReason,
    config: {
      searchVersion: "1",
      strategyTemplateId: "전략 탐색",
      symbols: input.symbols ?? ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "binance-v1",
      seed: 42,
      generatorType: "random",
      maxIterations,
      parameterRangeKeys: ["ema_fast"],
      evaluationWindowIds: ["full"],
    },
    checkpoint: {
      completedIterations,
      nextIteration: completedIterations,
      bestCandidate: {
        iteration: 0,
        candidateId: "c1",
        paramsHash: "abc123",
        score: 1.23,
        passed: false,
      },
      bestPassedCandidate: null,
      updatedAt: "2026-07-22T00:00:01.000Z",
      hasRunnerPayload: true,
    },
  };
}

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function openSearchJob(
  page: import("@playwright/test").Page,
  jobId: string,
) {
  const detailResponse = page.waitForResponse(
    (resp) =>
      resp.url().includes(`/api/rextora/strategy-search/${jobId}`) &&
      resp.request().method() === "GET" &&
      resp.ok(),
    { timeout: 15_000 },
  );
  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId)}`);
  await expect(page.getByTestId("strategy-search-workbench")).toBeVisible();
  await detailResponse;
}

/** Advance guided setup from the current step using the primary footer control. */
async function clickGuidedNext(
  page: import("@playwright/test").Page,
  times = 1,
) {
  for (let i = 0; i < times; i++) {
    await page.getByTestId("ss-guided-next").click();
  }
}

/** Reach the final review step (5단계) with default valid form values. */
async function advanceToReviewStep(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("ss-guided-setup")).toBeVisible();
  await clickGuidedNext(page, 4);
  await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
}

async function goToValidationStep(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("ss-guided-setup")).toBeVisible();
  await clickGuidedNext(page, 3);
  await expect(page.getByTestId("ss-guided-step-surface")).toHaveAttribute(
    "data-guided-step-id",
    "validation",
  );
  await expect(page.locator("#ss-advanced-body")).toHaveClass(/is-open/);
}

async function openGuidedStep3Workspace(
  page: import("@playwright/test").Page,
) {
  const workspace = page.getByTestId("ss-guided-step3-workspace-deep");
  if (!(await workspace.getAttribute("open"))) {
    await workspace.locator("summary").click();
  }
  await expect(workspace).toHaveAttribute("open", "");
}

async function openGuidedStep3PatternDeep(
  page: import("@playwright/test").Page,
) {
  const step3Deep = page.getByTestId("ss-guided-step3-deep");
  if (!(await step3Deep.getAttribute("open"))) {
    await step3Deep.locator("summary").click();
  }
  await expect(step3Deep).toHaveAttribute("open", "");
}

async function expandValidationAdvancedPanel(
  page: import("@playwright/test").Page,
) {
  const trigger = page.getByTestId("ss-validation-advanced-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("ss-validation-advanced-body")).toBeVisible();
}

async function candidateBudgetInput(page: import("@playwright/test").Page) {
  const advancedBody = page.getByTestId("ss-validation-advanced-body");
  const engineSection = advancedBody.getByTestId("ss-section-engine");
  await engineSection.evaluate((node) => {
    (node as HTMLDetailsElement).open = true;
  });
  return advancedBody.getByTestId("ss-max-search");
}

async function setCandidateBudgetOverride(
  page: import("@playwright/test").Page,
  value: string,
) {
  const input = await candidateBudgetInput(page);
  await fillControlledNumberInput(input, value);
}

async function fillControlledNumberInput(
  locator: import("@playwright/test").Locator,
  value: string,
) {
  await locator.evaluate((el, nextValue) => {
    const node = el as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setValue?.call(node, nextValue);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

async function openValidationAdvancedEngine(
  page: import("@playwright/test").Page,
) {
  await goToValidationStep(page);
  await expandValidationAdvancedPanel(page);
  await expect(await candidateBudgetInput(page)).toBeAttached();
}

async function installSearchMocks(
  page: import("@playwright/test").Page,
  state: {
    jobId: string;
    status: JobStatus;
    completedIterations: number;
    executionActive: boolean;
    failureMessage?: string | null;
    detailGets: number[];
    searchSpaceExhausted?: boolean;
    rejectCreate?: boolean;
    completionReason?: string | null;
    symbols?: string[];
  },
) {
  await page.route("**/api/rextora/strategy-search**", async (route) => {
    const method = route.request().method();
    const url = route.request().url();
    const path = url.replace(/\?.*$/, "");
    const { jobId } = state;

    if (method === "GET" && /\/api\/rextora\/strategy-search$/.test(path)) {
      await fulfillJson(
        route,
        200,
        envelope([
          {
            id: jobId,
            status: state.status,
            createdAt: "2026-07-22T00:00:00.000Z",
            updatedAt: "2026-07-22T00:00:01.000Z",
            startedAt: null,
            finishedAt: null,
            maxIterations: 10,
            completedIterations: state.completedIterations,
            nextIteration: state.completedIterations,
            progressRatio: state.completedIterations / 10,
            statistics: jobDetail({
              id: jobId,
              status: state.status,
              completedIterations: state.completedIterations,
            }).statistics,
            bestScore: 1.23,
            bestCandidateHash: "abc123",
            bestPassedCandidateHash: null,
            failureMessage: state.failureMessage ?? null,
            executionActive: state.executionActive,
            searchVersion: "1",
            symbols: state.symbols ?? ["BTCUSDT"],
            timeframe: "15m",
            seed: 42,
            searchName: "전략 탐색",
            searchSpaceExhausted: state.searchSpaceExhausted ?? false,
          },
        ]),
      );
      return;
    }

    if (method === "POST" && /\/api\/rextora\/strategy-search$/.test(path)) {
      if (state.rejectCreate) {
        await fulfillJson(route, 400, {
          ok: false,
          error: "bad",
          code: "INVALID_REQUEST",
          details: ["evaluationWindows must be a non-empty array"],
        });
        return;
      }
      state.status = "queued";
      state.completedIterations = 0;
      state.executionActive = false;
      await fulfillJson(
        route,
        201,
        envelope(jobDetail({ id: jobId, status: "queued" })),
      );
      return;
    }

    if (method === "GET" && path.endsWith(`/${jobId}/trials`)) {
      const u = new URL(url);
      const limit = Number(u.searchParams.get("limit") ?? 50);
      const offset = Number(u.searchParams.get("offset") ?? 0);
      const all = Array.from(
        { length: Math.max(1, state.completedIterations) },
        (_, i) => ({
          iteration: i,
          candidateId: `c${i}`,
          paramsHash: `h${i}`,
          score: 1 + i * 0.01,
          passed: i % 2 === 0,
          generatorType: "random",
          durationMs: 10,
          failureReasonCodes: [] as string[],
        }),
      );
      const filtered = all.filter((t) => t.passed);
      await fulfillJson(
        route,
        200,
        envelope({
          jobId,
          total: filtered.length,
          limit,
          offset,
          trials: filtered.slice(offset, offset + limit),
        }),
      );
      return;
    }

    if (method === "POST" && path.endsWith(`/${jobId}/promote`)) {
      await fulfillJson(route, 200, envelope({ promoted: [] }));
      return;
    }

    if (method === "GET" && path.endsWith(`/${jobId}/generations`)) {
      await fulfillJson(
        route,
        200,
        envelope({
          generationCount: 0,
          latestWeakness: null,
          latest: null,
        }),
      );
      return;
    }

    if (method === "GET" && path.endsWith(`/${jobId}/best`)) {
      await fulfillJson(
        route,
        200,
        envelope({
          bestCandidate: null,
          bestPassedCandidate: null,
          bestTrial: null,
          bestPassedTrial: null,
          gateNotes: {},
        }),
      );
      return;
    }

    if (method === "POST" && path.endsWith(`/${jobId}/start`)) {
      state.status = "running";
      state.executionActive = true;
      state.completedIterations = 2;
      await fulfillJson(
        route,
        200,
        envelope(
          jobDetail({
            id: jobId,
            status: "running",
            completedIterations: state.completedIterations,
            executionActive: true,
          }),
        ),
      );
      return;
    }

    if (method === "POST" && path.endsWith(`/${jobId}/pause`)) {
      state.status = "paused";
      state.executionActive = false;
      await fulfillJson(
        route,
        200,
        envelope(
          jobDetail({
            id: jobId,
            status: "paused",
            completedIterations: state.completedIterations,
            executionActive: false,
          }),
        ),
      );
      return;
    }

    if (method === "POST" && path.endsWith(`/${jobId}/resume`)) {
      state.status = "running";
      state.executionActive = true;
      await fulfillJson(
        route,
        200,
        envelope(
          jobDetail({
            id: jobId,
            status: "running",
            completedIterations: state.completedIterations,
            executionActive: true,
          }),
        ),
      );
      return;
    }

    if (method === "POST" && path.endsWith(`/${jobId}/cancel`)) {
      state.status = "cancelled";
      state.executionActive = false;
      await fulfillJson(
        route,
        200,
        envelope(
          jobDetail({
            id: jobId,
            status: "cancelled",
            completedIterations: state.completedIterations,
            executionActive: false,
          }),
        ),
      );
      return;
    }

    if (method === "GET" && path.endsWith(`/${jobId}`)) {
      state.detailGets.push(Date.now());
      await fulfillJson(
        route,
        200,
        envelope(
          jobDetail({
            id: jobId,
            status: state.status,
            completedIterations: state.completedIterations,
            executionActive: state.executionActive,
            failureMessage: state.failureMessage,
            searchSpaceExhausted: state.searchSpaceExhausted,
            completionReason: state.completionReason,
            symbols: state.symbols,
          }),
        ),
      );
      return;
    }

    if (method === "GET" && path.endsWith("/recover")) {
      await fulfillJson(
        route,
        200,
        envelope({
          scanned: 0,
          resumed: [],
          skipped: [],
          recordRecovered: [],
          errors: [],
          audits: [],
        }),
      );
      return;
    }

    if (method === "GET" && path.endsWith("/configs")) {
      await fulfillJson(route, 200, envelope([]));
      return;
    }

    if (method === "GET" && path.includes("/results-summary")) {
      await fulfillJson(
        route,
        200,
        envelope({
          jobId,
          status: state.status,
          counts: {
            qualifiedStrategies: 0,
            uniqueQualifiedStrategies: 0,
            clusters: 0,
            registered: 0,
            recommendable: 0,
            backtestRecommended: 0,
          },
          topProfit: null,
          topStable: null,
          topRecommend: null,
          backtestRecommendations: [],
          clusters: [],
          representatives: [],
          selectionSummary: {
            whyTopSelected: [],
            whyExcluded: [],
            overfittingNote: "",
            costSensitivityNote: "",
            drawdownRiskNote: "",
            tradeConfidenceNote: "",
            nextActions: [],
          },
          provenanceNote: "",
        }),
      );
      return;
    }

    await fulfillJson(route, 404, {
      ok: false,
      error: "unmocked",
      code: "JOB_NOT_FOUND",
    });
  });
}

test.describe("Strategy Search operator UI (intercepted API)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsE2eCeo(page);
  });

  test("unauthenticated access to strategy search redirects to login", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/strategy-search");
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { name: "로그인" })).toBeVisible();
    await context.close();
  });

  test("automatic Step 2 shows time-budget summary and preserves advanced values", async ({
    page,
  }) => {
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(
          route.request().url().replace(/\?.*$/, ""),
        )
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await expect(page.getByTestId("ss-symbols")).toBeVisible();
    await page.getByTestId("ss-symbols").selectOption("ETHUSDT");
    await page.getByTestId("ss-timeframe").selectOption("5m");
    await page.getByTestId("ss-period").selectOption("long");
    await clickGuidedNext(page, 1);

    await expect(page.getByTestId("ss-guided-auto-time-budget")).toBeVisible();
    const summary = page.getByTestId("ss-auto-analysis-summary-compact");
    await expect(summary).toContainText("ETHUSDT");
    await expect(summary).toContainText("5분봉");
    await expect(summary).toContainText("120");

    await page.getByTestId("ss-duration").selectOption("60");
    await expect(page.getByTestId("ss-duration")).toHaveValue("60");
    await expect(page.getByTestId("ss-max-runtime-primary")).toHaveCount(0);

    const advanced = page.getByTestId("ss-guided-step2-deep");
    await expect(advanced).not.toHaveAttribute("open");
    await advanced.locator("summary").click();
    await expect(page.getByTestId("ss-depth")).toBeVisible();
    await advanced.locator("summary").click();
    await expect(page.getByTestId("ss-duration")).toHaveValue("60");

    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });

  test("extended 365-day research scope remains visible at mobile final review", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(
          route.request().url().replace(/\?.*$/, ""),
        )
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await page.getByTestId("ss-period").selectOption("extended");
    await expect(page.getByTestId("ss-period-hint")).toContainText("최근 365일 데이터로 검증");
    await clickGuidedNext(page, 4);
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await expect(page.getByTestId("ss-guided-risk-scope-warning")).toHaveCount(0);
    const reviewDetails = page.getByTestId("ss-guided-review-details");
    await reviewDetails.locator("summary").click();
    await expect(reviewDetails).toContainText("확장 (365일)");
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth > document.documentElement.clientWidth,
    )).toBe(false);
  });

  test("automatic target mode requests stopWhenQualifiedTarget", async ({
    page,
  }) => {
    let createBody: {
      operatorPlan?: {
        stopWhenQualifiedTarget?: boolean;
        qualifiedTarget?: number;
        selectedSpaceIds?: unknown;
      };
    } | null = null;
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      const url = route.request().url().replace(/\?.*$/, "");
      if (route.request().method() === "POST" && /\/api\/rextora\/strategy-search$/.test(url)) {
        createBody = route.request().postDataJSON();
        await fulfillJson(
          route,
          200,
          envelope({ id: "search_target_mode", status: "queued" }),
        );
        return;
      }
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(url)
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await clickGuidedNext(page, 1);
    await page.getByTestId("ss-auto-objective-target").click();
    await expect(page.getByTestId("ss-guided-auto-target")).toBeVisible();
    await page.getByTestId("ss-target-return").fill("8");
    await page.getByTestId("ss-min-trades").fill("10");
    await page.getByTestId("ss-duration").selectOption("60");
    await clickGuidedNext(page, 2);
    await expect(page.getByTestId("ss-guided-target-summary")).toBeVisible();
    await expect(page.getByTestId("ss-target-return")).toHaveCount(0);
    await expect(page.getByTestId("ss-guided-target-summary")).toContainText("8");
    await clickGuidedNext(page, 1);
    await expect(page.getByTestId("ss-guided-target-review")).toContainText(
      "목표 조건",
    );
    await expect(page.getByTestId("ss-guided-review-탐색 방식")).toContainText(
      "목표 기준 자동 탐색",
    );
    await page.getByTestId("ss-create-submit").click();
    await expect.poll(() => createBody).not.toBeNull();
    expect(createBody?.operatorPlan?.stopWhenQualifiedTarget).toBe(true);
    expect(createBody?.operatorPlan?.qualifiedTarget).toBe(1);
    expect(createBody?.operatorPlan?.selectedSpaceIds).toBeNull();
  });

  test("automatic time mode does not force qualifiedTarget to 1", async ({
    page,
  }) => {
    let createBody: {
      operatorPlan?: {
        stopWhenQualifiedTarget?: boolean;
        qualifiedTarget?: number;
      };
    } | null = null;
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      const url = route.request().url().replace(/\?.*$/, "");
      if (route.request().method() === "POST" && /\/api\/rextora\/strategy-search$/.test(url)) {
        createBody = route.request().postDataJSON();
        await fulfillJson(
          route,
          200,
          envelope({ id: "search_time_mode", status: "queued" }),
        );
        return;
      }
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(url)
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await clickGuidedNext(page, 4);
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await page.getByTestId("ss-create-submit").click();
    await expect.poll(() => createBody).not.toBeNull();
    expect(createBody?.operatorPlan?.stopWhenQualifiedTarget).toBe(false);
    expect(createBody?.operatorPlan?.qualifiedTarget).toBe(3);
  });

  test("guided setup reaches review with normalized launch CTA", async ({
    page,
  }) => {
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(
          route.request().url().replace(/\?.*$/, ""),
        )
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByTestId("ss-guided-setup")).toBeVisible();
    await expect(page.getByTestId("ss-symbols")).toBeVisible();
    await clickGuidedNext(page, 1);
    await expect(page.getByTestId("ss-search-mode")).toBeVisible();
    await clickGuidedNext(page, 1);
    await expect(page.getByTestId("ss-guided-step-surface")).toHaveAttribute(
      "data-guided-step-id",
      "strategy",
    );
    await expect(page.getByTestId("ss-guided-strategy-essentials")).toBeVisible();
    await openGuidedStep3Workspace(page);
    await expect(page.getByTestId("ss-search-scope-map")).toBeVisible();
    await clickGuidedNext(page, 2);
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await expect(page.getByTestId("ss-create-submit")).toHaveText("탐색 시작");
    await expect(page.getByTestId("ss-advanced-settings-link")).toHaveCount(0);
  });

  test("optional independent validation period is disclosed and hidden until opted in", async ({ page }) => {
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      const url = route.request().url().replace(/\?.*$/, "");
      if (route.request().method() === "GET" && url.endsWith("/api/rextora/strategy-search")) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await goToValidationStep(page);
    await expect(page.getByTestId("ss-heldout-enabled")).not.toBeChecked();
    await expect(page.getByTestId("ss-heldout-date-fields")).toHaveCount(0);
    await page.getByTestId("ss-heldout-enabled").check();
    await expect(page.getByTestId("ss-heldout-date-fields")).toBeVisible();
    await expect(page.getByTestId("ss-heldout-from")).toBeVisible();
    await expect(page.getByTestId("ss-heldout-to")).toBeVisible();
    await expect(page.getByTestId("ss-heldout-guidance")).toContainText("추천을 보장하지 않으며");
  });

  test("renders simplified page and Korean nav", async ({ page }) => {
    await page.route("**/api/rextora/strategy-search**", async (route) => {
      if (
        route.request().method() === "GET" &&
        /\/api\/rextora\/strategy-search$/.test(
          route.request().url().replace(/\?.*$/, ""),
        )
      ) {
        await fulfillJson(route, 200, envelope([]));
        return;
      }
      await fulfillJson(route, 404, { ok: false, error: "unmocked" });
    });

    await page.goto("/strategy-search");
    await expect(page.getByTestId("strategy-search-page")).toBeVisible();
    await expect(page.getByTestId("strategy-search-create")).toBeVisible();
    await expect(page.getByTestId("ss-guided-setup")).toBeVisible();
    await expect(page.getByTestId("ss-guided-step-nav")).toBeVisible();
    await expect(page.getByTestId("ss-symbols")).toBeVisible();
    await expect(page.getByTestId("ss-search-name")).toBeVisible();
    await expect(page.getByTestId("ss-guided-nav-step-market")).toHaveAttribute(
      "aria-current",
      "step",
    );
    await expect(page.getByTestId("ss-run-until-qualified")).toBeAttached();
    await expect(page.getByTestId("shell-lifecycle-nav-research")).toBeVisible();
    await expect(page.getByTestId("shell-lifecycle-nav-research")).toHaveAttribute(
      "data-active",
      "true",
    );
    await expect(page.getByRole("heading", { name: "전략 탐색" })).toBeVisible();
    await expect(
      page.getByText(/새 탐색, 재개 작업, 후보 비교를 한 화면에서 처리합니다/),
    ).toBeVisible();
  });

  test("create starts search, controls, status, qualified panel, Korean errors", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const state = {
      jobId: "search_e2e_flow_0001",
      status: "queued" as JobStatus,
      completedIterations: 0,
      executionActive: false,
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);

    await page.goto("/strategy-search");
    await expect(page.getByTestId("strategy-search-workbench")).toBeVisible();

    await page.goto("/strategy-search/advanced");
    await expect(page).toHaveURL(/\/strategy-search#ss-section-engine$/);
    await expect(page.getByTestId("strategy-search-create")).toBeVisible();

    await page.goto("/strategy-search");
    await advanceToReviewStep(page);
    await page.getByTestId("ss-guided-nav-step-validation").click();
    await fillControlledNumberInput(page.getByTestId("ss-min-trades"), "-1");
    await page.getByTestId("ss-guided-nav-step-review").click();
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await page.getByTestId("ss-create-submit").click();
    await expect(page.getByTestId("ss-guided-step-surface")).toHaveAttribute(
      "data-guided-step-id",
      "validation",
    );
    await expect(page.getByText("최소 거래 수는 0 이상이어야 합니다.")).toBeVisible();

    await page.getByTestId("ss-guided-nav-step-validation").click();
    await fillControlledNumberInput(page.getByTestId("ss-min-trades"), "10");
    await page.getByTestId("ss-guided-nav-step-review").click();
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await expect(page.getByTestId("ss-create-submit")).toHaveText("탐색 시작");
    await page.getByTestId("ss-create-submit").click();
    await expect(page.getByTestId("ss-job-detail")).toBeVisible();
    await expect(page.getByTestId("ss-statistics")).toContainText("연구");
    await expect(page.getByTestId("ss-recent-job-select")).toHaveValue(
      state.jobId,
    );
    await expect(page.getByTestId("ss-results-handoff")).toBeVisible();

    await page.getByTestId("ss-action-pause").click();
    await expect(page.getByTestId("ss-statistics")).toContainText("일시정지");
    await expect(page.getByTestId("ss-action-resume")).toBeVisible();
    await page.getByTestId("ss-action-resume").click();
    await expect(page.getByTestId("ss-action-pause")).toBeVisible();

    await page.getByTestId("ss-action-cancel").click();
    await expect(page.getByTestId("ss-execution-controls")).toHaveAttribute(
      "data-job-status",
      "cancelled",
    );
    await expect(page.getByTestId("ss-statistics")).toContainText("중지");

    await expect(
      page.getByRole("button", { name: /전략 저장|승인|게시|실전 주문/ }),
    ).toHaveCount(0);

    state.rejectCreate = true;
    await page.goto("/strategy-search");
    await page.getByTestId("ss-guided-nav-step-market").click();
    await clickGuidedNext(page, 3);
    await fillControlledNumberInput(page.getByTestId("ss-min-trades"), "10");
    await page.getByTestId("ss-guided-next").click();
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    await page.getByTestId("ss-create-submit").click();
    await expect(page.getByTestId("ss-feedback")).toContainText(
      "요청 설정이 올바르지 않습니다",
    );
    await expect(page.getByTestId("ss-feedback-detail")).toContainText(
      "INVALID_REQUEST",
    );
  });

  test("polling stops after terminal and keeps last detail on transient failure", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    const state = {
      jobId: "search_e2e_poll_0001",
      status: "running" as JobStatus,
      completedIterations: 1,
      executionActive: true,
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    const assertCompletedConsole = attachCompletedDashboardConsoleGuard(page);

    await openSearchJob(page, state.jobId);
    await expect(page.getByTestId("ss-action-pause")).toBeVisible();

    await expect
      .poll(() => state.detailGets.length, { timeout: 12_000 })
      .toBeGreaterThanOrEqual(2);
    const whileActive = state.detailGets.length;

    state.status = "completed";
    state.executionActive = false;
    state.completedIterations = 10;

    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible({
      timeout: 15_000,
    });
    assertCompletedConsole();
    // Stay on Search after completion — never auto-navigate to Results.
    await expect(page).toHaveURL(/\/strategy-search/);
    await expect(page).toHaveURL(/\/strategy-search/);
    const atTerminal = state.detailGets.length;
    await page.waitForTimeout(5500);
    expect(state.detailGets.length - atTerminal).toBeLessThanOrEqual(2);
    expect(whileActive).toBeGreaterThanOrEqual(2);

    await page.route(
      `**/api/rextora/strategy-search/${state.jobId}`,
      async (route) => {
        if (route.request().method() === "GET") {
          await route.abort("failed");
          return;
        }
        await route.continue();
      },
    );
    await page.waitForTimeout(2500);
    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible();
  });

  test("running P2 polish: header controls, static workflow, mobile strip clearance", async ({
    page,
  }) => {
    const state = {
      jobId: "search_e2e_running_p2_0001",
      status: "running" as JobStatus,
      completedIterations: 6,
      executionActive: true,
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    await openSearchJob(page, state.jobId);
    await expect(page.getByTestId("ss-running-visual")).toBeVisible();
    await expect(page.getByTestId("ss-running-workflow")).toHaveAttribute(
      "data-workflow",
      "static",
    );

    for (const { w, h, maxHeaderY } of [
      { w: 1440, h: 900, maxHeaderY: 520 },
      { w: 1100, h: 640, maxHeaderY: 520 },
      { w: 390, h: 844, maxHeaderY: 620 },
    ]) {
      await page.setViewportSize({ width: w, height: h });
      const headerPause = page
        .getByTestId("ss-running-header-controls")
        .getByTestId("ss-action-pause");
      await expect(headerPause).toBeVisible();
      await expect(page.getByTestId("ss-execution-controls")).toHaveCount(1);
      const box = await headerPause.boundingBox();
      expect(box?.y ?? 9999).toBeLessThan(maxHeaderY);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const stripPad = await page.evaluate(() => {
      const list = document.querySelector(".ss-cand-strip__list");
      if (!list) return { ok: true, skipped: true };
      const pad = parseFloat(getComputedStyle(list).paddingInlineEnd);
      return { ok: Number.isFinite(pad) && pad >= 48, skipped: false, pad };
    });
    expect(stripPad.skipped || stripPad.ok).toBe(true);
  });

  test("running detail poll keeps the lower workbench and scroll position", async ({
    page,
  }) => {
    test.setTimeout(25_000);
    const state = {
      jobId: "search_e2e_scroll_0001",
      status: "running" as JobStatus,
      completedIterations: 4,
      executionActive: true,
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    await openSearchJob(page, state.jobId);
    await expect(page.getByTestId("ss-running-visual")).toBeVisible();
    await expect(page.getByTestId("ss-job-detail")).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 640 });

    const before = await page.evaluate(() => {
      const target = document.querySelector('[data-testid="ss-job-detail"]');
      if (!(target instanceof HTMLElement)) {
        return { scrollTop: 0, missing: true };
      }
      let scroller: HTMLElement | null = target.parentElement;
      while (scroller) {
        const style = getComputedStyle(scroller);
        if (
          /(auto|scroll)/.test(style.overflowY) &&
          scroller.scrollHeight > scroller.clientHeight + 40
        ) {
          break;
        }
        scroller = scroller.parentElement;
      }
      const scrollEl =
        scroller ?? (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
      const root = document.documentElement;
      root.style.scrollBehavior = "auto";
      scrollEl.scrollTop = scrollEl.scrollHeight;
      window.scrollTo({ top: scrollEl.scrollHeight, behavior: "auto" });
      const win = window as Window & {
        __ssScrollEl?: HTMLElement;
        __ssDetailRemoved?: boolean;
      };
      win.__ssScrollEl = scrollEl;
      win.__ssDetailRemoved = false;
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="ss-job-detail"]')) {
          win.__ssDetailRemoved = true;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return {
        scrollTop: Math.max(scrollEl.scrollTop, window.scrollY),
        missing: false,
      };
    });
    expect(before.missing, JSON.stringify(before)).toBe(false);
    expect(before.scrollTop, JSON.stringify(before)).toBeGreaterThan(120);
    const getsBefore = state.detailGets.length;

    await expect
      .poll(() => state.detailGets.length, { timeout: 8_000 })
      .toBeGreaterThan(getsBefore);

    await expect(page.getByTestId("ss-running-visual")).toBeVisible();
    await expect(page.getByTestId("ss-job-detail")).toBeVisible();
    const after = await page.evaluate(() => {
      const win = window as Window & {
        __ssScrollEl?: HTMLElement;
        __ssDetailRemoved?: boolean;
      };
      const scrollEl = win.__ssScrollEl;
      return {
        scrollTop: Math.max(scrollEl?.scrollTop ?? 0, window.scrollY),
        removed: Boolean(win.__ssDetailRemoved),
      };
    });
    expect(after.removed).toBe(false);
    expect(after.scrollTop).toBeGreaterThan(before.scrollTop * 0.75);
  });

  test("completed P2: unsigned reject count and mobile qualification FAB clearance", async ({
    page,
  }) => {
    const state = {
      jobId: "search_e2e_completed_p2_0001",
      status: "completed" as JobStatus,
      completedIterations: 30,
      executionActive: false,
      completionReason: "QUALIFIED_TARGET_REACHED",
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    await page.route(
      `**/api/rextora/strategy-search/${state.jobId}`,
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.fallback();
          return;
        }
        const base = jobDetail({
          id: state.jobId,
          status: state.status,
          completedIterations: state.completedIterations,
          executionActive: state.executionActive,
          completionReason: state.completionReason,
        });
        await fulfillJson(
          route,
          200,
          envelope({
            ...base,
            qualifiedCount: 2,
            rejectedCount: 25,
            evaluatedCount: 30,
            gatePassedCount: 5,
            elapsedMs: 118_000,
            statistics: {
              ...base.statistics,
              generated: 40,
              evaluated: 30,
              passed: 5,
              failed: 25,
            },
          }),
        );
      },
    );
    await openSearchJob(page, state.jobId);
    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible();
    const failed = page.getByTestId("ss-waterfall-value-failed");
    await expect(failed).toHaveText("25");
    await expect(failed).not.toHaveText(/^−/);

    for (const { w, h } of [
      { w: 1440, h: 900 },
      { w: 1100, h: 640 },
    ]) {
      await page.setViewportSize({ width: w, height: h });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 2,
        ),
      ).toBe(true);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByTestId("ss-verification-flow-qualified")
      .scrollIntoViewIfNeeded();
    const mobile = await page.evaluate(() => {
      const head = document.querySelector(
        ".ss-completed-waterfall__row--qualified .ss-completed-waterfall__row-head",
      );
      const fab = document.querySelector(".rextora-agent-fab");
      const doc = document.documentElement;
      if (!(head instanceof HTMLElement) || !(fab instanceof HTMLElement)) {
        return { ok: false, reason: "missing-nodes" };
      }
      const pad = parseFloat(getComputedStyle(head).paddingInlineEnd);
      const hr = head.getBoundingClientRect();
      const fr = fab.getBoundingClientRect();
      const overlap =
        hr.right > fr.left + 2 &&
        hr.bottom > fr.top + 2 &&
        hr.top < fr.bottom - 2;
      return {
        ok: pad >= 48 && !overlap,
        pad,
        overlap,
        overflowX: doc.scrollWidth > doc.clientWidth + 2,
      };
    });
    expect(mobile.overflowX).toBe(false);
    expect(mobile.ok).toBe(true);
  });

  test("completed job shows primary dashboard until customer starts 새 탐색", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    const state = {
      jobId: "search_e2e_completed_dash_0001",
      status: "completed" as JobStatus,
      completedIterations: 10,
      executionActive: false,
      completionReason: "QUALIFIED_TARGET_REACHED",
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    const assertCompletedConsole = attachCompletedDashboardConsoleGuard(page);
    await openSearchJob(page, state.jobId);

    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible({
      timeout: 12_000,
    });
    assertCompletedConsole();
    await expect(page.getByTestId("ss-completion-hero-reason")).toContainText(
      "목표 조건",
    );
    await expect(page.getByTestId("ss-guided-nav-step-market")).toHaveCount(0);
    await expect(page.getByTestId("ss-sticky-status-header")).toHaveCount(0);
    await expect(page.getByTestId("ss-config-collapsed")).toHaveCount(0);
    await expect(page.getByTestId("ss-completed-kpi-strip")).toBeVisible();

    await page.getByTestId("ss-completion-new-research").click();
    await expect(page.getByTestId("ss-guided-nav-step-market")).toBeVisible({
      timeout: 8_000,
    });
    await expect(page.getByTestId("ss-completed-dashboard")).toHaveCount(0);
  });

  test("multi-market completed dashboard does not present a single final-eligible result", async ({
    page,
  }) => {
    const state = {
      jobId: "search_e2e_completed_multi_market_0001",
      status: "completed" as JobStatus,
      completedIterations: 10,
      executionActive: false,
      completionReason: "QUALIFIED_TARGET_REACHED",
      symbols: ["BTCUSDT", "ETHUSDT"],
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    await openSearchJob(page, state.jobId);

    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible({
      timeout: 12_000,
    });
    const marketSummary = page.getByTestId("ss-completed-hero-market");
    await expect(marketSummary).toContainText("BTCUSDT, ETHUSDT");
    await expect(marketSummary).toContainText("탐색 적격");
    await expect(marketSummary).not.toContainText("최종 적격");
    await expect(page.getByTestId("ss-completed-kpi-qualified"))
      .toContainText("탐색 적격");
    await expect(page.getByTestId("ss-completed-kpi-qualified"))
      .not.toContainText("최종 적격");
    await expect(page.getByTestId("ss-completed-recommendation-empty"))
      .toContainText("단일 대표 후보를 선정하지 않았습니다");
    await expect(page.getByTestId("ss-completed-candidate-matrix")).toHaveCount(0);
  });

  test("failed job shows failureMessage; exhausted shows operator label", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const failState = {
      jobId: "search_e2e_fail_0001",
      status: "failed" as JobStatus,
      completedIterations: 1,
      executionActive: false,
      failureMessage: "캔들 로드 실패",
      detailGets: [] as number[],
    };
    await installSearchMocks(page, failState);

    await openSearchJob(page, failState.jobId);
    await expect(
      page.getByTestId("ss-job-detail").getByTestId("ss-failure-detail"),
    ).toContainText("캔들 로드 실패");

    await page.unroute("**/api/rextora/strategy-search**");
    const exhausted = {
      jobId: "search_e2e_exhaust_0001",
      status: "completed" as JobStatus,
      completedIterations: 3,
      executionActive: false,
      detailGets: [] as number[],
      searchSpaceExhausted: true,
    };
    await installSearchMocks(page, exhausted);
    const assertCompletedConsole = attachCompletedDashboardConsoleGuard(page);
    await openSearchJob(page, exhausted.jobId);
    await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible({
      timeout: 12_000,
    });
    assertCompletedConsole();
    await expect(page.getByTestId("ss-stop-reason")).toContainText("탐색 범위 소진");
  });

  test("customer pattern matrix reflects verified Search/Backtest and partial Paper/Live support", async ({
    page,
  }) => {
    const state = {
      jobId: "search_e2e_pattern_support_0001",
      status: "queued" as JobStatus,
      completedIterations: 0,
      executionActive: false,
      detailGets: [] as number[],
    };
    await installSearchMocks(page, state);
    await page.goto("/strategy-search");
    await clickGuidedNext(page, 1);
    await page.getByTestId("ss-search-mode-direct").click();
    await clickGuidedNext(page, 1);
    await openGuidedStep3PatternDeep(page);

    const families = [
      "order_block",
      "fvg",
      "trendline",
      "support_resistance",
      "supply_demand",
    ];
    for (const family of families) {
      const cells = page.getByTestId(`ss-pattern-${family}`).locator("td");
      await expect(cells.nth(1)).toHaveText("검증 완료");
      await expect(cells.nth(2)).toHaveText("검증 완료");
      await expect(cells.nth(3)).toHaveText("부분 지원");
      await expect(cells.nth(4)).toHaveText("부분 지원");
      await expect(page.getByTestId(`ss-pattern-${family}`)).not.toContainText(
        "검증 필요",
      );
    }
    await expect(page.getByTestId("ss-pattern-partial-limit")).toContainText(
      "별도 권한, 위험 게이트, 승인이 필요합니다",
    );
  });

  test("catalog builder controls persist through intercepted create", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const state = {
      jobId: "search_e2e_catalog_0001",
      status: "queued" as JobStatus,
      completedIterations: 0,
      executionActive: false,
      detailGets: [] as number[],
    };
    let createBody: {
      operatorPlan?: {
        stopWhenQualifiedTarget?: boolean;
        qualifiedTarget?: number;
        patternCombinationSpec?: {
          operator?: string;
          failurePolicy?: string;
          weightedThreshold?: number;
          blocks?: Array<Record<string, unknown>>;
        };
      };
    } | null = null;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/api\/rextora\/strategy-search$/.test(
          request.url().replace(/\?.*$/, ""),
        )
      ) {
        createBody = request.postDataJSON() as typeof createBody;
      }
    });
    await installSearchMocks(page, state);
    await page.goto("/strategy-search");
    await clickGuidedNext(page, 1);
    await page.getByTestId("ss-search-mode-direct").click();
    await clickGuidedNext(page, 1);
    await expect(page.getByTestId("ss-guided-step-surface")).toHaveAttribute(
      "data-guided-step-id",
      "strategy",
    );
    await openGuidedStep3Workspace(page);
    await openGuidedStep3PatternDeep(page);
    await expect(page.getByTestId("ss-pattern-combination-builder")).toBeVisible();
    await page.getByTestId("ss-combo-preset-confluence").click();
    await expect(page.getByTestId("ss-pattern-block-editors")).toBeAttached();
    await page.getByTestId("ss-combo-operator").selectOption("weighted_score", {
      force: true,
    });
    await page.getByTestId("ss-combo-failure-policy").selectOption("majority", {
      force: true,
    });
    await page.getByTestId("ss-combo-weighted-threshold").fill("1.5", {
      force: true,
    });
    await clickGuidedNext(page, 2);
    await expect(page.getByTestId("ss-guided-final-review")).toBeVisible();
    const createResponse = page.waitForResponse(
      (resp) =>
        resp.request().method() === "POST" &&
        /\/api\/rextora\/strategy-search$/.test(resp.url().replace(/\?.*$/, "")),
      { timeout: 15_000 },
    );
    await page.getByTestId("ss-create-submit").click();
    await createResponse;
    expect(createBody?.operatorPlan?.stopWhenQualifiedTarget).toBe(false);
    expect(createBody?.operatorPlan?.qualifiedTarget).toBe(3);
    expect(createBody?.operatorPlan?.patternCombinationSpec).toMatchObject({
      operator: "weighted_score",
      failurePolicy: "majority",
      weightedThreshold: 1.5,
    });
    expect(
      createBody?.operatorPlan?.patternCombinationSpec?.blocks?.[0],
    ).toEqual(
      expect.objectContaining({
        family: "order_block",
        role: "entry_zone",
        required: true,
        weight: 1,
        priority: 0,
        params: expect.objectContaining({ stopAtrMult: 1.2 }),
      }),
    );
  });
});
