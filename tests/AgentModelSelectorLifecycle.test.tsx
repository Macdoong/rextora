// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { safeFetchJsonMock } = vi.hoisted(() => ({ safeFetchJsonMock: vi.fn() }));

vi.mock("@/src/lib/rextora/client/safeFetchJson", () => ({
  safeFetchJson: safeFetchJsonMock,
}));

import { AgentModelSelector } from "@/components/rextora/agent/AgentModelSelector";

afterEach(() => {
  cleanup();
  safeFetchJsonMock.mockReset();
});

describe("AgentModelSelector model lifecycle notice", () => {
  it("warns on a saved GPT-5 mini selection without rewriting it", async () => {
    safeFetchJsonMock.mockImplementation(async (path: string) => {
      if (path.includes("/models?provider=openai")) {
        return {
          ok: true,
          data: {
            models: [
              {
                id: "gpt-5-mini",
                labelKo: "gpt-5-mini (종료 예정: 2026-12-11)",
                recommendedDefault: false,
              },
              {
                id: "gpt-5.6-terra",
                labelKo: "GPT-5.6 Terra (권장)",
                recommendedDefault: true,
              },
            ],
          },
        };
      }
      return {
        ok: true,
        data: {
          reasoningActive: true,
          toolPlanExecutionAvailable: true,
          emergencyDisabled: false,
          defaultProvider: "openai",
          openai: { configured: true, enabled: true, selectedModel: "gpt-5-mini" },
          gemini: { configured: false, enabled: false, selectedModel: null },
        },
      };
    });
    const onChange = vi.fn();

    render(
      <AgentModelSelector
        value={{ provider: "openai", model: "gpt-5-mini" }}
        onChange={onChange}
      />,
    );

    const notice = await screen.findByTestId("agent-model-lifecycle-warning");
    expect(notice.textContent).toContain("2026년 12월 11일");
    expect(notice.textContent).toContain("gpt-5.6-terra");
    expect(onChange).not.toHaveBeenCalled();
  });
});
