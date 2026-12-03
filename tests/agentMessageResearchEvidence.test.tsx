// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgentMessage } from "../components/rextora/agent/AgentMessage";
import { factsFromResearchReport } from "../src/lib/rextora/agent/agentDataFetcher";
import type { AgentResponse } from "../src/lib/rextora/agent/types";
import type { AgentResearchReport } from "../src/lib/rextora/agent/v2/research/researchReport";

afterEach(() => cleanup());

describe("AI Desk research report evidence rendering", () => {
  it("shows same-Search candidate comparison facts by default without inventing or promoting results", () => {
    const response = {
      conclusionKo: "두 후보의 탐색 평가 구간을 비교했습니다.",
      facts: [
        { source: "strategy_search_jobs", labelKo: "비교 범위", value: "격리된 탐색 · 동일한 탐색 평가 내 후보 3번과 후보 7번. 독립 검증이나 추천을 뜻하지 않습니다.", fetchedAt: "2026-10-27T00:00:00.000Z" },
        { source: "strategy_search_jobs", labelKo: "후보 3 · 구간 A", value: "BTCUSDT 15m · 탐색 평가 수익률 12.00% · 탐색 평가 MDD -3.00% · 거래 20회", fetchedAt: "2026-10-27T00:00:00.000Z" },
        { source: "strategy_search_jobs", labelKo: "후보 7 · 구간 A", value: "BTCUSDT 15m · 탐색 평가 수익률 8.00% · 탐색 평가 MDD -2.00% · 거래 18회", fetchedAt: "2026-10-27T00:00:00.000Z" },
        { source: "strategy_search_jobs", labelKo: "탐색 내 비교 결과", value: "필수 평가 구간 전체에서 한 후보가 다른 후보보다 모두 낫다고 확인되지 않았습니다. 추천 또는 실행 승인이 아닙니다.", fetchedAt: "2026-10-27T00:00:00.000Z" },
      ],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-27T00:00:00.000Z",
      scope: { jobId: "job-candidate-comparison" },
    } as unknown as AgentResponse;

    render(<AgentMessage query="후보를 비교해줘" response={response} error={null} isLoading={false} />);

    const card = screen.getByTestId("agent-candidate-pair-comparison");
    expect(card.getAttribute("aria-label")).toBe("탐색 내 후보 비교 근거");
    expect(card.textContent).toContain("후보 3 · 구간 A");
    expect(card.textContent).toContain("후보 7 · 구간 A");
    expect(card.textContent).toContain("탐색 평가 수익률 12.00% · 탐색 평가 MDD -3.00% · 거래 20회");
    expect(card.textContent).toContain("추천 또는 실행 승인이 아닙니다");
    expect(card.textContent).not.toContain("독립 검증 통과");
    expect(screen.getByTestId("agent-evidence-toggle").getAttribute("aria-expanded")).toBe("false");
  });

  it("does not render a candidate comparison card without both candidates and an outcome", () => {
    const response = {
      conclusionKo: "결과를 확인했습니다.",
      facts: [
        { source: "strategy_search_jobs", labelKo: "비교 범위", value: "탐색 범위", fetchedAt: "2026-10-27T00:00:00.000Z" },
        { source: "strategy_search_jobs", labelKo: "후보 1 · 구간 A", value: "저장된 지표", fetchedAt: "2026-10-27T00:00:00.000Z" },
      ],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-27T00:00:00.000Z",
      scope: { jobId: "job-incomplete-candidate-comparison" },
    } as unknown as AgentResponse;

    render(<AgentMessage query="후보 비교" response={response} error={null} isLoading={false} />);

    expect(screen.queryByTestId("agent-candidate-pair-comparison")).toBeNull();
  });

  it("can hide an exact duplicate report card without hiding its conversation turn", () => {
    const response = {
      conclusionKo: "현재 저장된 탐색 상태입니다.",
      facts: [
        { source: "strategy_search_jobs", labelKo: "실험 퍼널", value: "10개" },
        { source: "strategy_search_jobs", labelKo: "검증 수준", value: "불충분한 증거" },
        { source: "strategy_search_jobs", labelKo: "추천 상태", value: "추천 없음" },
      ],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-22T00:00:00.000Z",
      scope: { jobId: "job-duplicate-report" },
    } as unknown as AgentResponse;

    render(
      <AgentMessage
        query="이전 결과를 다시 설명해줘"
        response={response}
        error={null}
        isLoading={false}
        hideResearchReportSummary
      />,
    );

    expect(screen.getByTestId("agent-message-turn")).toBeTruthy();
    expect(screen.getByTestId("agent-user-bubble").textContent).toBe("이전 결과를 다시 설명해줘");
    expect(screen.queryByTestId("agent-research-report-summary")).toBeNull();
  });

  it("clearly labels a provider-backed local fallback as neither model-authored nor verified research", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 초안을 준비했습니다.",
      explanationKo: "로컬 규칙으로 범위를 구성했습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-18T00:00:00.000Z",
      providerMeta: {
        provider: "openai",
        model: "gpt-5-mini",
        latencyMs: 50_000,
        errorKo: "AI 제공자 요청 시간 초과",
      },
      reasoningMeta: {
        reasoningId: "fallback-plan",
        fallbackUsed: true,
        provider: "local",
        model: "v1_fallback",
        validationOk: true,
        toolIds: ["search.create", "search.start"],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: {
        mode: "PLAN_AND_APPROVE",
        topic: "research",
        confidence: 1,
        resolvedReference: null,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: ["search.create"],
        requiresApproval: true,
        providerExpected: true,
        lifecycleInfluencedRouting: false,
        reason: "research planning",
      },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획을 준비해줘" response={response} error={null} isLoading={false} />);

    const notice = screen.getByTestId("agent-provider-fallback-notice");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("외부 AI 응답을 받지 못했습니다");
    expect(notice.textContent).toContain("외부 모델이 작성한 응답이 아닌 로컬 처리 결과");
    expect(notice.textContent).toContain("실제 연구 실행이나 검증된 성과를 뜻하지 않습니다");
    expect(notice.textContent).toContain("AI 제공자 요청 시간 초과");
  });

  it("shows the safe output-limit reason when an incomplete provider plan falls back", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "로컬 규칙으로 탐색 초안을 준비했습니다.",
      explanationKo: "외부 응답이 완료되지 않았습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-18T00:00:00.000Z",
      providerMeta: {
        provider: "openai",
        model: "gpt-5-mini",
        latencyMs: 45_000,
        errorKo: "AI 응답이 출력 한도에 도달해 중단되었습니다. 완료된 계획으로 처리하지 않았습니다.",
        errorCategory: "provider_output_incomplete",
      },
      reasoningMeta: {
        reasoningId: "incomplete-provider-plan",
        fallbackUsed: true,
        provider: "local",
        model: "v1_fallback",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { mode: "PLAN_AND_APPROVE", providerExpected: true },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획을 준비해줘" response={response} error={null} isLoading={false} />);

    const notice = screen.getByTestId("agent-provider-fallback-notice");
    expect(notice.textContent).toContain("출력 한도에 도달해 중단되었습니다");
    expect(notice.textContent).toContain("완료된 계획으로 처리하지 않았습니다");
  });

  it("links unconfigured spend-budget fallbacks and shows only the request quote", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 초안을 준비했습니다.",
      explanationKo: "월간 추정 한도 설정을 확인하세요.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-19T00:00:00.000Z",
      providerMeta: {
        provider: "local",
        model: "v1_fallback",
        latencyMs: 0,
        errorKo: "외부 AI 요청 전에 월간 추정 사용 한도를 설정해야 합니다.",
        errorCategory: "provider_spend_budget_not_configured",
        spendBudgetEstimate: {
          requestMaximumUsd: 0.0185,
          monthUtc: "2026-10",
          configuredLimitUsd: null,
          monthlyEstimatedCommittedUsd: null,
          minimumLimitUsd: null,
        },
      },
      reasoningMeta: {
        reasoningId: "budget-fallback",
        fallbackUsed: true,
        provider: "local",
        model: "v1_fallback",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { mode: "PLAN_AND_APPROVE", providerExpected: true },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획" response={response} error={null} isLoading={false} />);

    const link = screen.getByTestId("agent-provider-budget-settings-link");
    expect(link.getAttribute("href")).toBe("/settings#ai");
    expect(link.textContent).toContain("AI 사용 한도 설정 확인");
    const estimate = screen.getByTestId("agent-provider-budget-estimate");
    expect(estimate.textContent).toContain("요청 비용 상한 추정액 $0.018500 USD");
    expect(estimate.textContent).not.toContain("필요 최소 한도");
  });

  it("shows a conservative request quote and minimum monthly limit for a blocked plan", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "로컬 규칙으로 탐색 계획을 준비했습니다.",
      explanationKo: "비용 한도에서 외부 요청이 차단되었습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-19T00:00:00.000Z",
      providerMeta: {
        provider: "local",
        model: "v1_fallback",
        latencyMs: 0,
        errorKo: "AI 추정 비용 한도에 따라 요청을 차단했습니다.",
        errorCategory: "provider_spend_budget_blocked",
        spendBudgetEstimate: {
          requestMaximumUsd: 0.0185,
          monthUtc: "2026-10",
          configuredLimitUsd: 0.01,
          monthlyEstimatedCommittedUsd: 0,
          minimumLimitUsd: 0.0185,
        },
      },
      reasoningMeta: {
        reasoningId: "budget-estimate-fallback",
        fallbackUsed: true,
        provider: "local",
        model: "v1_fallback",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { mode: "PLAN_AND_APPROVE", providerExpected: true },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획" response={response} error={null} isLoading={false} />);

    const estimate = screen.getByTestId("agent-provider-budget-estimate");
    expect(estimate.textContent).toContain("요청 비용 상한 추정액 $0.018500 USD");
    expect(estimate.textContent).toContain("실제 청구액이 아닙니다");
    expect(estimate.textContent).toContain("기존 추정·예약액 $0.000000 USD");
    expect(estimate.textContent).toContain("필요 최소 한도 $0.018500 USD (현재 $0.010000 USD)");
  });

  it("does not link ordinary provider failures to spend-budget settings", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "로컬 규칙으로 탐색 초안을 준비했습니다.",
      explanationKo: "외부 응답을 받지 못했습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-19T00:00:00.000Z",
      providerMeta: {
        provider: "local",
        model: "v1_fallback",
        latencyMs: 0,
        errorKo: "AI 제공자 요청 시간 초과",
        errorCategory: "provider_timeout",
      },
      reasoningMeta: {
        reasoningId: "timeout-fallback",
        fallbackUsed: true,
        provider: "local",
        model: "v1_fallback",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { mode: "PLAN_AND_APPROVE", providerExpected: true },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획" response={response} error={null} isLoading={false} />);

    expect(screen.queryByTestId("agent-provider-budget-settings-link")).toBeNull();
  });

  it("does not show a provider-fallback notice for a successful model response", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 계획을 준비했습니다.",
      explanationKo: "계획을 확인하세요.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "llm",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-18T00:00:00.000Z",
      providerMeta: {
        provider: "openai",
        model: "gpt-5-mini",
        latencyMs: 1200,
        spendBudgetEstimate: {
          requestMaximumUsd: 0.0045,
          monthUtc: "2026-10",
          configuredLimitUsd: 1,
          monthlyEstimatedCommittedUsd: 0.01,
          minimumLimitUsd: 0.0145,
          researchRunLimitUsd: 0.5,
          researchRunCommittedUsd: 0.02,
          researchRunMinimumLimitUsd: 0.0245,
        },
      },
      reasoningMeta: {
        reasoningId: "provider-plan",
        fallbackUsed: false,
        provider: "openai",
        model: "gpt-5-mini",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { providerExpected: true },
    } as unknown as AgentResponse;

    render(<AgentMessage query="탐색 계획을 준비해줘" response={response} error={null} isLoading={false} />);

    expect(screen.queryByTestId("agent-provider-fallback-notice")).toBeNull();
    const estimate = screen.getByTestId("agent-provider-budget-estimate");
    expect(estimate.textContent).toContain("사전 예약 상한 추정액 $0.004500 USD");
    expect(estimate.textContent).toContain("월간 한도 $1.000000 USD");
    expect(estimate.textContent).toContain("이 연구 계획의 AI 요청 한도 $0.500000 USD");
    expect(estimate.textContent).toContain("실제 청구액이 아닙니다");
  });

  it.each([false, true])(
    "does not present an unknown plan-spend estimate as zero (fallback=%s)",
    (fallbackUsed) => {
      const response = {
        intentType: "prepare_search_plan",
        conclusionKo: "탐색 계획을 준비했습니다.",
        explanationKo: "계획을 확인하세요.",
        facts: [],
        interpretationKo: "",
        interpretationSource: fallbackUsed ? "local" : "llm",
        actions: [],
        safetyBlocked: false,
        respondedAt: "2026-10-18T00:00:00.000Z",
        providerMeta: {
          provider: fallbackUsed ? "local" : "openai",
          model: fallbackUsed ? "v1_fallback" : "gpt-5-mini",
          latencyMs: 1200,
          ...(fallbackUsed ? { errorKo: "외부 AI 응답을 받지 못했습니다." } : {}),
          spendBudgetEstimate: {
            requestMaximumUsd: 0.0045,
            monthUtc: "2026-10",
            configuredLimitUsd: 1,
            monthlyEstimatedCommittedUsd: 0.01,
            minimumLimitUsd: 0.0145,
            researchRunLimitUsd: 0.5,
            researchRunCommittedUsd: null,
            researchRunMinimumLimitUsd: null,
          },
        },
        reasoningMeta: {
          reasoningId: "provider-plan-unknown-run-spend",
          fallbackUsed,
          provider: fallbackUsed ? "local" : "openai",
          model: fallbackUsed ? "v1_fallback" : "gpt-5-mini",
          validationOk: true,
          toolIds: [],
          verifiedFactRefs: [],
          requestHash: null,
        },
        conversationRoute: { providerExpected: true },
      } as unknown as AgentResponse;

      render(<AgentMessage query="탐색 계획을 준비해줘" response={response} error={null} isLoading={false} />);

      const estimate = screen.getByTestId("agent-provider-budget-estimate");
      expect(estimate.textContent).toContain(fallbackUsed
        ? "연구 계획 누적 추정·예약액 확인 불가"
        : "요청 전 계획 누적액 확인 불가");
      expect(estimate.textContent).not.toContain("$0.000000 USD");
    },
  );

  it("does not label a normal local response as a provider failure when no provider was expected", () => {
    const response = {
      intentType: "read_status",
      conclusionKo: "현재 저장 상태를 확인했습니다.",
      explanationKo: "연결된 저장 자료를 기준으로 안내합니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-18T00:00:00.000Z",
      reasoningMeta: {
        reasoningId: "local-response",
        fallbackUsed: true,
        provider: "local",
        model: "deterministic",
        validationOk: true,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: { providerExpected: false },
    } as unknown as AgentResponse;

    render(<AgentMessage query="현재 상태를 알려줘" response={response} error={null} isLoading={false} />);

    expect(screen.queryByTestId("agent-provider-fallback-notice")).toBeNull();
  });

  it("shows an explicit customer-facing warning when provider usage persistence failed", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "연구 계획을 준비했습니다.",
      explanationKo: "외부 AI 응답 출처와 비용 기록 상태를 확인하세요.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "llm",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-16T00:00:00.000Z",
      providerMeta: {
        provider: "openai",
        model: "test-model",
        latencyMs: 10,
        usageRecordStatus: "failed",
      },
    } as unknown as AgentResponse;

    render(<AgentMessage query="연구 계획을 준비해줘" response={response} error={null} isLoading={false} />);

    const warning = screen.getByTestId("agent-provider-usage-warning");
    expect(warning.getAttribute("role")).toBe("status");
    expect(warning.textContent).toContain("사용량 기록을 저장하지 못했습니다");
    expect(warning.textContent).toContain("비용을 0으로 간주하지 마세요");
    expect(warning.textContent).toContain("실제 청구액은 제공자 청구 내역");
  });

  it("discloses whether hypotheses came from a model, local fallback, or an unrecorded source", () => {
    const baseResponse = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 초안을 준비했습니다.",
      explanationKo: "가설은 아직 검증되지 않았습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-16T00:00:00.000Z",
      researchHypotheses: [{
        titleKo: "추세선 가설",
        hypothesisKo: "조건 조합을 검토합니다.",
        rationaleKo: "검증 전 가정입니다.",
        testablePredictionKo: "저장 결과를 확인합니다.",
        falsificationCriteriaKo: "기준 미충족 시 지지하지 않습니다.",
        assumptionsKo: [],
        status: "untested" as const,
      }],
    };
    const renderOrigin = (fallbackUsed?: boolean) => {
      const response = {
        ...baseResponse,
        ...(fallbackUsed === undefined
          ? {}
          : {
              reasoningMeta: {
                reasoningId: "reasoning-origin",
                fallbackUsed,
                provider: fallbackUsed ? "local" : "openai",
                model: fallbackUsed ? "v1_fallback" : "gpt-5-mini",
                validationOk: !fallbackUsed,
                toolIds: [],
                verifiedFactRefs: [],
                requestHash: null,
              },
            }),
      } as unknown as AgentResponse;
      render(
        <AgentMessage
          query="탐색 계획을 준비해줘"
          response={response}
          error={null}
          isLoading={false}
        />,
      );
      return screen.getByTestId("agent-research-hypothesis-origin");
    };

    const localOrigin = renderOrigin(true);
    expect(localOrigin.getAttribute("data-origin")).toBe("local");
    expect(localOrigin.textContent).toContain("로컬 규칙 기반 초안");
    expect(localOrigin.textContent).toContain("외부 AI 모델이 생성한 내용이 아닙니다");
    cleanup();

    const modelOrigin = renderOrigin(false);
    expect(modelOrigin.getAttribute("data-origin")).toBe("model");
    expect(modelOrigin.textContent).toContain("AI 모델 제안");
    cleanup();

    const unknownOrigin = renderOrigin();
    expect(unknownOrigin.getAttribute("data-origin")).toBe("unknown");
    expect(unknownOrigin.textContent).toContain("생성 경로가 저장되어 있지 않습니다");
  });

  it("uses persisted hypothesis provenance when the live reasoning metadata is no longer available", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 초안을 준비했습니다.",
      explanationKo: "검증 전 제안입니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-16T00:00:00.000Z",
      researchHypotheses: [{
        titleKo: "저장된 로컬 가설",
        hypothesisKo: "조건을 검토합니다.",
        rationaleKo: "검증 전 가정입니다.",
        testablePredictionKo: "저장 결과를 확인합니다.",
        falsificationCriteriaKo: "기준 미충족 시 지지하지 않습니다.",
        assumptionsKo: [],
        origin: "local_fallback",
        status: "untested" as const,
      }],
    } as unknown as AgentResponse;

    render(<AgentMessage query="이전 탐색 보고서" response={response} error={null} isLoading={false} />);

    expect(screen.getByTestId("agent-research-hypothesis-origin").getAttribute("data-origin")).toBe("local");
    expect(screen.getByTestId("agent-research-hypothesis-origin").textContent).toContain("외부 AI 모델이 생성한 내용이 아닙니다");
  });

  it("makes missing provider-backed planning hypotheses explicit without inventing any", () => {
    const response = {
      intentType: "prepare_search_plan",
      conclusionKo: "탐색 범위를 준비했습니다.",
      explanationKo: "실제 결과는 아직 없습니다.",
      facts: [],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-16T00:00:00.000Z",
      researchHypotheses: [],
      reasoningMeta: {
        reasoningId: "reasoning-1",
        fallbackUsed: true,
        provider: "local",
        model: "fallback",
        validationOk: false,
        toolIds: [],
        verifiedFactRefs: [],
        requestHash: null,
      },
      conversationRoute: {
        mode: "PLAN_AND_APPROVE",
        topic: "research",
        confidence: 1,
        resolvedReference: null,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: ["search.create"],
        requiresApproval: true,
        providerExpected: true,
        lifecycleInfluencedRouting: false,
        reason: "research planning",
      },
    } as unknown as AgentResponse;

    render(
      <AgentMessage
        query="BTC 연구 계획을 만들어줘"
        response={response}
        error={null}
        isLoading={false}
      />,
    );

    const unavailable = screen.getByTestId("agent-research-hypotheses-unavailable");
    expect(unavailable.textContent).toContain("AI 연구 가설 미생성");
    expect(unavailable.textContent).toContain("실제 실험이나 검증된 가설이 아닙니다");
    expect(screen.queryByTestId("agent-research-hypotheses")).toBeNull();
    expect(document.body.textContent).not.toMatch(/수익률\s*\d|승률\s*\d|MDD\s*\d/);
  });

  it("renders persisted costs, limitations, recommendation rationale, and linked Backtest facts on disclosure", () => {
    const report = {
      source: {
        jobId: "job-private-ref",
        status: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:10:00.000Z",
      },
      objective: {
        searchName: "BTC 15m research",
        userObjectiveKo: "낙폭을 제한하며 BTC를 조사합니다.",
        unavailableReasonKo: "",
      },
      researchHypotheses: [{
        titleKo: "오더블럭 재접촉",
        hypothesisKo: "구간 재접촉 뒤 반응을 살펴봅니다.",
        rationaleKo: "검증 전 사전 가정입니다.",
        testablePredictionKo: "연결 영역 평가 결과를 살핍니다.",
        falsificationCriteriaKo: "사전 기준을 충족하지 못하면 기각합니다.",
        assumptionsKo: [],
        patternSpaceLabelKo: "오더블럭",
        searchEvaluatedCount: 3,
        searchSpaceStatusKo: "완료",
        status: "untested" as const,
      }, {
        titleKo: "미연결 거래량 가설",
        hypothesisKo: "거래량 변화와 후보 진입 간 관계를 살펴봅니다.",
        rationaleKo: "지원 탐색 영역에 대응하는 실행 조건이 없습니다.",
        testablePredictionKo: "사전 정의된 거래량 조건의 결과를 비교합니다.",
        falsificationCriteriaKo: "미리 정한 충분한 표본에서 차이가 없으면 지지하지 않습니다.",
        assumptionsKo: [],
        patternSpaceLabelKo: "탐색 영역 연결 없음",
        searchEvaluatedCount: null,
        searchSpaceStatusKo: "탐색 영역 미연결",
        searchSpaceEvidence: {
          coverage: "not_mapped" as const,
          evaluatedTrialCount: null,
          gatePassedTrialCount: null,
        },
        status: "untested" as const,
      }, {
        titleKo: "귀속 불완전 가설",
        hypothesisKo: "일부 평가 기록의 영역 연결을 확인할 수 없습니다.",
        rationaleKo: "저장된 근거에서 탐색 영역 귀속이 불완전합니다.",
        testablePredictionKo: "완전한 귀속 근거가 있을 때만 내부 기준을 판정합니다.",
        falsificationCriteriaKo: "귀속이 불완전하면 판정을 보류합니다.",
        assumptionsKo: [],
        patternSpaceLabelKo: "오더블럭",
        searchEvaluatedCount: null,
        searchSpaceStatusKo: "귀속 근거 불완전",
        searchSpaceEvidence: {
          coverage: "partial" as const,
          evaluatedTrialCount: null,
          gatePassedTrialCount: null,
        },
        status: "untested" as const,
      }],
      scope: {
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        analysisStartUtc: "2024-01-01T00:00:00.000Z",
        analysisEndUtc: "2025-01-01T00:00:00.000Z",
        evaluationWindowIds: ["train-a"],
        dataVersion: "data-v1",
        searchVersion: "search-v1",
      },
      dataEvidence: { status: "missing", attempts: [] },
      experiments: {
        evaluatedCount: 3,
        persistedTrialCount: 3,
        gatePassedCount: 1,
        searchGateCandidateCount: 0,
        rejectedTrialCount: 2,
        failedTrialCountWithoutCustomerReason: 1,
        rejectionReasons: [],
      },
      validation: {
        status: "INSUFFICIENT_EVIDENCE",
        checks: {
          searchCostStress: "partial",
          searchParameterJitter: "not_run",
        },
        missingEvidenceKo: ["독립된 워크포워드 검증이 없습니다."],
      },
      heldOutValidation: {
        status: "not_reserved",
        evaluatedWindows: [],
        reservation: null,
        unavailableReasonKo: null,
      },
      recommendation: {
        status: "NO_RECOMMENDATION",
        policyStatus: "defined",
        policyVersion: "research-review-pareto-v1",
        candidateEvidenceRefs: [],
        validationCandidateEvidenceRefs: [],
        policyExplanationKo: "research-review-pareto-v1 사용자 검토 후보 정책입니다.",
        rationaleKo: ["독립 검증이 없어 추천을 보류합니다."],
        nextActionKo: "워크포워드 검증을 완료하기 전에는 추천하지 마세요.",
      },
      costAssumptions: {
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0003,
      },
      limitationsKo: [
        "실제 평가 입력 캔들의 전체 스냅샷 증거가 없습니다.",
        "서로 다른 탐색 작업 간 후보를 반복 비교할 때 발생하는 선택 편향에 대한 순차 다중검정 보정은 적용되지 않았습니다.",
      ],
      candidates: [{
        rank: 1,
        name: "실증 후보",
        symbol: "BTCUSDT",
        timeframe: "15m",
        statusKo: "탐색 내부 게이트 통과",
        searchChecks: { costStress: "passed", parameterJitter: "not_recorded" },
        metrics: { totalReturn: 0.1, mdd: 0.05, tradeCount: 18, winRate: 0.59, profitFactor: 1.3, totalCost: 0.01 },
      }, {
        rank: 2,
        name: "미확인 지표 후보",
        symbol: "BTCUSDT",
        timeframe: "15m",
        statusKo: "검토 필요",
        searchChecks: { costStress: "failed", parameterJitter: "passed" },
        metrics: { totalReturn: null, mdd: null, tradeCount: null, winRate: null, profitFactor: null, totalCost: null },
      }],
      rejectedTrials: [{
        evidenceRef: "trial:job-private-ref#0",
        attempt: 1,
        name: "Fair Value Gap · 균형형",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        rejectionReasonsKo: ["파라미터 민감도 기준 미통과"],
        costStressStatus: "passed",
        parameterSensitivityStatus: "failed",
        parameterSensitivityEvidence: {
          sampleCount: 2,
          passedSampleCount: 2,
          minimumPassRate: 1,
          observedPassRate: 1,
          maximumAllowedDropRatio: 0.35,
          observedMaximumDropRatio: 0.82,
          dropBasisKo: "균형 종합 평가 점수",
        },
      }],
      linkedBacktests: [{
        runId: "run-private-ref",
        strategyId: "strategy-private-ref",
        iteration: 2,
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.1,
        mdd: 0.05,
        tradeCount: 18,
        profitFactor: 1.3,
        totalCostUsdt: 10.5,
        dataSource: "binance",
        feeRate: 0.0004,
        slippageRate: 0.0002,
        dataVersion: "data-v1",
        engineVersion: "engine-v1",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
        actualLastCandleTime: "2025-01-31T23:45:00.000Z",
      }],
      backtestScan: { limit: 100, limitReached: false },
    } as unknown as AgentResearchReport;
    const response = {
      intentType: "research_analysis",
      conclusionKo: "탐색 결과를 확인했습니다.",
      explanationKo: "근거를 펼쳐 비용과 검증 공백을 확인하세요.",
      facts: factsFromResearchReport(report),
      researchReport: {
        searchName: "BTC 15m research",
        objectiveKo: "낙폭을 제한하며 BTC를 조사합니다.",
        execution: {
          depthProfile: "standard",
          candidateBudget: 40,
          maxExperiments: 80,
          stageBatchSize: 20,
          maxRuntimeMs: 12 * 60_000,
          runtimeLimitStatus: "configured",
          activeElapsedMs: 125_000,
          computeCostUsd: null,
          computeCostStatus: "not_priced",
        },
        limitationsKo: report.limitationsKo,
        paperFollowUpEvidence: {
          paperSessionId: "paper_session_for_report",
          strategyName: "검토 중인 모의 전략",
          symbol: "ETHUSDT",
          timeframe: "1h",
          capturedAt: "2026-10-18T00:00:00.000Z",
          sessionUpdatedAt: "2026-10-17T23:59:00.000Z",
          paperMetrics: {
            realizedPnl: -25,
            unrealizedPnl: 12.5,
            tradeCount: 1,
            realizedMaxDrawdownPct: 2.5,
            realizedDrawdownTrackingStartedAt: "2026-10-17T00:00:00.000Z",
          },
          backtestBaseline: {
            status: "verified" as const,
            runId: "baseline_run_for_report",
            symbol: "ETHUSDT",
            timeframe: "1h",
            metrics: { totalReturn: 0.08, mdd: -0.05, tradeCount: 12, winRate: 0.5, profitFactor: 1.2 },
          },
        },
        settingProvenance: {
          status: "partial" as const,
          explicitRequirements: [],
          knownDefaults: [],
          settingSources: [
            { key: "symbol", valueKo: "ETHUSDT", reasonKo: "기본 심볼", origin: "verified_default", status: "applied" },
            { key: "timeframe", valueKo: "15m", reasonKo: "이전 Search 설정", origin: "inherited_context", status: "applied" },
            { key: "patterns", valueKo: "Order Block", reasonKo: "검토 전 설정", origin: "planner_assumption", status: "applied" },
            { key: "feeRate", valueKo: "0.001", reasonKo: "금액 출처 미확인", origin: "unknown", status: "mismatch" },
          ],
          unresolvedRequirements: ["샤프 비율 조건"],
          otherSettingsSource: "not_recorded" as const,
        },
        researchHypotheses: [{
          titleKo: "오더블럭 재접촉",
          hypothesisKo: "구간 재접촉 뒤 반응을 살펴봅니다.",
          rationaleKo: "검증 전 사전 가정입니다.",
          testablePredictionKo: "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
          falsificationCriteriaKo: "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.",
          assumptionsKo: [],
          patternSpaceLabelKo: "오더블럭",
          searchEvaluatedCount: 3,
          searchSpaceStatusKo: "완료",
          searchSpaceEvidence: {
            coverage: "complete",
            evaluatedTrialCount: 3,
            gatePassedTrialCount: 1,
          },
          outcomeEvaluation: {
            rule: "search_family_gate_pass_count_at_least_one_v1",
            status: "prediction_met",
            criteriaKo: "완료된 해당 탐색 영역의 내부 게이트 통과 후보 1개 이상",
            evaluatedTrialCount: 3,
            gatePassedTrialCount: 1,
            explanationKo: "저장 실험 3개 중 1개가 해당 탐색 내부 게이트를 통과했습니다.",
            limitationKo: "이 결과는 저장된 탐색 영역의 개수 기준만 평가합니다. 자연어 가설의 인과 설명, 미사용 표본 성과, 전략 적합성, 추천 또는 Paper·Live 권한을 검증하지 않습니다.",
          },
          status: "untested" as const,
        }, {
          titleKo: "미연결 거래량 가설",
          hypothesisKo: "거래량 변화와 후보 진입 간 관계를 살펴봅니다.",
          rationaleKo: "지원 탐색 영역에 대응하는 실행 조건이 없습니다.",
          testablePredictionKo: "사전 정의된 거래량 조건의 결과를 비교합니다.",
          falsificationCriteriaKo: "미리 정한 충분한 표본에서 차이가 없으면 지지하지 않습니다.",
          assumptionsKo: [],
          patternSpaceLabelKo: "탐색 영역 연결 없음",
          searchEvaluatedCount: null,
          searchSpaceStatusKo: "탐색 영역 미연결",
          searchSpaceEvidence: {
            coverage: "not_mapped",
            evaluatedTrialCount: null,
            gatePassedTrialCount: null,
          },
          status: "untested" as const,
        }, {
          titleKo: "귀속 불완전 가설",
          hypothesisKo: "일부 평가 기록의 영역 연결을 확인할 수 없습니다.",
          rationaleKo: "저장된 근거에서 탐색 영역 귀속이 불완전합니다.",
          testablePredictionKo: "완전한 귀속 근거가 있을 때만 내부 기준을 판정합니다.",
          falsificationCriteriaKo: "귀속이 불완전하면 판정을 보류합니다.",
          assumptionsKo: [],
          patternSpaceLabelKo: "오더블럭",
          searchEvaluatedCount: null,
          searchSpaceStatusKo: "귀속 근거 불완전",
          searchSpaceEvidence: {
            coverage: "partial",
            evaluatedTrialCount: null,
            gatePassedTrialCount: null,
          },
          status: "untested" as const,
        }],
        scope: { symbols: ["BTCUSDT"], timeframe: "15m", analysisStartUtc: "2024-01-01T00:00:00.000Z", analysisEndUtc: "2025-01-01T00:00:00.000Z" },
        dataEvidence: {
          status: "captured" as const,
          sourceLabelKo: "Binance 과거 데이터",
          windows: [{
            symbol: "BTCUSDT",
            timeframe: "15m",
            windowNumber: 1,
            requestedFromUtc: "2024-01-01T00:00:00.000Z",
            requestedToUtc: "2024-12-31T23:45:00.000Z",
            actualFirstCandleUtc: "2024-01-01T00:00:00.000Z",
            actualLastCandleUtc: "2024-12-31T23:45:00.000Z",
            candleCount: 35040,
          }],
        },
        outcomeKo: "탐색 완료",
        experiments: {
          persistedTrialCount: 3,
          evaluatedCount: 3,
          gatePassedCount: 1,
          rejectedTrialCount: 2,
          unclassifiedFailureCount: 1,
          rejectionReasons: [
            { labelKo: "파라미터 민감도 기준 미통과", count: 1 },
          ],
        },
        searchGateCriteria: [
          { labelKo: "최소 누적 수익률", value: 0.08, format: "percent" },
          { labelKo: "최대 낙폭", value: -0.12, format: "drawdown" },
          { labelKo: "최소 거래 수", value: 30, format: "count" },
        ],
        candidates: [
          { rank: 1, name: "실증 후보", symbol: "BTCUSDT", timeframe: "15m", searchSpaceLabelKo: "오더블럭", searchGatePassed: true, statusKo: "독립 검증 평가 완료 · 표본 부족", executionModelLabelKo: "보수적 체결가 평가 그룹", reviewEligibilityKo: "사용자 검토 기준 미충족", reviewBlockersKo: ["워크포워드 불완전"], searchChecks: { costStress: "passed", parameterJitter: "not_recorded" }, costStressEvidence: { scenarioCount: 3, passedScenarioCount: 2, scenarios: [
            { scenarioLabelKo: "수수료 2배 스트레스", requiredForPass: true, passed: false, feeMultiplier: 2, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 },
            { scenarioLabelKo: "슬리피지 1.5배 스트레스", requiredForPass: false, passed: true, feeMultiplier: 1, slippageMultiplier: 1.5, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 },
            { scenarioLabelKo: "비용 가드 1.2배 스트레스", requiredForPass: false, passed: true, feeMultiplier: 1, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1.2 },
          ] }, metrics: { totalReturn: 0.1, mdd: 0.05, tradeCount: 18, winRate: 0.59, profitFactor: 1.3, totalCost: 0.01 } },
          { rank: 2, name: "미확인 지표 후보", symbol: "BTCUSDT", timeframe: "15m", statusKo: "검토 필요", executionModelLabelKo: "패턴 이벤트 체결가 평가 그룹", reviewEligibilityKo: "사용자 검토 기준 미충족", reviewBlockersKo: ["탐색 내부 게이트 미통과"], searchChecks: { costStress: "failed", parameterJitter: "passed" }, parameterSensitivityEvidence: { sampleCount: 2, passedSampleCount: 2, minimumPassRate: 1, observedPassRate: 1, maximumAllowedDropRatio: 0.35, observedMaximumDropRatio: 0.2, dropBasisKo: "균형 종합 평가 점수" }, metrics: { totalReturn: null, mdd: null, tradeCount: null, winRate: null, profitFactor: null, totalCost: null } },
        ],
        rejectedTrials: [{
          attempt: 1,
          name: "Fair Value Gap · 균형형",
          searchSpaceLabelKo: "FVG",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          statusKo: "탐색 내부 기준 미통과" as const,
          rejectionReasonsKo: ["파라미터 민감도 기준 미통과"],
          searchChecks: { costStress: "passed" as const, parameterSensitivity: "failed" as const },
          costStressEvidence: { scenarioCount: 2, passedScenarioCount: 1, scenarios: [
            { scenarioLabelKo: "수수료 1.5배 스트레스", requiredForPass: false, passed: true, feeMultiplier: 1.5, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 },
            { scenarioLabelKo: "전체 거래비용 2배 스트레스", requiredForPass: true, passed: false, feeMultiplier: 2, slippageMultiplier: 2, fundingMultiplier: 2, spreadMultiplier: 2, costGuardKMultiplier: 2 },
          ] },
          parameterSensitivityEvidence: {
            sampleCount: 2,
            passedSampleCount: 2,
            minimumPassRate: 1,
            observedPassRate: 1,
            maximumAllowedDropRatio: 0.35,
            observedMaximumDropRatio: 0.82,
            dropBasisKo: "균형 종합 평가 점수",
          },
        }],
        candidateReviewPolicy: {
          version: "candidate-review-v1",
          eligibleCandidateCount: 0,
          summaryKo: "모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다. 후보별 보류 사유를 확인하세요.",
          criteriaKo: ["검색 내부 게이트와 비용·민감도 점검", "동일 후보의 독립 검증 및 워크포워드 근거", "시장 국면·위험 집중도·입력 데이터 확인"],
        },
        linkedBacktests: [{
          backtestRunId: "run-linked-14",
          candidateName: "실증 후보",
          symbols: ["ETHUSDT"],
          timeframe: "15m",
          actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
          actualLastCandleTime: "2025-01-31T23:45:00.000Z",
          createdAt: "2026-01-02T00:00:00.000Z",
          statusKo: "완료",
          dataSourceLabel: "Binance 과거 데이터",
          totalReturn: 0.14,
          mdd: 0.09,
          tradeCount: 24,
          profitFactor: 1.45,
          totalCostUsdt: 42.5,
          feeRate: 0.0004,
          slippageRate: 0.0002,
          paperPreparationReasonKo: "선택한 백테스트의 비용 가정이 탐색 검증 기준과 달라 Paper 준비를 보류합니다.",
        }],
        validation: {
          statusKo: "근거 부족",
          checks: [],
          missingEvidenceKo: ["독립된 워크포워드 검증이 없습니다."],
          overfittingDiagnostic: {
            status: "available",
            methodLabelKo: "CSCV · 복리 순수익",
            candidateCount: 2,
            partitionCount: 4,
            splitCount: 6,
            belowMedianSplitWeight: 2,
            pbo: 1 / 3,
            interpretationKo: "과거 순위 진단입니다. Sharpe 기반 PBO가 아닙니다.",
          },
          marketRegimeEvidence: {
            sampleRuleKo: "국면별 거래 30회 이상 및 진입 월 3개월 이상인 국면 2개 이상",
            candidates: [{
              name: "실증 후보",
              symbols: ["BTCUSDT"],
              symbol: "BTCUSDT",
              timeframe: "15m",
              evidenceStatus: "unavailable",
              expectedWindowCount: 2,
              verifiedWindowCount: 1,
              windows: [{
                windowId: "window-1",
                symbol: "BTCUSDT",
                timeframe: "15m",
                tradeCount: 11,
                classifiedTradeCount: 11,
                unclassifiedTradeCount: 0,
                regimes: [{
                  key: "up_normal",
                  trend: "up",
                  volatility: "normal",
                  tradeCount: 7,
                  outcomeCount: 7,
                  entryMonthCount: 1,
                  netPnlUsdt: 12,
                  profitableTradeCount: 4,
                }, {
                  key: "down_high",
                  trend: "down",
                  volatility: "high",
                  tradeCount: 4,
                  outcomeCount: 4,
                  entryMonthCount: 2,
                  netPnlUsdt: -3,
                  profitableTradeCount: 1,
                }],
              }],
            }],
          },
          riskConcentrationEvidence: {
            ruleKo: "활성 월 12개월 이상 및 양수 월 6개월 이상",
            candidates: [{
              name: "실증 후보",
              symbols: ["BTCUSDT"],
              symbol: "BTCUSDT",
              timeframe: "15m",
              evidenceStatus: "unavailable",
              expectedWindowCount: 2,
              verifiedWindowCount: 1,
              windows: [{
                windowId: "window-1",
                symbol: "BTCUSDT",
                timeframe: "15m",
                activeMonthCount: 3,
                positiveMonthCount: 2,
                positiveNetPnlUsdt: 20,
                largestPositiveMonthNetPnlUsdt: 11,
                largestPositiveMonthShare: 0.55,
                status: "insufficient_evidence",
              }],
            }],
          },
        },
        heldOutValidation: {
          statusKo: "평가됨 · 표본 부족",
          eligibleCandidateRanks: [],
          sampleSufficient: false,
          riskCriteriaPassed: false,
          minimumTradesPerSymbol: 30,
          failedCriteriaKo: [
            "독립 검증 구간 · BTCUSDT: 최소 수익률 4.00% (기준 5.00%)",
            "독립 검증 구간 · BTCUSDT: 최소 거래 수 9회 (기준 30회)",
          ],
          capturedWindowCount: 1,
          candidate: { rank: 1, name: "실증 후보", symbol: "BTCUSDT", timeframe: "15m", searchSpaceLabelKo: "오더블럭" },
          evaluatedWindows: [{
            windowId: "heldout-a",
            windowLabel: "독립 검증 구간",
            symbol: "BTCUSDT",
            timeframe: "15m",
            tradeCount: 9,
            processedCandleCount: 100,
            totalReturn: 0.04,
            mdd: -0.08,
            winRate: 0.55,
            profitFactor: 1.2,
          }],
        },
        walkForward: {
          statusKo: "평가 완료",
          foldCount: 2,
          candidateParameterConsistencyKo: "모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다.",
          folds: [{
            foldNumber: 1,
            statusKo: "평가 완료",
            sampleSufficient: false,
            riskCriteriaPassed: true,
            holdoutEvidenceCaptured: true,
            verifiedResults: [{ symbol: "BTCUSDT", trades: 4, totalReturn: -0.010309, mdd: -0.010309, profitFactor: 0.74 }],
            candidate: { name: "검증 후보 A", symbols: ["BTCUSDT"], timeframe: "15m" },
            trainingFromUtc: "2024-01-01T00:00:00.000Z",
            trainingToUtc: "2024-06-30T00:00:00.000Z",
            testFromUtc: "2024-07-01T00:00:00.000Z",
            testToUtc: "2024-09-30T00:00:00.000Z",
          }, {
            foldNumber: 2,
            statusKo: "평가 완료",
            sampleSufficient: false,
            riskCriteriaPassed: true,
            holdoutEvidenceCaptured: false,
            searchGateSummary: {
              evaluatedCount: 20,
              gatePassedCount: 0,
              rejectedCount: 20,
              rejectedWithoutReasonCount: 1,
              rejectionReasons: [
                { labelKo: "최소 수익률 조건 미통과", count: 19 },
              ],
            },
            candidate: null,
            trainingFromUtc: "2024-01-01T00:00:00.000Z",
            trainingToUtc: "2024-09-30T00:00:00.000Z",
            testFromUtc: "2024-10-01T00:00:00.000Z",
            testToUtc: "2024-12-31T00:00:00.000Z",
          }],
        },
        walkForwardReservation: {
          statusKo: "예약됨 · 시작 전",
          foldCount: 2,
          totalScheduledCandles: 10_000,
          acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
          maxTotalExperiments: 20,
          maxRuntimeMsPerFold: 300_000,
          recommendationEligible: false,
        },
        costAssumptions: null,
        providerModelUsage: {
          attributionStatus: "linked",
          requestCount: 2,
          usageReportedCount: 1,
          usageUnavailableCount: 1,
          inputTokenReportedCount: 1,
          outputTokenReportedCount: 1,
          inputTokens: 12_000,
          outputTokens: 1_500,
          cachedInputTokens: 8_500,
          cachedInputTokenReportedCount: 1,
          estimatedCostUsd: 0.003,
          estimatedCostStatus: "complete",
          estimateUnavailableRequestCount: 0,
          estimatedPricingAsOf: "2026-10-15",
          estimatedPricingSources: ["https://example.test/pricing"],
          actualCostUsd: null,
        },
        recommendationPolicyKo: "research-review-pareto-v1 사용자 검토 후보 정책입니다.",
        recommendationPolicyVersion: "research-review-pareto-v1",
        nextActionKo: "예약 구간에서 거래 표본이 부족합니다. 이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요. 시간순으로 새로 분리한 미사용 기간과 추가 워크포워드 구간으로 표본을 확보한 뒤 다시 평가하세요. 그 전에는 후보 추천과 Paper 준비를 보류합니다.",
      },
      researchHypotheses: [{
        titleKo: "추세선 재접촉 가설",
        hypothesisKo: "가격이 지정 추세선을 재접촉한 뒤 방향을 회복하는 조건을 검토합니다.",
        rationaleKo: "검증 전 가정이며 저장 성과를 뜻하지 않습니다.",
        testablePredictionKo: "정의한 조건의 실제 탐색 결과를 측정합니다.",
        falsificationCriteriaKo: "사전 비용 기준을 통과하지 못하면 기각합니다.",
        assumptionsKo: ["명시된 캔들 조건만 사용합니다."],
        status: "untested",
      }],
      interpretationKo: "",
      interpretationSource: "local",
      actions: [],
      scope: { jobId: "job-private-ref" },
      safetyBlocked: false,
      respondedAt: "2026-01-02T00:01:00.000Z",
    } as unknown as AgentResponse;

    const followUpRequests: string[] = [];
    const rendered = render(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={response}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );

    const summary = screen.getByTestId("agent-research-report-summary");
    expect(summary.className).toContain("@container/agent-report");
    expect(summary.querySelector("dl")?.className).toContain("@md/agent-report:grid-cols-2");
    expect(summary.textContent).toContain("실험 퍼널");
    expect(summary.textContent).toContain("결과 요약 평가 3개");
    expect(summary.textContent).toContain("불충분한 증거");
    expect(summary.textContent).toContain("추천 없음");
    expect(summary.textContent).toContain("추천 정책");
    expect(summary.textContent).toContain("후보 검토");
    expect(summary.textContent).toContain("순차 다중검정 보정은 적용되지 않았습니다.");
    expect(summary.textContent).toContain("research-review-pareto-v1 사용자 검토 후보 정책입니다.");
    expect(summary.textContent).toContain("워크포워드 검증을 완료하기 전에는 추천하지 마세요.");
    expect(screen.getByTestId("agent-research-report-open-results").getAttribute("href"))
      .toBe("/results?jobId=job-private-ref");
    expect(screen.queryByText("설정된 비용 가정")).toBeNull();
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    fireEvent.click(screen.getByTestId("agent-evidence-toggle"));

    const reportBody = screen.getByTestId("agent-research-report-body");
    expect(screen.getByTestId("agent-research-missing-evidence").textContent)
      .toContain("추가로 필요한 근거");
    expect(screen.getByTestId("agent-research-missing-evidence").textContent)
      .toContain("독립된 워크포워드 검증이 없습니다.");
    expect(reportBody.textContent).toContain("이미 결과를 확인한 예약 구간은 파라미터 조정이나 재탐색에 재사용하지 마세요");
    expect(reportBody.textContent).toContain("시간순으로 새로 분리한 미사용 기간");
    expect(reportBody.textContent).toContain("후보 추천과 모의매매 준비를 보류합니다");
    expect(screen.getByTestId("agent-research-search-gate-criteria").querySelector("ul")?.className)
      .toContain("@md/agent-report:grid-cols-2");
    expect(reportBody.querySelector('[aria-label="검증 결과"] ul')?.className)
      .toContain("@md/agent-report:grid-cols-2");
    const execution = screen.getByTestId("agent-research-report-execution");
    expect(execution.querySelector("dl")?.className).toContain("@md/agent-report:grid-cols-2");
    expect(execution.textContent).toContain("표준 탐색");
    expect(execution.textContent).toContain("초기 후보 예산40개");
    expect(execution.textContent).toContain("40개");
    expect(execution.textContent).toContain("80회");
    expect(execution.textContent).toContain("최대 실행 시간12분");
    expect(execution.textContent).toContain("실제 활성 실행 시간2분 5초");
    expect(screen.getByTestId("agent-research-report-compute-cost").textContent)
      .toContain("0원이라는 뜻이 아닙니다");
    const paperEvidence = screen.getByTestId("agent-research-paper-follow-up-evidence");
    expect(paperEvidence.textContent).toContain("모의매매 후속 탐색 근거");
    expect(paperEvidence.textContent).toContain("실현 손익-25 USDT");
    expect(paperEvidence.textContent).toContain("미실현 손익12.5 USDT");
    expect(paperEvidence.textContent).toContain("실현 최대 낙폭2.50%");
    expect(screen.getByTestId("agent-research-paper-source-link").getAttribute("href"))
      .toBe("/paper-trading?sessionId=paper_session_for_report");
    expect(screen.getByTestId("agent-research-paper-baseline-link").getAttribute("href"))
      .toBe("/backtest?runId=baseline_run_for_report");
    const inputData = screen.getByTestId("agent-research-report-input-data");
    expect(inputData.textContent).toContain("전체 평가 입력의 저장 증거가 확인되었습니다.");
    expect(inputData.textContent).toContain("Binance 과거 데이터");
    expect(inputData.textContent).toContain("비트코인 · 15분봉 · 평가 구간 1");
    expect(inputData.textContent).toContain("실제 캔들 2024-01-01 00:00–2024-12-31 23:45 UTC · 35,040개");
    expect(inputData.textContent).not.toMatch(/[a-f0-9]{64}/);
    expect(inputData.textContent).not.toContain("attemptId");
    const settingProvenance = screen.getByTestId("agent-research-report-setting-provenance");
    expect(settingProvenance.textContent).toContain("해석되지 않아 실행 설정에 연결되지 않은 요구사항: 샤프 비율 조건");
    expect(settingProvenance.textContent).toContain("기타 설정은 저장되어 있지만, 사용자 지정인지 기본값인지 출처가 기록되지 않았습니다.");
    expect(settingProvenance.textContent).not.toContain("적용 확인 · 샤프 비율");
    const settingSources = screen.getByTestId("agent-research-report-setting-sources");
    expect(settingSources.textContent).toContain("기본값 · 이더리움 · 적용 확인");
    expect(settingSources.textContent).toContain("이전 연구/대화 맥락 · 15분봉 · 적용 확인");
    expect(settingSources.textContent).toContain("계획 가정 · 오더블럭 · 적용 확인");
    expect(settingSources.textContent).toContain("출처 불명 · 0.001 · 저장 설정과 불일치");
    const limitations = screen.getByTestId("agent-research-report-limitations");
    expect(limitations.textContent).toContain("실제 평가 입력 캔들의 전체 스냅샷 증거가 없습니다.");
    const hypothesisLinks = screen.getByTestId("agent-research-report-hypothesis-links");
    expect(hypothesisLinks.textContent).toContain("연결 영역: 오더블럭 · 고유 후보 평가 3개 · 완료");
    expect(hypothesisLinks.textContent).toContain("자연어 가설과 인과 설명은 미검증 상태입니다");
    expect(hypothesisLinks.textContent).toContain("기준의 결과를 별도로 표시합니다");
    expect(hypothesisLinks.textContent).toContain("저장 실험 직접 귀속 3개 · 탐색 내부 게이트 통과 1개");
    expect(hypothesisLinks.textContent).toContain("미연결 거래량 가설");
    expect(hypothesisLinks.textContent).toContain("연결 영역: 탐색 영역 연결 없음 · 고유 후보 평가 확인 불가 · 탐색 영역 미연결");
    expect(hypothesisLinks.textContent).toContain("가설이 탐색 영역에 연결되지 않아 실험 수와 결과를 귀속하지 않습니다.");
    expect(hypothesisLinks.textContent).toContain("연결 영역: 오더블럭 · 고유 후보 평가 확인 불가 · 귀속 근거 불완전");
    expect(hypothesisLinks.textContent).toContain("일부 저장 실험에 Search 영역 연결이 없어 패밀리별 실험·통과 수를 표시하지 않습니다.");
    expect(hypothesisLinks.textContent).not.toContain("undefined");
    const hypothesisOutcome = screen.getByTestId("agent-research-hypothesis-outcome");
    expect(hypothesisOutcome.textContent).toContain("탐색 내부 예측 기준 · 충족");
    expect(hypothesisOutcome.textContent).toContain("3개 중 1개");
    expect(hypothesisOutcome.textContent).toContain("인과 설명");
    expect(hypothesisOutcome.textContent).toContain("추천 또는 모의매매·Live 권한을 검증하지 않습니다");
    const policyDisclosure = screen.getByTestId("agent-research-recommendation-policy");
    expect(policyDisclosure.textContent).toContain("사용자 검토 후보 정책 · research-review-pareto-v1");
    expect(policyDisclosure.textContent).toContain("research-review-pareto-v1 사용자 검토 후보 정책입니다.");
    const candidateReviewPolicy = screen.getByTestId("agent-research-candidate-review-policy");
    expect(candidateReviewPolicy.textContent).toContain("사용자 검토 정책 · candidate-review-v1");
    expect(candidateReviewPolicy.textContent).toContain("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다.");
    expect(candidateReviewPolicy.textContent).toContain("동일 후보의 독립 검증 및 워크포워드 근거");
    expect(candidateReviewPolicy.textContent).not.toMatch(/Paper 승인|Live 승인|실행 권한 부여/);
    const validationCaveat = screen.getByTestId("agent-research-validation-caveat");
    expect(validationCaveat.textContent).toContain("검증 상태와 사용자 검토 후보 자격은 별도 기준입니다");
    expect(validationCaveat.textContent).toContain("통계적 신뢰도·수익 보장·Paper/Live 실행 권한");
    const marketRegimeEvidence = screen.getByTestId("agent-research-market-regime-evidence");
    expect(marketRegimeEvidence.textContent).toContain("저장 자료 무결성 확인은 표본 충분성이나 화면 기준 통과를 뜻하지 않으며");
    expect(marketRegimeEvidence.textContent).toContain("국면별 거래 30회 이상 및 진입 월 3개월 이상인 국면 2개 이상");
    expect(marketRegimeEvidence.textContent).toContain("전체 저장 자료 확인 불가 · 1/2개 설정 창 개별 확인");
    expect(marketRegimeEvidence.textContent).toContain("분류 11/11회");
    expect(marketRegimeEvidence.textContent).toContain("거래 7회 · 진입 월 1개월");
    const concentrationEvidence = screen.getByTestId("agent-research-risk-concentration-evidence");
    expect(concentrationEvidence.textContent).toContain("활성 월 12개월 이상 및 양수 월 6개월 이상");
    expect(concentrationEvidence.textContent).toContain("저장 자료 무결성 확인은 표본 충분성이나 화면 기준 통과를 뜻하지 않습니다");
    expect(concentrationEvidence.textContent).toContain("전체 저장 자료 확인 불가 · 1/2개 설정 창 개별 확인");
    expect(concentrationEvidence.textContent).toContain("활성 월 3 · 양수 월 2");
    expect(concentrationEvidence.textContent).toContain("표본 부족");
    const candidateComparison = screen.getByTestId("agent-research-candidate-comparison");
    expect(screen.getByTestId("agent-research-execution-model-comparison-caveat").textContent)
      .toContain("직접 비교할 수 없습니다");
    expect(screen.getByRole("region", { name: "후보별 저장 지표 비교 표" }).getAttribute("tabindex")).toBe("0");
    expect(candidateComparison.textContent).toContain("후보 1 · 실증 후보");
    expect(candidateComparison.textContent).toContain("후보 2 · 미확인 지표 후보");
    const candidateBacktest = screen.getByTestId("agent-candidate-backtest-followup-1");
    expect(candidateBacktest.getAttribute("aria-label")).toBe("후보 1 백테스트 계획 보기");
    expect(screen.queryByTestId("agent-candidate-backtest-followup-2")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-validation-followup-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-validation-followup-2")).toBeNull();
    fireEvent.click(candidateBacktest);
    expect(followUpRequests).toContain("후보 1 백테스트 계획 준비해줘");
    const walkForwardFollowUp = screen.getByTestId("agent-walkforward-followup");
    fireEvent.click(walkForwardFollowUp);
    expect(followUpRequests).toContain("저장된 워크포워드 검증 실행해줘");
    expect(candidateComparison.textContent).toContain("독립 검증 평가 완료 · 표본 부족");
    expect(candidateComparison.textContent).toContain("사용자 검토 기준 미충족");
    expect(candidateComparison.textContent).toContain("워크포워드 불완전");
    expect(candidateComparison.textContent).toContain("탐색 비용 스트레스");
    expect(candidateComparison.textContent).toContain("시나리오 2/3 통과");
    expect(candidateComparison.textContent).toContain("수수료 2배 스트레스: 미통과 · 필수 · 수수료 2배 / 슬리피지 1배 / 펀딩 1배 / 스프레드 1배 / 비용 가드 1배");
    expect(candidateComparison.textContent).toContain("슬리피지 1.5배 스트레스: 통과 · 참고");
    expect(candidateComparison.textContent).toContain("시나리오 상세 근거 확인 불가");
    expect(candidateComparison.textContent).toContain("탐색 파라미터 민감도");
    expect(candidateComparison.textContent).toContain("탐색 파라미터 민감도 근거");
    expect(candidateComparison.textContent).toContain("개별 표본 2/2 통과 · 관측 100.00% / 요구 100.00% 이상");
    expect(candidateComparison.textContent).toContain("균형 종합 평가 점수 최대 악화율 20.00% / 허용 35.00% 이하");
    expect(candidateComparison.textContent).toContain("표본 상세 근거 확인 불가");
    const searchSpaceRow = Array.from(candidateComparison.querySelectorAll("tbody tr"))
      .find((row) => row.querySelector("th")?.textContent === "탐색 영역");
    expect(searchSpaceRow?.textContent).toContain("오더블럭");
    expect(searchSpaceRow?.textContent).toContain("탐색 영역 미기록");
    const executionModelRow = Array.from(candidateComparison.querySelectorAll("tbody tr"))
      .find((row) => row.querySelector("th")?.textContent === "실행·비용 평가 방식");
    expect(executionModelRow?.textContent).toContain("보수적 체결가 평가 그룹");
    expect(executionModelRow?.textContent).toContain("패턴 이벤트 체결가 평가 그룹");
    expect(executionModelRow?.textContent).not.toContain("event_sequence_execution_price_v1");
    expect(candidateComparison.textContent).toContain("통과 · 탐색 내부");
    expect(candidateComparison.textContent).toContain("미통과 · 탐색 내부");
    expect(candidateComparison.textContent).toContain("기록 없음");
    expect(candidateComparison.textContent).toContain("독립 검증이 아닙니다");
    expect(candidateComparison.textContent).toContain("확인 불가");
    expect(candidateComparison.textContent).toContain("우승 판정을 뜻하지 않습니다");
    expect(candidateComparison.querySelector("table caption")?.textContent).toContain("탐색 결과에 저장된 후보별 지표");
    expect(reportBody.textContent).toContain("통과하지 못한 기록 2개");
    expect(reportBody.textContent).toContain("원인 분류 불가 1개");
    expect(screen.getByTestId("agent-research-report-heldout-candidate").textContent)
      .toContain("탐색 영역 오더블럭");
    const heldOutPointInTime = screen.getByTestId("agent-research-report-heldout-point-in-time");
    expect(heldOutPointInTime.textContent).toContain("해당 Search가 끝난 뒤 고정한 후보");
    expect(heldOutPointInTime.textContent).toContain("그 Search 후보의 독립 검증 근거로 이어지지 않습니다");
    const heldOutFailures = screen.getByTestId("agent-research-report-heldout-failures");
    expect(heldOutFailures.textContent).toContain("최소 수익률 4.00% (기준 5.00%)");
    expect(heldOutFailures.textContent).toContain("최소 거래 수 9회 (기준 30회)");
    const rejectedTrials = screen.getByTestId("agent-research-rejected-trials");
    expect(reportBody.textContent).toContain("파라미터 민감도 기준 미통과 1건");
    expect(rejectedTrials.textContent).toContain("통과하지 못한 탐색 기록");
    expect(rejectedTrials.textContent).toContain("비용 스트레스 통과 · 탐색 내부 · 시나리오 1/2 통과");
    expect(rejectedTrials.textContent).toContain("전체 거래비용 2배 스트레스: 미통과 · 필수");
    expect(rejectedTrials.textContent.match(/가격 불균형/g)).toHaveLength(2);
    expect(screen.getByTestId("agent-research-rejected-detail-gap").textContent)
      .toContain("개별 상세 1건 · 상세 근거가 부족해 목록에서 제외된 기록 1건");
    expect(screen.getByTestId("agent-research-rejected-detail-gap").textContent)
      .toContain("제외된 기록도 위 통과 실패 집계에는 포함되어 있습니다.");
    expect(rejectedTrials.textContent).toContain("가격 불균형");
    expect(rejectedTrials.textContent).toContain("파라미터 민감도 기준 미통과");
    const jitterEvidence = screen.getByTestId("agent-research-jitter-evidence-1");
    expect(jitterEvidence.textContent).toContain("개별 표본 통과 2/2");
    expect(jitterEvidence.textContent).toContain("관측 100.00%, 요구 100.00% 이상");
    expect(jitterEvidence.textContent).toContain("균형 종합 평가 점수 기준 최대 악화율 82.00% (허용 35.00% 이하)");
    expect(rejectedTrials.textContent).toContain("추천 후보나 Paper 승인 대상이 아닙니다");
    expect(screen.getByText("설정된 비용 가정")).toBeTruthy();
    expect(screen.getByText(/수수료 0\.0400%.*슬리피지 0\.0200%/)).toBeTruthy();
    expect(screen.getByText("비용 민감도 점검")).toBeTruthy();
    expect(screen.getByText("추천 근거")).toBeTruthy();
    const multiMarketRejectedResponse = {
      ...response,
      researchReport: {
        ...response.researchReport,
        rejectedTrials: [{
          ...response.researchReport.rejectedTrials[0]!,
          symbols: ["BTCUSDT", "ETHUSDT"],
          marketResults: [
            {
              symbol: "BTCUSDT",
              windowNumber: 1,
              windowLabel: "구간 A",
              requestedFromUtc: "2024-01-01T00:00:00.000Z",
              requestedToUtc: "2024-06-30T23:45:00.000Z",
              requiredForPass: true,
              totalReturn: 0.12,
              mdd: 0.08,
              tradeCount: 23,
              winRate: 0.59,
              profitFactor: 1.4,
              totalCost: 0.01,
            },
            {
              symbol: "ETHUSDT",
              windowNumber: 1,
              windowLabel: "구간 A",
              requestedFromUtc: "2024-01-01T00:00:00.000Z",
              requestedToUtc: "2024-06-30T23:45:00.000Z",
              requiredForPass: true,
              totalReturn: -0.72,
              mdd: 0.41,
              tradeCount: 8,
              winRate: 0.25,
              profitFactor: 0.3,
              totalCost: 0.02,
            },
          ],
        }],
      },
    };
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={multiMarketRejectedResponse as unknown as AgentResponse}
        error={null}
        isLoading={false}
      />,
    );
    const rejectedMarketResults = screen.getByTestId("agent-research-rejected-market-results-1");
    expect(rejectedMarketResults.textContent).toContain("시장·평가 구간별 저장 지표입니다");
    expect(rejectedMarketResults.textContent).toContain("비트코인 · 구간 A");
    expect(rejectedMarketResults.textContent).toContain("이더리움 · 구간 A");
    expect(rejectedMarketResults.textContent).toContain("12.00%");
    expect(rejectedMarketResults.textContent).toContain("-72.00%");
    expect(rejectedMarketResults.textContent).toContain("시장 간 합산 수치나 후보 추천을 뜻하지 않습니다");
    const demoResponse = {
      ...response,
      researchReport: { ...response.researchReport, isDemoFixture: true },
    } as unknown as AgentResponse;
    rendered.rerender(
      <AgentMessage
        query="데모 탐색 보고서를 보여줘"
        response={demoResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    const demoBanner = screen.getByTestId("agent-research-report-demo-banner");
    expect(demoBanner.textContent).toContain("데모 예시 데이터입니다");
    expect(demoBanner.textContent).toContain("실제 시장 데이터로 수행한 연구가 아니며");
    expect(screen.getByTestId("agent-research-report-open-results").getAttribute("href"))
      .toBe("/results?jobId=job-private-ref&demo=1");
    expect(screen.queryByTestId("research-candidate-review-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-paper-followup-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-backtest-followup-1")).toBeNull();

    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={response as unknown as AgentResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    response.scope = {};
    const reservedValidationResponse = {
      ...response,
      researchReport: {
        ...response.researchReport,
        heldOutValidation: {
          ...response.researchReport.heldOutValidation,
          statusKo: "실행 대기",
        },
      },
    };
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={reservedValidationResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    expect(screen.getByTestId("agent-candidate-backtest-followup-1")).toBeTruthy();
    expect(screen.queryByTestId("agent-candidate-validation-followup-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-validation-followup-2")).toBeNull();
    const eligibleReservedValidationResponse = {
      ...reservedValidationResponse,
      researchReport: {
        ...reservedValidationResponse.researchReport,
        heldOutValidation: {
          ...reservedValidationResponse.researchReport.heldOutValidation,
          eligibleCandidateRanks: [1],
        },
      },
    };
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={eligibleReservedValidationResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    const candidateValidation = screen.getByTestId("agent-candidate-validation-followup-1");
    expect(candidateValidation.getAttribute("aria-label")).toBe("후보 1 독립 검증 계획 보기");
    fireEvent.click(candidateValidation);
    expect(followUpRequests).toContain("후보 1 독립 검증 실행해줘");
    const resumableValidationResponse = {
      ...eligibleReservedValidationResponse,
      researchReport: {
        ...eligibleReservedValidationResponse.researchReport,
        heldOutValidation: {
          ...eligibleReservedValidationResponse.researchReport.heldOutValidation,
          statusKo: "후보 고정",
          candidate: {
            ...reservedValidationResponse.researchReport.heldOutValidation.candidate!,
            rank: 1,
          },
        },
      },
    };
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={resumableValidationResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    const validationResume = screen.getByTestId("agent-candidate-validation-followup-1");
    expect(validationResume.textContent).toContain("독립 검증 이어서 요청");
    const mismatchedValidationResponse = {
      ...resumableValidationResponse,
      researchReport: {
        ...resumableValidationResponse.researchReport,
        heldOutValidation: {
          ...resumableValidationResponse.researchReport.heldOutValidation,
          statusKo: "데이터 확보",
          candidate: {
            ...resumableValidationResponse.researchReport.heldOutValidation.candidate!,
            rank: 2,
          },
        },
      },
    };
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={mismatchedValidationResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    expect(screen.queryByTestId("agent-candidate-validation-followup-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-validation-followup-2")).toBeNull();
    expect(screen.getAllByText("다음 검토")).toHaveLength(2);
    expect(screen.getByText("보고서 한계")).toBeTruthy();
    const providerUsage = screen.getByTestId("agent-research-report-provider-usage");
    expect(providerUsage.textContent).toContain("연결된 요청 2회");
    expect(providerUsage.textContent).toContain(
      "입력 확인된 합계 12,000 토큰 (1/2회) · 출력 확인된 합계 1,500 토큰 (1/2회)",
    );
    expect(providerUsage.textContent).toContain("사용량 응답 확인 1/2회");
    expect(providerUsage.textContent).toContain("공급자 보고 캐시 입력 8,500 토큰 · 1/2개 요청에서 확인");
    expect(providerUsage.textContent).toContain("공개 단가표에 캐시 입력 요금이 있으면 추정액에 반영");
    expect(providerUsage.textContent).not.toContain("캐시 할인 미반영");
    expect(providerUsage.textContent).toContain("토큰 합계는 확인된 요청만 포함");
    expect(providerUsage.textContent).toContain("표준 요금 기준 추정액 $0.003000 USD");
    expect(providerUsage.textContent).toContain("실제 청구액은 공급자 청구 내역에서 확인해야 합니다");
    expect(providerUsage.querySelector('a[href="https://example.test/pricing"]')).toBeTruthy();
    const allUsageUnavailableResponse = {
      ...mismatchedValidationResponse,
      researchReport: {
        ...mismatchedValidationResponse.researchReport,
        providerModelUsage: {
          ...mismatchedValidationResponse.researchReport!.providerModelUsage!,
          usageReportedCount: 0,
          usageUnavailableCount: 2,
          inputTokenReportedCount: 0,
          outputTokenReportedCount: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: null,
          estimatedCostStatus: "unavailable" as const,
          estimateUnavailableRequestCount: 2,
          estimatedPricingAsOf: null,
          estimatedPricingSources: [],
        },
      },
    } as AgentResponse;
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={allUsageUnavailableResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    const unavailableUsage = screen.getByTestId("agent-research-report-provider-usage");
    expect(unavailableUsage.textContent).toContain("입력 토큰 확인 불가 · 출력 토큰 확인 불가");
    expect(unavailableUsage.textContent).not.toContain("입력 0 토큰");
    expect(unavailableUsage.textContent).not.toContain("출력 0 토큰");
    expect(unavailableUsage.textContent).toContain("실제 청구액은 공급자 청구 내역에서 확인해야 합니다");
    rendered.rerender(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={mismatchedValidationResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text) => followUpRequests.push(text)}
      />,
    );
    const gateCriteria = screen.getByTestId("agent-research-search-gate-criteria");
    expect(gateCriteria.textContent).toContain("최소 누적 수익률");
    expect(gateCriteria.textContent).toContain("8.00%");
    expect(gateCriteria.textContent).toContain("최대 낙폭");
    expect(gateCriteria.textContent).toContain("12.00%");
    expect(gateCriteria.textContent).toContain("최소 거래 수");
    expect(gateCriteria.textContent).toContain("30");
    expect(gateCriteria.textContent).toContain("독립 검증이나 최종 추천 기준을 뜻하지 않습니다");
    const linkedBacktests = screen.getByTestId("agent-research-report-backtests");
    expect(linkedBacktests.textContent).toContain("저장 백테스트 교차 검증");
    expect(linkedBacktests.textContent).toContain("실제 실행 종목·시간 단위·캔들 기간을 표시합니다");
    expect(linkedBacktests.textContent).toContain("Binance 과거 데이터");
    expect(linkedBacktests.textContent).toContain("백테스트 수익률14.00%");
    expect(linkedBacktests.textContent).toContain("실행 이더리움");
    expect(linkedBacktests.textContent).toContain("캔들 2025-01-01 ~ 2025-01-31");
    expect(linkedBacktests.textContent).toContain("백테스트 MDD9.00%");
    expect(linkedBacktests.textContent).toContain("거래24회");
    expect(linkedBacktests.textContent).toContain("수익계수1.45");
    expect(linkedBacktests.textContent).toContain("총 비용42.50 USDT");
    expect(screen.getByTestId("agent-research-linked-backtest-paper-block-0").textContent)
      .toContain("비용 가정이 탐색 검증 기준과 달라 모의매매 준비를 보류합니다");
    expect(screen.getByTestId("agent-research-linked-backtest-open-0").getAttribute("href"))
      .toBe("/backtest?runId=run-linked-14");
    const winRateRow = Array.from(candidateComparison.querySelectorAll("tbody tr"))
      .find((row) => row.querySelector("th")?.textContent === "승률");
    expect(winRateRow?.querySelectorAll("td")[0]?.textContent).toBe("59.00%");
    expect(screen.getByText("저장 백테스트 · 탐색 실험 #2")).toBeTruthy();
    expect(candidateComparison.textContent).toContain("10.00%");
    expect(candidateComparison.textContent).toContain("5.00%");
    expect(candidateComparison.textContent).toContain("18회");
    expect(candidateComparison.textContent).toContain("1.30");
    expect(summary.textContent).toContain("순차 확장형 워크포워드");
    expect(summary.textContent).toContain("해당 탐색 게이트: 0/20개 통과 · 미통과 20개");
    expect(summary.textContent).toContain("최소 수익률 조건 미통과 19개");
    expect(summary.textContent).toContain("사유 미기록 1개");
    expect(summary.textContent).toContain("2024-01-01");
    expect(summary.textContent).toContain("2024-09-30");
    expect(summary.textContent).toContain("전체 기간을 미사용 표본으로 보장하지 않습니다");
    expect(screen.getByTestId("agent-research-walkforward-candidate-1").textContent)
      .toContain("검증 후보 A · 비트코인 · 15분봉");
    expect(screen.getByTestId("agent-research-walkforward-result-1-BTCUSDT").textContent)
      .toContain("거래 4회 · 수익률 -1.03% · MDD -1.03% · 수익계수 0.74");
    expect(summary.textContent).toContain("모든 구간의 후보 파라미터 구성을 비교할 증거가 부족합니다");
    expect(summary.textContent).toContain("파라미터 구성이 같아도 해당 전략의 미래 성과를 보장하지는 않습니다");
    const heldOutPolicy = screen.getByTestId("agent-research-report-heldout-policy");
    expect(heldOutPolicy.textContent).toContain("종목당 최소 거래 30회 · 미충족");
    expect(heldOutPolicy.textContent).toContain("저장된 탐색 통과 기준 재검사: 미통과");
    expect(heldOutPolicy.textContent).toContain("추천이나 승인 자격은 아닙니다");
    expect(reportBody.textContent).toContain("거래 표본 9/30회 · 기준 미충족");
    const overfitting = screen.getByTestId("agent-research-overfitting-diagnostic");
    expect(overfitting.textContent).toContain("CSCV · 복리 순수익");
    expect(overfitting.textContent).toContain("PBO 지표 33.33%");
    expect(overfitting.textContent).toContain("중앙값 미만 기대 가중치 2/6");
    expect(overfitting.textContent).toContain("Sharpe 기반 PBO가 아닙니다");
    expect(overfitting.textContent).toContain("사용자 검토 자격을 보증하지 않습니다");
    expect(screen.getByTestId("agent-research-report-walkforward-reservation").textContent)
      .toContain("종목당 거래 10회 이상 · 최대 MDD 10.00%");
    const hypotheses = screen.getByTestId("agent-research-hypotheses");
    expect(hypotheses.textContent).toContain("검증 전 전략 가설");
    expect(hypotheses.textContent).toContain("추세선 재접촉 가설");
    expect(hypotheses.textContent).toContain("가설은 아직 테스트되지 않았으며");
    expect(screen.getByTestId("agent-research-hypothesis-origin").getAttribute("data-origin")).toBe("unknown");
    expect(screen.getByTestId("agent-research-hypothesis-origin").textContent).toContain("생성 경로가 저장되어 있지 않습니다");
    expect(hypotheses.textContent).toContain("기각 기준");
    expect(hypotheses.textContent).not.toMatch(/수익률\s*\d|MDD\s*\d|추천 적격/);
    expect(document.body.textContent).not.toContain("run-private-ref");
    expect(document.body.textContent).not.toContain("strategy-private-ref");

    const partialStressResponse = {
      ...response,
      researchReport: {
        ...response.researchReport!,
        rejectedTrials: response.researchReport!.rejectedTrials!.map((trial, index) =>
          index === 0
            ? { ...trial, searchChecks: { ...trial.searchChecks, costStress: "partial" as const } }
            : trial,
        ),
      },
    } as AgentResponse;
    cleanup();
    render(<AgentMessage query="저장된 탐색 보고서를 보여줘" response={partialStressResponse} error={null} isLoading={false} />);
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    fireEvent.click(screen.getByTestId("agent-evidence-toggle"));
    expect(screen.getByTestId("agent-research-cost-stress-evidence-1").textContent)
      .toContain("일부 확인 · 전체 시나리오 근거 부족");

    cleanup();
    const legacyUsage = (response.researchReport as NonNullable<AgentResponse["researchReport"]>)
      .providerModelUsage as NonNullable<NonNullable<AgentResponse["researchReport"]>["providerModelUsage"]>;
    delete legacyUsage.usageReportedCount;
    delete legacyUsage.usageUnavailableCount;
    delete legacyUsage.inputTokenReportedCount;
    delete legacyUsage.outputTokenReportedCount;
    render(<AgentMessage query="저장된 탐색 보고서를 보여줘" response={response} error={null} isLoading={false} />);
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    const legacyProviderUsage = screen.getByTestId("agent-research-report-provider-usage");
    expect(legacyProviderUsage.textContent)
      .toContain("사용량 기록 범위가 저장되지 않아 토큰 합계의 완전성을 확인할 수 없습니다.");
    expect(legacyProviderUsage.textContent).toContain("입력 토큰 확인 불가");
    expect(legacyProviderUsage.textContent).toContain("출력 토큰 확인 불가");

    cleanup();
    const legacyOverfittingResponse = {
      ...response,
      researchReport: {
        ...response.researchReport,
        validation: {
          ...response.researchReport!.validation,
          overfittingDiagnostic: {
            status: "available" as const,
            methodLabelKo: "CSCV · 복리 순수익",
            candidateCount: 2,
            partitionCount: 4,
            splitCount: 6,
            belowMedianSplitCount: 2,
            pbo: 1 / 3,
            interpretationKo: "기존 저장 보고서입니다.",
          },
        },
      },
    } as unknown as AgentResponse;
    render(
      <AgentMessage
        query="기존 보고서 보기"
        response={legacyOverfittingResponse}
        error={null}
        isLoading={false}
      />,
    );
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    expect(screen.getByTestId("agent-research-overfitting-diagnostic").textContent)
      .toContain("중앙값 미만 분할 2/6 · 이전 동률 처리");

    cleanup();
    const reportForPaperAction = response.researchReport!;
    const paperActionResponse = {
      ...response,
      researchReport: {
        ...reportForPaperAction,
        candidates: reportForPaperAction.candidates.map((candidate) => ({
          ...candidate,
          paperPreparationAvailable: false,
          paperPreparationStatusKo: "Paper 준비 보류",
          paperPreparationReasonKo: "후보에 연결된 완료 백테스트가 여러 건입니다. 아래에서 Paper 준비 근거로 사용할 실행 하나를 선택하세요.",
        })),
        linkedBacktests: [{
          candidateRank: 1,
          backtestRunId: "run-private-ref",
          paperPreparationSelectable: true,
          paperPreparationSelectionRequired: true,
          requestedFromUtc: "2024-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-01T00:00:00.000Z",
          candidateName: "검토 후보 1",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          actualFirstCandleTime: "2024-01-01T00:00:00.000Z",
          actualLastCandleTime: "2024-12-31T23:45:00.000Z",
          createdAt: "2026-10-19T00:00:00.000Z",
          statusKo: "완료",
          dataSourceLabel: "Binance 과거 데이터",
          totalReturn: 0.1,
          mdd: 0.05,
          tradeCount: 20,
          profitFactor: 1.2,
          totalCostUsdt: 1,
          feeRate: 0.001,
          slippageRate: 0.001,
        }],
      },
    } as AgentResponse;
    const paperFollowUps: Array<{ text: string; context?: { selectedBacktestRunId?: string } }> = [];
    render(
      <AgentMessage
        query="저장된 탐색 보고서를 보여줘"
        response={paperActionResponse}
        error={null}
        isLoading={false}
        onFollowUp={(text, context) => paperFollowUps.push({ text, context })}
      />,
    );
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    const paperAction = screen.getByTestId("agent-candidate-paper-run-followup-1-0");
    expect(paperAction.getAttribute("aria-label")).toBe("검토 후보 1의 선택한 저장 백테스트로 Paper 준비 계획 확인");
    const paperStatusComparison = screen.getByTestId("agent-research-candidate-comparison");
    expect(paperStatusComparison.textContent).toContain("아래에서 모의매매 준비 근거로 사용할 실행 하나를 선택하세요");
    expect(screen.queryByTestId("agent-candidate-paper-followup-2")).toBeNull();
    fireEvent.click(paperAction);
    expect(paperFollowUps).toEqual([{
      text: "후보 1 모의매매 계획 준비해줘",
      context: { selectedBacktestRunId: "run-private-ref" },
    }]);
    expect(screen.getByTestId("agent-research-report-backtests").textContent).toContain("요청 구간");
    expect(document.body.textContent).not.toContain("run-private-ref");

    cleanup();
    const multiMarketCandidate = reportForPaperAction.candidates[0]!;
    const multiMarketResponse = {
      ...response,
      researchReport: {
        ...reportForPaperAction,
        scope: { ...reportForPaperAction.scope, symbols: ["BTCUSDT", "ETHUSDT"] },
        candidates: [{
          ...multiMarketCandidate,
          symbols: ["BTCUSDT", "ETHUSDT"],
          metrics: {
            totalReturn: null,
            mdd: null,
            tradeCount: null,
            winRate: null,
            profitFactor: null,
            totalCost: null,
          },
          reviewEligibilityKo: "사용자 검토 기준 미충족",
          reviewBlockersKo: ["시장별 결과를 단일 후보 추천·검토 자격으로 결합하는 정책이 없습니다."],
          paperPreparationAvailable: false,
          marketResults: [
            {
              symbol: "BTCUSDT",
              windowNumber: 1,
              windowLabel: "검증 구간 A",
              requestedFromUtc: "2024-01-01T00:00:00.000Z",
              requestedToUtc: "2025-01-01T00:00:00.000Z",
              requiredForPass: true,
              totalReturn: 0.12,
              mdd: 0.08,
              tradeCount: 23,
              winRate: 0.59,
              profitFactor: 1.4,
              totalCost: 0.01,
            },
            {
              symbol: "ETHUSDT",
              windowNumber: 1,
              windowLabel: "검증 구간 A",
              requestedFromUtc: "2024-01-01T00:00:00.000Z",
              requestedToUtc: "2025-01-01T00:00:00.000Z",
              requiredForPass: true,
              totalReturn: -0.72,
              mdd: 0.41,
              tradeCount: 8,
              winRate: 0.25,
              profitFactor: 0.3,
              totalCost: 0.02,
            },
          ],
        }],
      },
    } as AgentResponse;
    render(<AgentMessage query="저장된 탐색 보고서를 보여줘" response={multiMarketResponse} error={null} isLoading={false} />);
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    const perMarketResults = screen.getByTestId("agent-research-market-candidate-results");
    expect(perMarketResults.textContent).toContain("시장별 저장 결과");
    expect(perMarketResults.textContent).toContain("비트코인");
    expect(perMarketResults.textContent).toContain("이더리움");
    expect(perMarketResults.textContent).toContain("12.00%");
    expect(perMarketResults.textContent).toContain("-72.00%");
    expect(perMarketResults.textContent).toContain("종합 추천·검토 보류");
    expect(screen.queryByTestId("agent-research-candidate-comparison")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-backtest-followup-1")).toBeNull();
    expect(screen.queryByTestId("agent-candidate-paper-followup-1")).toBeNull();
  });
});
