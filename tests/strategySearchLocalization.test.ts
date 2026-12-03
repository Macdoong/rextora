import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { buildCreateBodyIfValid } from "../components/rextora/strategySearch/formValidation";
import { parameterSensitivityStatusKo } from "../components/rextora/strategySearch/formatters";

const UI_DIR = path.join(
  process.cwd(),
  "components",
  "rextora",
  "strategySearch",
);
const PAGE = path.join(process.cwd(), "app", "strategy-search", "page.tsx");
const NAV_MODEL = path.join(
  process.cwd(),
  "components",
  "rextora",
  "shell",
  "navigationModel.ts",
);
const LIFECYCLE_NAV = path.join(
  process.cwd(),
  "components",
  "rextora",
  "shell",
  "LifecycleNavigation.tsx",
);
const SIDEBAR = path.join(process.cwd(), "components", "rextora", "Sidebar.tsx");
const SAFE = path.join(
  process.cwd(),
  "data",
  "strategies",
  "SAFE_v44_i4060.json",
);

function read(file: string): string {
  return fs.readFileSync(path.join(UI_DIR, file), "utf8");
}

/** Visible English UI phrases that must not appear in Strategy Search screens. */
const FORBIDDEN_VISIBLE = [
  "AI Strategy Research",
  "AI Research",
  "Research Goal",
  "Research Name",
  "Research Depth",
  "Approval Goal",
  "Approved Strategies Needed",
  "Min Trades",
  "Min Return (%)",
  "Max Loss (%)",
  "Advanced Settings",
  "Research Budget",
  "Cost Validation",
  "Stability Validation",
  "Expert Conditions",
  "Min Win Rate (%)",
  "Min Internal Score",
  "Start Research",
  "Approved strategies will appear here",
  "Start New Research",
  "Open Strategy Management",
  "Register Best Strategy",
  "Technical Details",
  "Why AI Selected This",
  "Back to Research",
  "Already Registered",
  "Not Registered",
  "No strategy met your goal",
];

describe("strategy search Korean localization polish", () => {
  it("labels persisted jitter-derived Top 10 values as parameter sensitivity and fails closed on unknown values", () => {
    expect(parameterSensitivityStatusKo("낮음")).toBe("검증 통과");
    expect(parameterSensitivityStatusKo("높음")).toBe("검증 미통과");
    expect(parameterSensitivityStatusKo("검증 대기")).toBe("검증 대기");
    expect(parameterSensitivityStatusKo("중간")).toBe("확인 불가");
    expect(parameterSensitivityStatusKo(null)).toBe("확인 불가");
    expect(read("SearchStatusCard.tsx")).toContain("파라미터 민감도");
    expect(read("formDefaults.ts")).toContain("파라미터 민감도 검증 사용");
    expect(read("formDefaults.ts")).not.toContain("과거 데이터 편중 위험 검사");
    expect(read("formatters.ts")).toContain('labelKo: "파라미터 민감도 점검"');
  });

  it("page title and research route come from shared navigation model", () => {
    expect(fs.readFileSync(PAGE, "utf8")).toContain("전략 탐색");
    const navigationModel = fs.readFileSync(NAV_MODEL, "utf8");
    const sidebar = fs.readFileSync(SIDEBAR, "utf8");
    const lifecycleNav = fs.readFileSync(LIFECYCLE_NAV, "utf8");

    expect(navigationModel).toContain('label: "전략 탐색"');
    expect(navigationModel).toContain('href: "/strategy-search"');
    expect(navigationModel).toContain('lifecycleNavId: "research"');
    expect(sidebar).toContain("navigationModel");
    expect(sidebar).toContain("LifecycleNavigation");
    expect(lifecycleNav).toContain("LIFECYCLE_NAVIGATION_ITEMS");
  });

  it("visible English UI labels are absent from Strategy Search components", () => {
    const files = [
      PAGE,
      path.join(UI_DIR, "JobCreateForm.tsx"),
      path.join(UI_DIR, "ExecutionControls.tsx"),
      path.join(UI_DIR, "SearchStatusCard.tsx"),
      path.join(UI_DIR, "QualifiedResultsPanel.tsx"),
      path.join(UI_DIR, "ResearchCompletionPanel.tsx"),
      path.join(UI_DIR, "StrategySearchWorkbench.tsx"),
      path.join(UI_DIR, "JobList.tsx"),
    ];
    const joined = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const phrase of FORBIDDEN_VISIBLE) {
      expect(joined.includes(phrase), `found forbidden: ${phrase}`).toBe(false);
    }
  });

  it("Korean field labels and primary CTA render", () => {
    const form =
      read("JobCreateForm.tsx") +
      read("guided/GuidedValidationStep.tsx") +
      read("visual/searchVisualCopy.ts");
    const guidedUi = [
      "guided/GuidedApproachEssentials.tsx",
      "guided/GuidedStrategyScopeSummary.tsx",
      "guided/GuidedMobileScopeSummary.tsx",
      "visual/StrategySearchScopeMap.tsx",
    ]
      .map((f) => read(f))
      .join("\n");
    const labels = form + guidedUi;
    expect(labels).toContain("탐색 대상");
    expect(labels).toContain("탐색 시간");
    expect(form).toContain("탐색 프리셋");
    expect(form).toContain("최대 허용 낙폭");
    expect(form).not.toContain('data-testid="ss-research-basis"');
    expect(form).toContain("고급 설정");
    expect(form).toContain("추가 탐색 설정");
    expect(read("guided/GuidedAutomaticObjectivePanel.tsx")).toContain(
      "시간 기준 자동 탐색",
    );
    expect(read("guided/GuidedAutomaticObjectivePanel.tsx")).toContain(
      "목표 기준 자동 탐색",
    );
    expect(form).toContain("탐색 시작");
    expect(form).not.toContain("자동 탐색 시작");
    expect(form).not.toContain("선택 범위로 탐색 시작");
    expect(form).toContain("탐색 이름");
    expect(form).toContain("목표 합격 후보");
    expect(form).toContain("비용 1.5배 추가 검증");
    expect(form).toContain("파라미터를 조금 바꿔 다시 확인");
    expect(form).toContain("전문가 조건");
    expect(form).toContain("설정 저장 (선택)");
  });

  it("settings sections use Korean titles on unified form", () => {
    const form =
      read("JobCreateForm.tsx") +
      read("guided/GuidedApproachEssentials.tsx") +
      read("guided/GuidedValidationStep.tsx");
    for (const title of [
      "탐색 깊이 · 시간",
      "패턴 · 조합 조건",
      "패턴 탐색",
      "패턴 세부 설정",
      "위험 · 레버리지",
      "후보 평가",
      "실행 및 자원 제한",
      "전문가 조건",
      "현재 적용 설정",
    ]) {
      expect(form).toContain(title);
    }
  });

  it("empty state renders Korean title and explanation", () => {
    const src = read("QualifiedResultsPanel.tsx");
    expect(src).toContain("합격 전략 대기 중");
    expect(src).toContain("아직 합격 전략이 없습니다");
    expect(src).toContain("연구가 진행 중입니다");
    expect(src).toContain("합격 전략이 없습니다");
    expect(src).toContain(
      "탐색을 시작하면 기준을 통과한 전략이 이곳에 표시됩니다.",
    );
  });

  it("completion panel uses clear Korean research summary fields", () => {
    const src = read("ResearchCompletionPanel.tsx");
    expect(src).toContain("부분 완료");
    expect(src).toContain("정상 완료");
    expect(src).toContain("사용자 중지");
    expect(src).toContain("일시정지");
    expect(src).toContain("연구 시간");
    expect(src).toContain("평가");
    expect(src).toContain("통과 후보");
    expect(src).toContain("탐색 게이트 통과");
    expect(src).toContain("저장 후보 목록");
    expect(src).toContain("등록");
    expect(src).toContain("백테스트 추천");
    expect(src).toContain("최종 정리 후 최고");
    expect(src).toContain("실시간 탐색 최고");
    expect(src).toContain("최고 안정");
    expect(src).toContain("이 탐색 결과");
    expect(src).toContain("개선 탐색");
    expect(src).toContain("새 탐색");
    expect(src).not.toContain("개발자 정보");
    expect(src).toContain("ss-completion-primary-metrics");
    expect(src).toContain("ss-completion-top10-saved");
    expect(src).not.toMatch(/\bcancelled\b.*ss-completion-status-line/);
    expect(src).not.toContain("summary.registeredStrategies");
  });

  it("history list shows Korean retention note and delete label", () => {
    const src = read("JobList.tsx");
    expect(src).toContain("최근 탐색 기록");
    expect(src).toContain("개를 표시합니다");
    expect(src).toContain("ss-history-retention-note");
    expect(src).toContain("기록 삭제");
    expect(src).toContain("이전 기록 보기");
    const wb = read("StrategySearchWorkbench.tsx");
    expect(wb).toContain("STRATEGY_SEARCH_HISTORY_RETENTION_NOTE");
    expect(wb).toContain("ss-open-results");
    expect(wb).toContain("전체 결과");
    expect(wb).toContain("이 탐색 결과");
  });

  it("API payload behavior remains unchanged", () => {
    const form = createDefaultOperatorFormState();
    const validated = buildCreateBodyIfValid(form);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const body = validated.body;
    expect(body.operatorPlan).toBeTruthy();
    expect(body.symbols.length).toBeGreaterThan(0);
    expect(body.timeframe).toBeTruthy();
    const again = operatorFormToCreateBody(form);
    expect(again.operatorPlan?.candidateBudget).toBe(
      body.operatorPlan?.candidateBudget,
    );
  });

  it("registration still requires explicit promote path", () => {
    const wb = read("StrategySearchWorkbench.tsx");
    expect(wb).toContain("promoteStrategySearchTrials");
    expect(wb).not.toContain("allPassed");
    expect(wb).toContain("ConfirmDialog");
  });

  it("retired SAFE research file is not present", () => {
    expect(fs.existsSync(SAFE)).toBe(false);
  });
});
