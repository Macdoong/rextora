import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { placeRankLabel } from "@/components/rextora/results/CandidateReturnDrawdownPlot";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("results interaction redesign", () => {
  const workbench = read("components/rextora/results/ResultsWorkbench.tsx");
  const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
  const plot = read("components/rextora/results/CandidateReturnDrawdownPlot.tsx");
  const css = read("components/rextora/v3/results.css");
  const exportMenu = read("components/rextora/strategySearch/SearchJobExportMenu.tsx");

  it("shows history metadata before management actions", () => {
    expect(workbench).toContain('data-testid={`history-detail-${j.id}`}');
    expect(workbench).toContain("<dt>평가</dt>");
    expect(workbench).toContain("<dt>합격</dt>");
    expect(workbench).toContain("<dt>완료 상태</dt>");
    expect(workbench).toContain("보관됨");
    expect(workbench).toContain("일괄 관리에 선택");
    expect(workbench).not.toContain("이 탐색 선택");
    expect(workbench.indexOf("v3-res-history-facts")).toBeLessThan(
      workbench.indexOf("v3-res-history-footer"),
    );
  });

  it("keeps the active-search, archive, and delete handlers", () => {
    expect(workbench).toContain("이번 탐색으로 보기");
    expect(workbench).toContain("selectResearchJobForView(j.id)");
    expect(workbench).toContain("void archiveJob(j.id)");
    expect(workbench).toContain("void deleteJob(j.id)");
    expect(workbench).toContain("void restoreJob(j.id)");
    expect(workbench).toContain("전략 탐색 화면");
  });

  it("surfaces an incomplete deletion-audit receipt after the job itself is deleted", () => {
    expect(workbench).toContain('json.data?.auditStatus === "completion_pending"');
    expect(workbench).toContain("탐색은 삭제됐지만 감사 기록 확인이 필요합니다.");
  });

  it("separates history bulk quick selection from mutation actions", () => {
    expect(workbench).toContain('data-testid="history-bulk-quick"');
    expect(workbench).toContain('data-testid="history-bulk-mutate"');
    expect(workbench).toContain("빠른 선택");
    expect(workbench).toContain("선택 작업");
    expect(workbench).toContain('data-testid="select-failed-jobs"');
    expect(workbench).toContain('data-testid="bulk-archive"');
    expect(workbench).toContain('data-testid="bulk-delete"');
    expect(workbench.indexOf("history-bulk-quick")).toBeLessThan(
      workbench.indexOf("history-bulk-mutate"),
    );
  });

  it("keeps compare routing and the existing export menu", () => {
    expect(panel).toContain("buildSearchCompareHref({ left: props.exportJob.jobId })");
    expect(panel).toContain("<SearchJobExportMenu");
    expect(panel).toContain("비교 화면 열기");
    expect(panel).toContain("후보 비교하기");
    expect(panel).not.toMatch(/xlsx/i);
    expect(exportMenu).toContain('runExport("pdf")');
    expect(exportMenu).toContain('runExport("csv")');
    expect(exportMenu).toContain('runExport("json")');
    expect(exportMenu).not.toMatch(/xlsx/i);
  });

  it("keeps group rank history compact and non-group changes real", () => {
    expect(panel).toContain("groupScopedRankHistory({ snapshots: [] })");
    expect(panel).toContain("현재 그룹 기준의 이전 순위 기록은 아직 제공되지 않습니다.");
    expect(panel).not.toContain("참고 · 순위 변동");
    expect(panel).toContain('data-testid="rank-change-list"');
    expect(panel).toContain("rankChanges.map");
    expect(panel).not.toContain("pareto");
    expect(panel).not.toContain("best area");
  });

  it("uses circular halo, guides, and boundary-aware rank labels on the scatter", () => {
    expect(plot).toContain("formatMddAbsPct");
    expect(plot).toContain("formatPct");
    expect(plot).toContain("placeRankLabel");
    expect(plot).toContain("v3-res-plot-halo");
    expect(plot).toContain("v3-res-plot-focus-ring");
    expect(plot).toContain("v3-res-plot-guide");
    expect(plot).toContain("위로 갈수록 수익률 증가");
    expect(plot).toContain("오른쪽으로 갈수록 최대 낙폭 증가");
    expect(plot).not.toContain("v3-res-plot-selected-ring");
    expect(plot).not.toMatch(/<rect[^>]*plot/i);
    expect(panel).toContain("rank: pageModel.startIndex + index + 1");
    expect(panel).toContain("setPickedCandidateKey(id)");
    expect(panel).toContain("setPickedCandidateKey(key)");
    expect(panel).toContain("v3-res-plot-context-body");
    expect(panel).toContain("현재 판단");
    expect(plot).not.toMatch(/pareto|best area|good zone/i);
    expect(css).toContain(".v3-res-plot-hit:focus-visible .v3-res-plot-focus-ring");
    expect(css).toContain("prefers-reduced-motion: reduce");
    const rightEdge = placeRankLabel({ cx: 620, cy: 40, isFinal: false, isSelected: false });
    expect(rightEdge.textAnchor).toBe("end");
    expect(rightEdge.x).toBeLessThan(640);
  });

  it("uses only the current customer taxonomy in the full-width display legend", () => {
    const legend = panel.split("const DISPLAY_LEGEND")[1]?.split("function RowMenu")[0] ?? "";
    const bar = panel.split('data-testid="explorer-display-legend"')[1]?.split("</section>")[0] ?? "";
    expect(panel).toContain('className="v3-res-legend-bar"');
    expect(bar).toContain("DISPLAY_LEGEND.map");
    expect(bar).toContain("lg:grid-cols-4");
    expect(legend).toContain('label: "최종 추천"');
    expect(legend).toContain('label: "자격 충족"');
    expect(legend).toContain('label: "검토 대상"');
    expect(legend).toContain('label: "추가 검증 필요"');
    expect(legend).not.toContain("기본 검토 가능");
    expect(legend).not.toContain("최종 추천 가능");
    expect(bar).not.toContain("기본 검토 가능");
    expect(bar).not.toContain("최종 추천 가능");
    expect(panel.indexOf("explorer-display-legend")).toBeGreaterThan(
      panel.indexOf("explorer-toolbar"),
    );
  });

  it("polishes library extra filters disclosure spacing without changing filters", () => {
    expect(workbench).toContain('data-testid="library-extra-filters"');
    expect(workbench).toContain("v3-res-library-extra-filters");
    expect(workbench).toContain("상태별 전략 보기");
    expect(workbench).toContain("LIBRARY_FILTER_BUTTONS.filter");
    expect(workbench).toContain('data-testid={`library-filter-${id}`}');
    const filters = read("components/rextora/results/libraryFilterUtils.ts");
    expect(filters).toContain('id: "backtested"');
    expect(filters).toContain('id: "paper"');
    expect(filters).toContain('id: "live"');
    expect(filters).toContain('id: "archive"');
  });

  it("uses shared disclosure styling hooks across library, bulk, and history detail", () => {
    expect(workbench).toContain("v3-res-disclosure-panel");
    expect(workbench).toContain("v3-res-disclosure-body");
    expect(css).toContain(".v3-res-disclosure-panel");
    expect(css).toContain(".v3-res-disclosure-body");
    expect(css).toContain(".v3-res-history-footer");
  });
});
