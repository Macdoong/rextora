/**
 * Normal operating provider SDK dispatch bridge (PHASE 17-D).
 *
 * Connects existing `resolveProviderRuntime` (providerRuntimeConfig.ts) and
 * `evaluateExternalSideEffectPolicy("ai_provider")` to the canonical
 * Vercel AI SDK (`ai@7.1.18`) adapter (`runRextoraReadOnlyAiSdk`).
 *
 * Security invariants:
 * - Zero real external OpenAI/Gemini calls in isolated runtime.
 * - Optional local transport test double is strictly unreachable unless
 *   `process.env.REXTORA_ISOLATED_RUNTIME === "1"`.
 * - Preserves emergency disable, provider selection, missing/invalid config
 *   detection, timeout, AbortSignal cancellation, and budget limits.
 */

import type { LanguageModel } from "ai";
import type { AuthenticatedUser } from "../../auth/authTypes";
import { evaluateExternalSideEffectPolicy } from "../../storage/externalSideEffectGuard";
import { resolveProviderRuntime } from "../v2/providers/providerRuntimeConfig";
import type {
  AiProviderId,
  ResolvedProviderRuntime,
  SessionProviderSelection,
} from "../v2/providers/providerTypes";
import {
  runRextoraReadOnlyAiSdk,
  type RunRextoraAiSdkResult,
} from "./rextoraAiSdkAdapter";

export type NormalProviderDispatchDecision =
  | {
      kind: "READY_FOR_DISPATCH";
      provider: AiProviderId;
      model: string;
      runtime: ResolvedProviderRuntime;
    }
  | {
      kind: "BLOCKED";
      code:
        | "EMERGENCY_DISABLED"
        | "PROVIDER_NOT_CONFIGURED"
        | "INVALID_PROVIDER_CONFIG"
        | "EXTERNAL_PROVIDER_BLOCKED";
      errorKo: string;
      runtime: ResolvedProviderRuntime;
    };

export function resolveNormalProviderSdkDispatch(input: {
  sessionSelection?: SessionProviderSelection | null;
  runtimeOverride?: ResolvedProviderRuntime;
}): NormalProviderDispatchDecision {
  const runtime =
    input.runtimeOverride ?? resolveProviderRuntime(input.sessionSelection);

  if (runtime.emergencyDisabled) {
    return {
      kind: "BLOCKED",
      code: "EMERGENCY_DISABLED",
      errorKo: "AI 공급자 실행이 긴급 비활성화 상태입니다.",
      runtime,
    };
  }

  if (!runtime.active || runtime.provider === "local") {
    return {
      kind: "BLOCKED",
      code: "PROVIDER_NOT_CONFIGURED",
      errorKo: "활성화된 AI 공급자 설정이 없습니다.",
      runtime,
    };
  }

  if (
    (runtime.provider !== "openai" && runtime.provider !== "gemini") ||
    !runtime.model?.trim()
  ) {
    return {
      kind: "BLOCKED",
      code: "INVALID_PROVIDER_CONFIG",
      errorKo: "AI 공급자 또는 모델 설정이 올바르지 않습니다.",
      runtime,
    };
  }

  const policy = evaluateExternalSideEffectPolicy("ai_provider");
  if (!policy.allowed) {
    return {
      kind: "BLOCKED",
      code: "EXTERNAL_PROVIDER_BLOCKED",
      errorKo: policy.messageKo,
      runtime,
    };
  }

  return {
    kind: "READY_FOR_DISPATCH",
    provider: runtime.provider,
    model: runtime.model.trim(),
    runtime,
  };
}

export async function dispatchReadOnlyAiSdkWithProvider(input: {
  correlationId?: string;
  actor: AuthenticatedUser;
  prompt: string;
  sessionSelection?: SessionProviderSelection | null;
  runtimeOverride?: ResolvedProviderRuntime;
  /** Isolated test-only model or local transport test double. Ignored outside isolation. */
  isolatedTestModel?: LanguageModel;
  maxSteps?: number;
  maxToolCalls?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<
  RunRextoraAiSdkResult & {
    dispatchProvider: string;
    dispatchModel: string | null;
    dispatchDecision: string;
  }
> {
  const correlationId = input.correlationId ?? crypto.randomUUID();
  const isIsolated = process.env.REXTORA_ISOLATED_RUNTIME === "1";

  // Hard security invariant: test models/doubles are NEVER reachable outside isolation.
  if (input.isolatedTestModel && isIsolated) {
    const res = await runRextoraReadOnlyAiSdk({
      correlationId,
      actor: input.actor,
      prompt: input.prompt,
      localTestModel: input.isolatedTestModel,
      maxSteps: input.maxSteps,
      maxToolCalls: input.maxToolCalls,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    return {
      ...res,
      dispatchProvider: "isolated_deterministic_test_model",
      dispatchModel: "MockLanguageModelV4",
      dispatchDecision: "ISOLATED_TEST_DOUBLE",
    };
  }

  const decision = resolveNormalProviderSdkDispatch({
    sessionSelection: input.sessionSelection,
    runtimeOverride: input.runtimeOverride,
  });

  if (decision.kind === "BLOCKED") {
    const sdkCode =
      decision.code === "PROVIDER_NOT_CONFIGURED"
        ? "PROVIDER_NOT_CONFIGURED"
        : decision.code === "EXTERNAL_PROVIDER_BLOCKED"
          ? "EXTERNAL_PROVIDER_BLOCKED"
          : "SDK_ERROR";
    return {
      ok: false,
      correlationId,
      code: sdkCode,
      errorKo: decision.errorKo,
      auditLog: [],
      auditPersisted: false,
      counts: {
        toolCallsAttempted: 0,
        toolHandlersInvoked: 0,
        deniedBusinessActionCount: 0,
      },
      externalRequests: 0,
      dispatchProvider: decision.runtime.provider,
      dispatchModel: decision.runtime.model,
      dispatchDecision: decision.code,
    };
  }

  // Real external OpenAI/Gemini HTTP SDK provider execution is explicitly excluded
  // until authorized by OA-07. We return a clean fail-closed boundary response.
  return {
    ok: false,
    correlationId,
    code: "EXTERNAL_PROVIDER_BLOCKED",
    errorKo: `외부 AI 공급자(${decision.provider}/${decision.model}) 실행은 현재 승인 대기 상태입니다.`,
    auditLog: [],
    auditPersisted: false,
    counts: {
      toolCallsAttempted: 0,
      toolHandlersInvoked: 0,
      deniedBusinessActionCount: 0,
    },
    externalRequests: 0,
    dispatchProvider: decision.provider,
    dispatchModel: decision.model,
    dispatchDecision: "EXTERNAL_EXECUTION_NOT_AUTHORIZED",
  };
}
