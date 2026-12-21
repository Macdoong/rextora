import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStrategySearchJob,
  isOperationallyActiveStatus,
} from "../components/rextora/strategySearch/apiClient";
import {
  formatErrorDetails,
  mapStrategySearchErrorCode,
} from "../components/rextora/strategySearch/errorMessages";
import {
  createDefaultOperatorFormState,
  goalDefaults,
  intensityBatchSize,
  intensityDefaults,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import {
  buildCreateBodyIfValid,
  validateStrategySearchForm,
} from "../components/rextora/strategySearch/formValidation";
import {
  historyStatusLabelKo,
  researchStatusLabelKo,
  statusLabelKo,
} from "../components/rextora/strategySearch/formatters";

const SAFE_PATH = path.join(
  process.cwd(),
  "data",
  "strategies",
  "SAFE_v44_i4060.json",
);
const STRATEGIES_DIR = path.join(process.cwd(), "data", "strategies");
const UI_DIR = path.join(
  process.cwd(),
  "components",
  "rextora",
  "strategySearch",
);
const PAGE_PATH = path.join(
  process.cwd(),
  "app",
  "strategy-search",
  "page.tsx",
);

function readUi(file: string): string {
  return fs.readFileSync(path.join(UI_DIR, file), "utf8");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("strategySearch operator UX", () => {
  it("page and workbench expose operator structure", () => {
    const page = fs.readFileSync(PAGE_PATH, "utf8");
    expect(page).toContain("전략 탐색");
    expect(page).toContain("<StrategySearchV5Workbench");
    const production = readUi("v5/StrategySearchV5Workbench.tsx");
    expect(production).toContain("<StrategySearchV5Builder");
    expect(production).toContain("<StrategySearchV5Terminal");
    const workbench = readUi("StrategySearchWorkbench.tsx");
    expect(workbench).toContain("JobCreateForm");
    expect(workbench).toContain("SearchStatusCard");
    expect(workbench).toContain("ResearchCompletionPanel");
    expect(workbench).toContain("ss-open-results");
    expect(workbench).toContain("전체 결과");
    expect(workbench).toContain("이 탐색 결과");
    expect(workbench).toContain("recoveryJobs.length > 0");
    expect(workbench).toContain("ss-recovery-probe");
    expect(workbench).not.toContain("탐색 결과 열기");
    expect(workbench).not.toContain("이 연구 결과 보기");
    expect(workbench).toContain("ss-results-handoff");
    expect(workbench).not.toContain("<QualifiedResultsPanel");
    expect(workbench).not.toContain("<JobList");
    expect(workbench).toContain("promoteStrategySearchTrials");
    expect(workbench).toContain("runUntilQualified");
  });

  it("create form integrates advanced settings on one page", () => {
    const src = readUi("JobCreateForm.tsx");
    expect(src).toContain("ss-validation-advanced-trigger");
    expect(src).not.toContain("ss-advanced-settings-link");
    expect(src).toContain("ss-intensity");
    expect(src).toContain("ss-goal");
    expect(src).not.toContain("ss-advanced-toggle");
    expect(src).not.toContain("ss-stop-when-qualified");
    expect(src).toContain("ss-applied-settings-preview");
    expect(src).toContain("ss-max-search");
    expect(src).toContain("ss-config-manager");
    expect(src).toContain("ss-deadline-completion-note");
    expect(src).toContain("ss-error-warning-rate");
    expect(src).toContain("ss-section-execution");
    expect(src).toContain("ss-section-engine");
    expect(src).toContain("설정 저장 (선택)");
    const advancedPage = fs.readFileSync(
      path.join(process.cwd(), "app/strategy-search/advanced/page.tsx"),
      "utf8",
    );
    expect(advancedPage).toContain("#ss-section-engine");
  });

  it("operator defaults build a valid API body", () => {
    const form = createDefaultOperatorFormState();
    const result = buildCreateBodyIfValid(form);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.maxIterations).toBe(intensityBatchSize("balanced"));
    expect(result.body.dataRef.source).toBe("binance_historical");
    expect(result.body.evaluationWindows.some((w) => w.requiredForPass)).toBe(
      true,
    );
    expect(result.body.passPolicy.thresholds.maxMdd).toBeLessThan(0);
  });

  it("intensity and goal presets change engine mapping", () => {
    const form = createDefaultOperatorFormState();
    const deep = intensityDefaults("deep");
    const conservative = goalDefaults("conservative");
    form.intensity = "deep";
    form.goal = "conservative";
    form.stressEnabled = deep.stressEnabled;
    form.jitterEnabled = deep.jitterEnabled;
    form.jitterSamples = deep.jitterSamples;
    form.minTradeCount = conservative.minTradeCount;
    form.maxMdd = conservative.maxMdd;
    form.targetReturn = conservative.targetReturn;
    const body = operatorFormToCreateBody(form);
    expect(body.maxIterations).toBe(80);
    expect(body.jitterConfig.enabled).toBe(true);
    expect(body.jitterConfig).toMatchObject({
      minimumPassRate: 0.5,
      maximumScoreDropRatio: 0.35,
    });
    expect(body.passPolicy.thresholds.minTradeCount).toBe(20);
  });

  it("blocks empty symbols and invalid max search", () => {
    const form = createDefaultOperatorFormState();
    form.symbols = "";
    form.maxSearchCount = "0";
    const errors = validateStrategySearchForm(form);
    expect(errors.some((e) => e.field === "symbols")).toBe(true);
    expect(errors.some((e) => e.field === "maxSearchCount")).toBe(true);
  });

  it("validates the explicit maximum experiment cap", () => {
    const form = createDefaultOperatorFormState();
    form.maxExperimentsOverride = "50001";
    expect(validateStrategySearchForm(form).some((e) => e.field === "maxExperiments")).toBe(true);
    form.maxExperimentsOverride = "1";
    expect(validateStrategySearchForm(form).some((e) => e.field === "maxExperiments")).toBe(false);
    expect(operatorFormToCreateBody(form).operatorPlan?.candidateBudget).toBe(1);
  });

  it("operator status labels avoid engineering jargon", () => {
    expect(statusLabelKo("running")).toContain("연구");
    expect(researchStatusLabelKo("completed", {
      completionReason: "QUALIFIED_TARGET_REACHED",
    })).toBe("조기 완료");
    expect(researchStatusLabelKo("completed", {
      completionReason: "SEARCH_SPACE_EXHAUSTED",
    })).toBe("완료");
    expect(historyStatusLabelKo("completed", {
      completionReason: "QUALIFIED_TARGET_REACHED",
    })).toBe("조기 종료");
    expect(historyStatusLabelKo("running")).toBe("연구 중");
  });

  it("history list shows operator columns only", () => {
    const src = readUi("JobList.tsx");
    expect(src).toContain("탐색 이름");
    expect(src).toContain("검증");
    expect(src).toContain("합격");
    expect(src).toContain("최고 수익");
    expect(src).toContain("historyStatusLabelKo");
    expect(src).toContain("기록 삭제");
    expect(src).toContain("이전 기록 보기");
    expect(src).not.toContain("checkpoint");
    expect(src).not.toContain("paramsHash");
    expect(src).not.toContain("전략군");
  });

  it("status card separates goal/budget/status and never shows bare progress %", () => {
    const src = readUi("SearchStatusCard.tsx");
    expect(src).toContain("합격 전략");
    expect(src).toContain("최소 확보 기준");
    expect(src).toContain(
      "최소 확보 기준을 충족해도 설정된 탐색 시간이 끝날 때까지 개선을 계속합니다.",
    );
    expect(src).toContain("평가한 전략");
    expect(src).toContain("자원 안전 제한");
    expect(src).toContain("연구 상태");
    expect(src).toContain("종료 사유");
    expect(src).toContain("pipelineStageLabelKo");
    expect(src).toContain("현재 AI 연구");
    expect(src).toContain("AI가 연구 중입니다");
    expect(src).toContain("탐색 파이프라인");
    expect(src).toContain("기술 정보");
    expect(src).toContain("변동성 ${symbolSel.volatilityStatus}");
    expect(src).not.toContain("충분한 거래량 · 데이터 정상 · 변동성 기준 충족");
    expect(src).toContain("ss-error-rate-warning");
    expect(src).toContain("계산 오류율이 경고 기준을 초과했습니다.");
    expect(src).toContain("<details");
    expect(src).not.toContain("PIPELINE_ORDER");
    expect(src).not.toContain("합격 목표");
    expect(src).not.toContain("ProgressBar");
    expect(src).not.toContain("진행 ${");
    expect(src).not.toContain("overallPct");
    expect(src).not.toContain("paramsHash");
  });

  it("qualified cards prefer readable metrics over score", () => {
    const src = readUi("QualifiedResultsPanel.tsx");
    expect(src).toContain("백테스트 준비");
    expect(src).toContain("이미 등록됨");
    expect(src).toContain("등록");
    expect(src).toContain("최대 손실");
    expect(src).toContain("AI가 선택한 이유");
    expect(src).toContain("추천");
    expect(src).toContain("개요");
    expect(src).toContain("진입");
    expect(src).toContain("청산");
    expect(src).toContain("위험");
    expect(src).toContain("파라미터");
    expect(src).not.toContain("계산되지 않음");
  });

  it("workbench never auto-promotes on poll or select", () => {
    const workbench = readUi("StrategySearchWorkbench.tsx");
    const api = readUi("apiClient.ts");
    expect(workbench).not.toContain("allPassed");
    expect(workbench).not.toContain("promotePassed");
    expect(api).not.toContain("allPassed");
    expect(workbench).toContain("iterations");
  });

  it("fails closed on multi-market promotion and backtest handoff", () => {
    const workbench = readUi("StrategySearchWorkbench.tsx");
    const completion = readUi("ResearchCompletionPanel.tsx");
    expect(workbench).toContain("detail.symbols.length > 1");
    expect(workbench).toContain("단일 시장을 선택해 별도로 탐색하고 다시 검증하세요.");
    expect(workbench).toContain("onRegisterForBacktest={multiMarketSearch ? null");
    expect(workbench).toContain("onPromoteTop={multiMarketSearch ? null");
    expect(completion).toContain('data-testid="ss-multi-market-policy"');
    expect(completion).toContain("시장별 독립 검증·추천 정책");
  });

  it("maps API error codes to Korean", () => {
    expect(mapStrategySearchErrorCode("INVALID_REQUEST")).toMatch(/요청/);
    expect(mapStrategySearchErrorCode("EXECUTION_CAPACITY_REACHED")).toMatch(/잠시 후 다시 시도/);
    expect(formatErrorDetails("INVALID_REQUEST", ["x"])).toContain(
      "INVALID_REQUEST",
    );
  });

  it("create client posts to strategy-search API", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        data: { id: "search_x", status: "queued" },
        meta: {},
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    await createStrategySearchJob(
      operatorFormToCreateBody(createDefaultOperatorFormState()),
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/rextora/strategy-search",
    );
  });

  it("polling helper treats running as active", () => {
    expect(isOperationallyActiveStatus("running")).toBe(true);
    expect(isOperationallyActiveStatus("completed")).toBe(false);
    expect(isOperationallyActiveStatus("queued", true)).toBe(true);
  });

  it("does not import server strategySearch modules in client UI", () => {
    for (const file of fs.readdirSync(UI_DIR)) {
      if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
      const src = readUi(file);
      expect(src).not.toMatch(
        /from ["']@\/src\/lib\/rextora\/strategySearch\/(?!patternSupportMatrix(?:["'])|terminationReason(?:["']))/,
      );
      expect(src).not.toMatch(
        /from ["']\.\.\/\.\.\/src\/lib\/rextora\/strategySearch\/(?!patternSupportMatrix(?:["'])|terminationReason(?:["']))/,
      );
    }
  });

  it("keeps the shared pattern support matrix client-safe", () => {
    const source = fs.readFileSync(
      path.join(
        process.cwd(),
        "src",
        "lib",
        "rextora",
        "strategySearch",
        "patternSupportMatrix.ts",
      ),
      "utf8",
    );
    expect(source).not.toMatch(/^\s*(?:import\b|export\s+.*\s+from\b)/m);
    expect(source).not.toMatch(/(?:node:|server-only|process\.env|\b(?:readFile|writeFile|mkdir)Sync\b)/);
  });

  it("keeps the shared termination-reason label leaf runtime-import-free for client UI", () => {
    const source = fs.readFileSync(
      path.join(
        process.cwd(),
        "src",
        "lib",
        "rextora",
        "strategySearch",
        "terminationReason.ts",
      ),
      "utf8",
    );
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)/m);
    expect(source).not.toMatch(/^\s*export\s+.*\s+from\b/m);
    expect(source).not.toMatch(/(?:node:|server-only|process\.env|\b(?:readFile|writeFile|mkdir)Sync\b)/);
  });

  it("does not resurrect the retired SAFE file", () => {
    expect(fs.existsSync(SAFE_PATH)).toBe(false);
  });
});
