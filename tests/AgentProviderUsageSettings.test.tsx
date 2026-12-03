// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { safeFetchJsonMock } = vi.hoisted(() => ({ safeFetchJsonMock: vi.fn() }));

vi.mock("@/src/lib/rextora/client/safeFetchJson", () => ({
  safeFetchJson: safeFetchJsonMock,
}));

import { AiProviderSettingsPanel } from "@/components/rextora/settings/AiProviderSettingsPanel";

afterEach(() => {
  cleanup();
  safeFetchJsonMock.mockReset();
});

describe("AI provider usage settings disclosure", () => {
  it("labels public-list-price estimates separately from billed cost and budget caps", async () => {
    safeFetchJsonMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.includes("/models?")) return { ok: true, data: { models: [] } };
      if (input.includes("provider-usage")) {
        if (init?.method === "PATCH") {
          return {
            ok: true,
            data: {
              ok: true,
              monthlySpendBudget: {
                monthUtc: "2026-10",
                ownerLimitUsd: 3,
                perResearchRunLimitUsd: 1,
                operatorLimitUsd: 10,
                limitUsd: 3,
                estimatedUsedUsd: 0.00018,
                reservedUsd: 0,
                estimatedRemainingUsd: 2.99982,
                status: "available",
              },
            },
          };
        }
        return {
          ok: true,
          data: {
            ok: true,
            data: {
              requestCount: 1,
              usageReportedCount: 1,
              usageUnavailableCount: 0,
              inputTokens: 240,
              outputTokens: 60,
              cachedInputTokens: 180,
              cachedInputTokenReportedCount: 1,
              totalTokens: 300,
              actualCostUsd: null,
              costStatus: "not_priced",
              estimatedCostUsd: 0.00018,
              estimatedCostStatus: "complete",
              estimatedCostRequestCount: 1,
              estimateUnavailableRequestCount: 0,
              estimatedPricingAsOf: "2026-10-15",
              estimatedPricingSources: ["https://developers.openai.com/api/docs/models/gpt-5-mini"],
            },
            monthlySpendBudget: {
              monthUtc: "2026-10",
              ownerLimitUsd: 2,
              perResearchRunLimitUsd: 0.5,
              operatorLimitUsd: 10,
              limitUsd: 2,
              estimatedUsedUsd: 0.00018,
              reservedUsd: 0,
              estimatedRemainingUsd: 9.99982,
              status: "available",
            },
          },
        };
      }
      return {
        ok: true,
        data: {
          emergencyDisabled: false,
          defaultProvider: "openai",
          fallbackEnabled: false,
          fallbackProvider: null,
          reasoningActive: false,
          openai: { configured: false, enabled: false, fingerprint: null, selectedModel: "gpt-5-mini", lastTestAt: null, lastTestOk: null, lastErrorKo: null },
          gemini: { configured: false, enabled: false, fingerprint: null, selectedModel: null, lastTestAt: null, lastTestOk: null, lastErrorKo: null },
        },
      };
    });

    render(<AiProviderSettingsPanel />);

    const usageCard = await screen.findByTestId("ai-provider-usage");
    expect(usageCard.textContent).toContain("기록된 요청");
    expect(usageCard.textContent).toContain("월간 AI 추정 한도 (USD)");
    expect(usageCard.textContent).toContain("연구 계획 1건당 추정 한도 (USD)");
    expect(usageCard.textContent).toContain("이번 달 추정 사용액");
    expect(usageCard.textContent).toContain("남은 추정 한도");
    expect(usageCard.textContent).toContain("내 월간 추정 사용 한도 (USD)");
    expect(usageCard.textContent).toContain("월간 한도를 비우면 운영자 상한을 따릅니다");
    expect(usageCard.textContent).toContain("입력 토큰 합계");
    expect(usageCard.textContent).toContain("출력 토큰 합계");
    expect(usageCard.textContent).toContain("공급자 보고 캐시 입력");
    expect(usageCard.textContent).toContain("공급자 보고 캐시 입력180");
    expect(usageCard.textContent).toContain("현재 기록된 응답만 집계합니다");
    expect(usageCard.textContent).toContain("공개 표준 단가 추정 (USD)");
    expect(usageCard.textContent).toContain("$0.000180");
    expect(usageCard.textContent).toContain("실제 청구액이나 비용 한도가 아닙니다");
    expect(usageCard.textContent).toContain("가격 기준일: 2026-10-15");
    expect(usageCard.textContent).toContain("공식 단가표 1");
    expect(usageCard.textContent).toContain("실제 청구 비용은 공급자 청구 데이터가 연결되지 않아 확인할 수 없습니다.");
    const modelWarning = await screen.findByTestId(
      "ai-provider-model-lifecycle-warning",
    );
    expect(modelWarning.textContent).toContain("2026년 12월 11일");

    const ownerCapInput = screen.getByTestId("ai-provider-owner-spend-cap");
    expect(ownerCapInput).toHaveProperty("value", "2");
    const runCapInput = screen.getByTestId("ai-provider-research-spend-cap");
    expect(runCapInput).toHaveProperty("value", "0.5");
    fireEvent.change(runCapInput, { target: { value: "1" } });
    fireEvent.change(ownerCapInput, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "한도 저장" }));
    await waitFor(() => expect(safeFetchJsonMock).toHaveBeenCalledWith(
      "/api/rextora/agent/provider-usage",
      expect.objectContaining({ method: "PATCH" }),
    ));
    expect(screen.getByTestId("ai-provider-owner-spend-cap")).toHaveProperty("value", "3");
    expect(screen.getByTestId("ai-provider-research-spend-cap")).toHaveProperty("value", "1");
  });

  it("shows token totals as unavailable when linked requests reported no token counts", async () => {
    safeFetchJsonMock.mockImplementation(async (input: string) => {
      if (input.includes("/models?")) return { ok: true, data: { models: [] } };
      if (input.includes("provider-usage")) {
        return {
          ok: true,
          data: {
            ok: true,
            data: {
              requestCount: 2,
              usageReportedCount: 0,
              usageUnavailableCount: 2,
              inputTokenReportedCount: 0,
              outputTokenReportedCount: 0,
              inputTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
              actualCostUsd: null,
              costStatus: "not_priced",
              estimatedCostUsd: null,
              estimatedCostStatus: "unavailable",
              estimatedCostRequestCount: 0,
              estimateUnavailableRequestCount: 2,
              estimatedPricingAsOf: null,
              estimatedPricingSources: [],
            },
            monthlySpendBudget: {
              monthUtc: "2026-10",
              ownerLimitUsd: null,
              operatorLimitUsd: null,
              limitUsd: null,
              estimatedUsedUsd: null,
              reservedUsd: 0,
              estimatedRemainingUsd: null,
              status: "disabled",
            },
          },
        };
      }
      return {
        ok: true,
        data: {
          emergencyDisabled: false,
          defaultProvider: "openai",
          fallbackEnabled: false,
          fallbackProvider: null,
          reasoningActive: false,
          openai: { configured: false, enabled: false, fingerprint: null, selectedModel: "gpt-5-mini", lastTestAt: null, lastTestOk: null, lastErrorKo: null },
          gemini: { configured: false, enabled: false, fingerprint: null, selectedModel: null, lastTestAt: null, lastTestOk: null, lastErrorKo: null },
        },
      };
    });

    render(<AiProviderSettingsPanel />);
    const usageCard = await screen.findByTestId("ai-provider-usage");
    const metricValue = (label: string) => {
      const metric = Array.from(usageCard.querySelectorAll(".v3-st-metric"))
        .find((item) => item.querySelector("span")?.textContent === label);
      return metric?.querySelector("b")?.textContent;
    };
    expect(metricValue("입력 토큰 합계")).toBe("확인 불가");
    expect(metricValue("출력 토큰 합계")).toBe("확인 불가");
    expect(metricValue("공급자 보고 캐시 입력")).toBe("확인 불가");
    expect(metricValue("사용량 미보고 요청")).toBe("2");
    expect(metricValue("공개 표준 단가 추정 (USD)")).toBe("추정 불가");
    expect(screen.getByTestId("ai-provider-spend-cap-disabled-warning").textContent)
      .toContain("외부 AI 요청과 연결 테스트가 차단됩니다");
    fireEvent.change(screen.getByTestId("ai-provider-research-spend-cap"), { target: { value: "0.05" } });
    expect(screen.getByTestId("ai-provider-research-cap-needs-monthly-limit").textContent)
      .toContain("월간 한도 또는 운영자 상한이 필요합니다");
    expect(screen.getByRole("button", { name: "한도 저장" })).toHaveProperty("disabled", true);
  });
});
