// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ApprovalCenter } from "../components/rextora/agent/ApprovalCenter";
import type { ProposedAction } from "../src/lib/rextora/agent/proposedAction";
import type { AgentPlanDraft } from "../src/lib/rextora/agent/planDrafts";
import type { MissionTimeline } from "../src/lib/rextora/agent/missionTimeline";
import { buildApprovalDraft, buildBacktestPlanDraft, buildPaperPlanDraft, searchPlanToAgentPlan } from "../src/lib/rextora/agent/planDrafts";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { SEARCH_DEPTH_PROFILES as APPROVAL_DEPTH_PROFILES } from "../components/rextora/strategySearch/formDefaults";
import { SEARCH_DEPTH_PROFILES as CANONICAL_DEPTH_PROFILES } from "../src/lib/rextora/strategySearch/operatorProfiles";

const timeline = {} as MissionTimeline;

function toolPlanAction(): ProposedAction {
  return {
    actionId: "approval-tool-plan",
    actionType: "prepare_search_plan",
    summary: "탐색 계획 검토",
    reason: "사용자 승인 대기",
    targetRoute: "/strategy-search",
    strategyId: null,
    jobId: null,
    runId: null,
    symbol: "BTCUSDT",
    timeframe: "15m",
    parameters: { toolPlan: [{ toolId: "create_search", requiresApproval: true }] },
    requiresApproval: true,
    riskLevel: "medium",
    blockedReason: null,
    createdAt: "2026-10-14T00:00:00.000Z",
    expiresAt: "2026-10-14T01:00:00.000Z",
  };
}

function paperPrepareAction(): ProposedAction {
  return {
    ...toolPlanAction(),
    actionId: "approval-paper-prepare",
    actionType: "open_paper_approval",
    summary: "모의매매 계획 검토",
    targetRoute: "/paper-trading",
    parameters: { toolPlan: [{ toolId: "paper.prepare", requiresApproval: true }] },
  };
}

afterEach(() => cleanup());

describe("AI tool-plan approval availability", () => {
  it("shows Search approval settings from the exact queued create body, not a reconstructed draft", () => {
    const action = {
      ...toolPlanAction(),
      parameters: {
        toolPlan: [
          {
            toolId: "search.create",
            requiresApproval: true,
            arguments: {
              researchObjectiveKo: "BTC 15분 패턴 탐색",
              createBody: {
                symbols: ["BTCUSDT"],
                timeframe: "15m",
                evaluationWindows: [
                  {
                    fromOpenTime: Date.UTC(2025, 0, 1),
                    toOpenTime: Date.UTC(2025, 2, 31),
                    label: "주요 분석 구간",
                  },
                  {
                    fromOpenTime: Date.UTC(2025, 3, 1),
                    toOpenTime: Date.UTC(2025, 5, 30),
                    label: "추가 분석 구간",
                  },
                ],
                passPolicy: { thresholds: { minTradeCount: 12, maxMdd: 0.15 } },
                operatorPlan: {
                  candidateBudget: 37,
                  maxExperiments: 19,
                  maxRuntimeMs: 12 * 60_000,
                  patternSelectionMode: "manual",
                  selectedSpaceIds: ["order_block", "fvg"],
                },
                baseCostConfig: {
                  feeRate: 0.0004,
                  slippageRate: 0.0002,
                  spreadRate: 0.003,
                  applySpread: false,
                  fundingRate: 0.004,
                  applyFunding: false,
                },
              },
            },
          },
        ],
      },
    } satisfies ProposedAction;
    const mismatchingDraft = {
      kind: "search_plan",
      titleKo: "재구성된 탐색 초안",
      summaryKo: "다른 심볼의 초안",
      fields: [{ key: "symbol", labelKo: "심볼", value: "ETHUSDT" }],
      estimatedScopeKo: "",
      executionStarted: false,
      requiresApproval: true,
      validationOk: true,
      validationIssues: [],
      proposedAction: action,
      reviewRoute: "/strategy-search",
      openRoute: "/strategy-search",
    } satisfies AgentPlanDraft;
    render(
      <ApprovalCenter
        pendingAction={action}
        pendingPlan={mismatchingDraft}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const fields = screen.getByTestId("agent-approval-plan-fields");
    const reviewText = fields.textContent ?? "";
    for (const expected of [
      "비트코인", "15분봉", "2025-01-01", "2025-03-31", "37개", "19회",
      "추가 분석 구간: 2025-04-01 ~ 2025-06-30", "12분", "오더블럭", "가격 불균형",
      "최소 거래 12회", "최대 낙폭 15%", "0.04%", "0.02%", "스프레드 미적용", "펀딩 미적용",
      "탐색 계산 비용", "별도 가격 미산정", "0원으로 간주하지 마세요",
    ]) expect(reviewText).toContain(expected);
    expect(reviewText).not.toContain("이더리움");
    expect(reviewText).not.toContain("스프레드 0.3%");
    expect(reviewText).not.toContain("펀딩 0.4%");
  });

  it("shows authoritative pass thresholds from the typed Search command approval", () => {
    const plan = buildApprovalDraft(searchPlanToAgentPlan(buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 낙폭 12% 이하, 최소 거래 40회 이상, 최소 수익률 -5% 이상으로 조사해 주세요.",
    })));

    render(
      <ApprovalCenter
        pendingAction={plan.proposedAction}
        pendingPlan={plan}
        timeline={timeline}
        onApprove={() => {}}
      />,
    );

    const fields = screen.getByTestId("agent-approval-plan-fields");
    for (const expected of ["통과 기준", "최소 거래 40회", "최소 총수익 -5%", "최대 낙폭 12%"]) {
      expect(fields.textContent).toContain(expected);
    }
  });

  it("shows the exact Walk-Forward folds and fixed execution budget before approval", () => {
    const plan = searchPlanToAgentPlan(buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "2024-01-01부터 2024-04-29까지 BTCUSDT 15분봉을 워크포워드 검증하고 실험 3회, 최대 2분 동안 탐색해 주세요.",
    }));
    expect(plan.validationOk, plan.validationIssues.join(" | ")).toBe(true);
    expect(plan.typedCommand?.parameters.walkForwardProtocolRequest).toBeTruthy();
    render(
      <ApprovalCenter
        pendingAction={plan.proposedAction}
        pendingPlan={plan}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const reviewText = screen.getByTestId("agent-approval-plan-fields").textContent ?? "";
    for (const expected of [
      "워크포워드 일정", "폴드 1 학습 2024-01-01~2024-02-29",
      "검증 2024-03-01~2024-03-30", "폴드 2 학습 2024-01-01~2024-03-30",
      "검증 2024-03-31~2024-04-29", "후보 비교 기준", "패턴 이벤트 실행 모델",
      "폴드당 최대 3회", "폴드당 최대 2분", "동시 실행 1", "자동 재시도 없음",
    ]) expect(reviewText).toContain(expected);
    expect(reviewText).not.toContain("event_sequence_execution_price_v1");
  });

  it("marks absent Search settings as absent instead of inventing defaults", () => {
    const action = {
      ...toolPlanAction(),
      parameters: {
        toolPlan: [{
          toolId: "search.create",
          requiresApproval: true,
          arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        }],
      },
    } satisfies ProposedAction;
    render(
      <ApprovalCenter
        pendingAction={action}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const fields = screen.getByTestId("agent-approval-plan-fields");
    const reviewText = fields.textContent ?? "";
    for (const expected of ["분석 기간", "초기 후보 예산", "최대 실험 수", "최대 실행 시간", "패턴 범위", "비용 가정", "탐색 계산 비용"]) {
      expect(reviewText).toContain(expected);
    }
    expect(reviewText.match(/요청에 포함되지 않음/g)).toHaveLength(6);
    expect(reviewText).not.toContain("0.04%");
    expect(reviewText).not.toContain("오더블럭");
  });

  it("shows server-enforced default limits and explains that the candidate budget can replenish before approval", () => {
    for (const depth of ["fast", "standard", "deep"] as const) {
      expect(APPROVAL_DEPTH_PROFILES[depth]).toMatchObject({
        labelKo: CANONICAL_DEPTH_PROFILES[depth].labelKo,
        maxRuntimeMs: CANONICAL_DEPTH_PROFILES[depth].maxRuntimeMs,
      });
    }
    const action = {
      ...toolPlanAction(),
      parameters: {
        toolPlan: [{
          toolId: "search.create",
          requiresApproval: true,
          arguments: {
            createBody: {
              symbols: ["BTCUSDT"],
              timeframe: "15m",
              operatorPlan: {
                depthProfile: "standard",
                candidateBudget: 200,
                maxExperiments: null,
                maxRuntimeMs: null,
              },
            },
          },
        }],
      },
    } satisfies ProposedAction;
    render(
      <ApprovalCenter
        pendingAction={action}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const reviewText = screen.getByTestId("agent-approval-plan-fields").textContent ?? "";
    expect(reviewText).toContain("초기 후보 예산200개");
    expect(reviewText).toContain("최대 실험 수50,000회 (기본 상한)");
    expect(reviewText).toContain("최대 실행 시간30분 (표준 탐색 기본)");
    expect(reviewText).toContain("후보 예산은 초기 배정량입니다.");
    expect(reviewText).toContain("최대 50,000회 또는 30분까지 실행할 수 있으며");
  });

  it("does not claim the initial candidate budget can expand when it equals the hard cap", () => {
    const action = {
      ...toolPlanAction(),
      parameters: {
        toolPlan: [{
          toolId: "search.create",
          requiresApproval: true,
          arguments: {
            createBody: {
              symbols: ["BTCUSDT"],
              timeframe: "15m",
              operatorPlan: {
                depthProfile: "standard",
                candidateBudget: 2,
                maxExperiments: 2,
                maxRuntimeMs: 60_000,
              },
            },
          },
        }],
      },
    } satisfies ProposedAction;
    render(
      <ApprovalCenter
        pendingAction={action}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const reviewText = screen.getByTestId("agent-approval-plan-fields").textContent ?? "";
    expect(reviewText).toContain("초기 후보 예산2개");
    expect(reviewText).toContain("최대 실험 수2회");
    expect(reviewText).toContain("초기 후보 예산이 최대 실험 수와 같아 추가 증액되지 않습니다.");
    expect(reviewText).not.toContain("이후 단계별 증액");
  });

  it("does not disguise malformed supplied limits as server defaults", () => {
    const action = {
      ...toolPlanAction(),
      parameters: {
        toolPlan: [{
          toolId: "search.create",
          requiresApproval: true,
          arguments: {
            createBody: {
              symbols: ["BTCUSDT"],
              timeframe: "15m",
              operatorPlan: {
                depthProfile: "standard",
                candidateBudget: 5,
                maxExperiments: 0,
                maxRuntimeMs: "invalid",
              },
            },
          },
        }],
      },
    } satisfies ProposedAction;
    render(
      <ApprovalCenter
        pendingAction={action}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const reviewText = screen.getByTestId("agent-approval-plan-fields").textContent ?? "";
    expect(reviewText).toContain("최대 실험 수설정 확인 필요");
    expect(reviewText).toContain("최대 실행 시간설정 확인 필요");
    expect(reviewText).not.toContain("50,000회 (기본 상한)");
    expect(reviewText).not.toContain("실행 한도 안내");
  });

  it("fails closed when the server reports that tool-plan execution is unavailable", () => {
    const approve = vi.fn();
    render(
      <ApprovalCenter
        pendingAction={toolPlanAction()}
        timeline={timeline}
        toolPlanExecutionAvailable={false}
        onApprove={approve}
      />,
    );

    const button = screen.getByTestId("agent-approval-approve") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBe("agent-approval-unavailable");
    expect(screen.getByTestId("agent-approval-policy").textContent).toMatch(
      /AI 실행 기능이 꺼져 있어 지금은 실행할 수 없습니다/,
    );
    fireEvent.click(button);
    expect(approve).not.toHaveBeenCalled();
  });

  it("keeps a tool-plan approval enabled when the server confirms availability", () => {
    render(
      <ApprovalCenter
        pendingAction={toolPlanAction()}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    expect((screen.getByTestId("agent-approval-approve") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.getByTestId("agent-approval-policy").textContent).toMatch(
      /승인하면.*표시된 계획을.*(단 1회|한 번) 실행/,
    );
  });

  it("makes clear that Paper preparation approval is not research validation or Paper start", () => {
    render(
      <ApprovalCenter
        pendingAction={paperPrepareAction()}
        timeline={timeline}
        toolPlanExecutionAvailable
        onApprove={() => {}}
      />,
    );

    const policy = screen.getByTestId("agent-approval-policy").textContent ?? "";
    expect(policy).toContain("대기 상태 Paper 세션만 준비합니다");
    expect(policy).toContain("AI 추천이나 독립 검증 통과를 의미하지 않으며");
    expect(policy).toContain("실제 Paper 시작에는 별도 승인이 필요합니다");
    expect(screen.getByTestId("agent-approval-approve").textContent).toContain("승인하고 실행");
  });

  it("shows the authoritative Backtest assumptions inside the approval center", () => {
    const plan = buildApprovalDraft(buildBacktestPlanDraft({
      strategyId: "strategy-approved",
      strategyLabel: "검증 전략",
      symbol: "BTCUSDT",
      timeframe: "15m",
    }));

    render(
      <ApprovalCenter
        pendingAction={plan.proposedAction}
        pendingPlan={plan}
        timeline={timeline}
        onApprove={() => {}}
      />,
    );

    const reviewFields = screen.getByTestId("agent-approval-plan-fields");
    expect(reviewFields.textContent).toContain("10,000 USDT");
    expect(reviewFields.textContent).toContain("0.04% · 0.02%");
    expect(reviewFields.textContent).toContain("펀딩·스프레드 미적용");
    expect(reviewFields.textContent).toContain("Binance 캔들");
    expect(reviewFields.textContent).toContain("비용 스트레스");
  });

  it("shows the linked saved Backtest identity in the Paper preparation approval", () => {
    const plan = buildApprovalDraft(buildPaperPlanDraft({
      strategyId: "strategy-paper-evidence",
      strategyHash: "hash-paper-evidence",
      strategyLabel: "저장 전략",
      symbol: "BTCUSDT",
      timeframe: "15m",
      backtestRunId: "backtest-run-authoritative-123",
    }));

    render(
      <ApprovalCenter
        pendingAction={plan.proposedAction}
        pendingPlan={plan}
        timeline={timeline}
        onApprove={() => {}}
      />,
    );

    const reviewFields = screen.getByTestId("agent-approval-plan-fields");
    expect(reviewFields.textContent).toContain("저장 백테스트");
    expect(reviewFields.textContent).toContain("저장 실행을 모의매매 근거로 연결 · 실행 ID backtest-run-authoritative-123");
  });

  it("keeps approval disabled until the current session snapshot is synced", () => {
    const approve = vi.fn();
    const plan = buildApprovalDraft(buildPaperPlanDraft({
      strategyId: "strategy-paper-sync",
      strategyHash: "hash-paper-sync",
      backtestRunId: "backtest-run-sync",
    }));

    render(
      <ApprovalCenter
        pendingAction={plan.proposedAction}
        pendingPlan={plan}
        timeline={timeline}
        busy
        onApprove={approve}
      />,
    );

    const button = screen.getByTestId("agent-approval-approve") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("승인 정보 저장 중");
    fireEvent.click(button);
    expect(approve).not.toHaveBeenCalled();
  });

  it("does not gate the separate typed-command approval path", () => {
    render(
      <ApprovalCenter
        pendingAction={null}
        pendingPlan={{
          titleKo: "백테스트 실행 승인",
          typedCommand: { commandId: "cmd_test" },
        } as never}
        timeline={timeline}
        toolPlanExecutionAvailable={false}
        onApprove={() => {}}
      />,
    );

    expect((screen.getByTestId("agent-approval-approve") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("labels declining a candidate promotion as a rejection of this registration proposal", () => {
    const onCancel = vi.fn();
    const action = {
      ...toolPlanAction(),
      summary: "후보 2 등록 검토",
      parameters: {
        toolPlan: [{
          toolId: "results.promote",
          requiresApproval: true,
          arguments: {
            mode: "single",
            candidateRank: 2,
            expectedIteration: 17,
            expectedParamsHash: "candidate-hash-17",
          },
        }],
      },
    } satisfies ProposedAction;

    render(
      <ApprovalCenter
        pendingAction={action}
        timeline={timeline}
        toolPlanExecutionAvailable
        onCancel={onCancel}
      />,
    );

    const rejectProposal = screen.getByTestId("agent-approval-cancel");
    expect(rejectProposal.textContent).toContain("후보 등록 제안 거절");
    fireEvent.click(rejectProposal);
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
