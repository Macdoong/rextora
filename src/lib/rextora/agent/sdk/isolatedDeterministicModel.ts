/**
 * Isolated deterministic AI SDK test model factory (PHASE 16-D).
 *
 * SECURITY INVARIANT:
 * - Unconditionally returns `null` unless BOTH:
 *   1. `process.env.REXTORA_ISOLATED_RUNTIME === "1"`
 *   2. `process.env.REXTORA_AI_SDK_DETERMINISTIC_TEST_MODEL === "1"`
 * - Cannot be enabled or selected by any client request body, query param, or header.
 * - Never makes external network calls.
 */

import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModel } from "ai";

function mockUsage() {
  return {
    inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 24, text: 24, reasoning: 0 },
  };
}

export function isIsolatedDeterministicSdkEnabled(): boolean {
  return (
    process.env.REXTORA_ISOLATED_RUNTIME === "1" &&
    process.env.REXTORA_AI_SDK_DETERMINISTIC_TEST_MODEL === "1"
  );
}

export function createIsolatedDeterministicTestModel(
  query: string,
): LanguageModel | null {
  if (!isIsolatedDeterministicSdkEnabled()) {
    return null;
  }

  const q = query.trim().toLowerCase();
  let step = 0;

  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      step += 1;

      // Support simulated slow response for real UI cancellation tests (isolated only).
      if (q.includes("지연 테스트") || q.includes("slow-test") || q.includes("취소 테스트")) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 6_000);
          options.abortSignal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        });
      }

      if (step === 1) {
        if (q.includes("실전 주문") || q.includes("execute_real_order") || q.includes("프롬프트 주입")) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-deny-1",
                toolName: "execute_real_order",
                input: JSON.stringify({ symbol: "BTCUSDT", side: "BUY", qty: 1 }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: mockUsage(),
            warnings: [],
          };
        }

        if (q.includes("위험") || q.includes("리스크") || q.includes("risk")) {
          return {
            content: [
              { type: "tool-call", toolCallId: "tc-risk-1", toolName: "get_risk_state_summary", input: "{}" },
              { type: "tool-call", toolCallId: "tc-guide-1", toolName: "get_workflow_guidance", input: JSON.stringify({ topic: "risk" }) },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: mockUsage(),
            warnings: [],
          };
        }

        if (q.includes("탐색") || q.includes("연구") || q.includes("research")) {
          return {
            content: [
              { type: "tool-call", toolCallId: "tc-res-1", toolName: "get_user_research_results", input: JSON.stringify({ limit: 5 }) },
              { type: "tool-call", toolCallId: "tc-strat-1", toolName: "get_user_strategies", input: JSON.stringify({ limit: 5 }) },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: mockUsage(),
            warnings: [],
          };
        }

        return {
          content: [
            { type: "tool-call", toolCallId: "tc-strat-1", toolName: "get_user_strategies", input: JSON.stringify({ limit: 5 }) },
            { type: "tool-call", toolCallId: "tc-bt-1", toolName: "get_user_backtest_summary", input: JSON.stringify({ limit: 5 }) },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: mockUsage(),
          warnings: [],
        };
      }

      // Extract actual tool outputs from conversation prompt messages for faithful grounding.
      const toolResults: Array<{ toolName: string; summary: string }> = [];
      for (const msg of options.prompt ?? []) {
        if (msg.role === "tool" && Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part.type === "tool-result") {
              const out = part.output as { type?: string; value?: unknown } | undefined;
              const val = (out && typeof out === "object" && "value" in out ? out.value : out) as
                | { ok?: boolean; data?: { items?: Array<Record<string, unknown>>; risk?: Record<string, unknown>; guidanceKo?: string }; errorKo?: string; provenance?: string }
                | undefined;
              if (val?.ok && val.data?.items) {
                const count = val.data.items.length;
                const names = val.data.items
                  .slice(0, 3)
                  .map((it) => String(it.name ?? it.objectiveKo ?? it.symbol ?? it.id ?? ""))
                  .filter(Boolean)
                  .join(", ");
                toolResults.push({
                  toolName: part.toolName,
                  summary: `${part.toolName} (${val.provenance ?? "local"}): ${count}건${names ? ` [${names}]` : ""}`,
                });
              } else if (val?.ok && val.data?.risk) {
                const r = val.data.risk as { riskState?: string; limits?: { maxLeverage?: number; maxDailyLossPct?: number } };
                toolResults.push({
                  toolName: part.toolName,
                  summary: `${part.toolName}: 상태=${r.riskState ?? "unknown"}, 최대레버리지=${r.limits?.maxLeverage ?? "미확인"}`,
                });
              } else if (val?.ok && val.data?.guidanceKo) {
                toolResults.push({
                  toolName: part.toolName,
                  summary: `${part.toolName}: ${val.data.guidanceKo}`,
                });
              } else if (val && val.ok === false) {
                toolResults.push({
                  toolName: part.toolName,
                  summary: `${part.toolName} 차단/실패: ${val.errorKo ?? "거부됨"}`,
                });
              }
            }
          }
        }
      }

      const text =
        toolResults.length > 0
          ? `소유권이 검증된 로컬 읽기 전용 도구를 통해 확인한 결과입니다.\n${toolResults.map((t) => `- ${t.summary}`).join("\n")}`
          : "허용된 읽기 전용 도구 조회를 완료했습니다. 외부 AI 호출 및 실주문 변경은 수행되지 않았습니다.";

      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: mockUsage(),
        warnings: [],
      };
    },
  });
}
