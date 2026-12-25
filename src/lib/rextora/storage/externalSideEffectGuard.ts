/**
 * Centralized fail-closed external side-effect isolation guard.
 *
 * Ensures isolated runtimes, test processes, and denied/invalid policy modes
 * can NEVER invoke real outbound Telegram, email, webhook, AI-provider,
 * exchange API, or external agent tool transports — even if host `.env.local`
 * injects real credentials into `process.env`.
 */

import { isExplicitIsolatedRuntime } from "./isolationGuard";

export type ExternalTransportKind =
  | "telegram"
  | "email"
  | "webhook"
  | "ai_provider"
  | "exchange_api"
  | "public_market_data"
  | "agent_external_tool";

export type ExternalSideEffectBlockCode =
  | "EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION"
  | "EXTERNAL_SIDE_EFFECT_POLICY_DENIED"
  | "EXTERNAL_SIDE_EFFECT_POLICY_INVALID";

export type ExternalSideEffectDecision =
  | { allowed: true; mocked?: boolean }
  | {
      allowed: false;
      code: ExternalSideEffectBlockCode;
      transport: ExternalTransportKind;
      messageKo: string;
    };

/**
 * Returns true ONLY when running inside Vitest with an explicit in-memory
 * Vitest mock/spy transport (never native fetch) AND no explicit isolation,
 * block, or deny policy override is active. Production and isolated runtimes
 * always return false.
 */
export function isVitestMockedTransport(fn: unknown): boolean {
  if (!process.env.VITEST) return false;
  if (typeof fn !== "function") return false;
  if (!("mock" in fn)) return false;
  const rawPolicy = process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY?.trim().toLowerCase();
  const explicitBlock = process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS?.trim().toLowerCase();
  if (process.env.REXTORA_ISOLATED_RUNTIME === "1") return false;
  if (explicitBlock === "1" || explicitBlock === "true") return false;
  if (rawPolicy === "deny") return false;
  if (rawPolicy && !VALID_POLICIES.has(rawPolicy)) return false;
  return true;
}

export type ExternalIsolationTelemetry = {
  blockedOutboundAttempts: number;
  actualOutboundTransportInvocations: number;
  byTransportBlocked: Partial<Record<ExternalTransportKind, number>>;
  byTransportInvoked: Partial<Record<ExternalTransportKind, number>>;
};

const TELEMETRY_KEY = "__rextoraExternalIsolationTelemetry";

function getTelemetryStore(): ExternalIsolationTelemetry {
  const g = globalThis as typeof globalThis & {
    [TELEMETRY_KEY]?: ExternalIsolationTelemetry;
  };
  if (!g[TELEMETRY_KEY]) {
    g[TELEMETRY_KEY] = {
      blockedOutboundAttempts: 0,
      actualOutboundTransportInvocations: 0,
      byTransportBlocked: {},
      byTransportInvoked: {},
    };
  }
  return g[TELEMETRY_KEY]!;
}

export function getExternalIsolationTelemetry(): ExternalIsolationTelemetry {
  const s = getTelemetryStore();
  return {
    blockedOutboundAttempts: s.blockedOutboundAttempts,
    actualOutboundTransportInvocations: s.actualOutboundTransportInvocations,
    byTransportBlocked: { ...s.byTransportBlocked },
    byTransportInvoked: { ...s.byTransportInvoked },
  };
}

export function resetExternalIsolationTelemetryForTests(): void {
  const s = getTelemetryStore();
  s.blockedOutboundAttempts = 0;
  s.actualOutboundTransportInvocations = 0;
  s.byTransportBlocked = {};
  s.byTransportInvoked = {};
}

export function recordActualOutboundTransportInvocation(
  transport: ExternalTransportKind,
): void {
  const s = getTelemetryStore();
  s.actualOutboundTransportInvocations += 1;
  s.byTransportInvoked[transport] = (s.byTransportInvoked[transport] ?? 0) + 1;
}

function recordBlockedAttempt(transport: ExternalTransportKind): void {
  const s = getTelemetryStore();
  s.blockedOutboundAttempts += 1;
  s.byTransportBlocked[transport] = (s.byTransportBlocked[transport] ?? 0) + 1;
}

const VALID_POLICIES = new Set(["allow", "deny"]);

/**
 * Evaluate whether an outbound external side-effect is permitted.
 * - Any isolated runtime (`REXTORA_ISOLATED_RUNTIME=1`, `REXTORA_DATA_DIR`, Vitest, `NODE_ENV=test`)
 *   ALWAYS fails closed, even if `REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY=allow` is attempted.
 * - Conflicting/invalid policy env values ALWAYS fail closed.
 * - Explicit `REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY=deny` blocks outbound delivery in any runtime.
 */
export function evaluateExternalSideEffectPolicy(
  transport: ExternalTransportKind,
  options?: { countAttempt?: boolean; mockTransport?: unknown },
): ExternalSideEffectDecision {
  if (options?.mockTransport && isVitestMockedTransport(options.mockTransport)) {
    return { allowed: true, mocked: true };
  }
  const rawPolicy = process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY?.trim().toLowerCase();
  const explicitBlock = process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS?.trim().toLowerCase();
  const isolated = isExplicitIsolatedRuntime();

  const block = (
    code: ExternalSideEffectBlockCode,
    messageKo: string,
  ): ExternalSideEffectDecision => {
    if (options?.countAttempt !== false) recordBlockedAttempt(transport);
    return { allowed: false, code, transport, messageKo };
  };

  // Conflicting flags: e.g. allow + block=1 simultaneously
  if (rawPolicy === "allow" && (explicitBlock === "1" || explicitBlock === "true")) {
    return block(
      "EXTERNAL_SIDE_EFFECT_POLICY_INVALID",
      "외부 전송 정책 환경변수가 충돌하여 fail-closed 차단되었습니다.",
    );
  }

  // Invalid policy string
  if (rawPolicy && !VALID_POLICIES.has(rawPolicy)) {
    return block(
      "EXTERNAL_SIDE_EFFECT_POLICY_INVALID",
      "외부 전송 정책 값이 올바르지 않아 fail-closed 차단되었습니다.",
    );
  }

  // Isolation ALWAYS wins — cannot be overridden by host env or dotenv!
  if (isolated) {
    return block(
      "EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION",
      "격리 환경에서는 외부 전송이 차단됩니다. 실제 외부 요청은 실행되지 않았습니다.",
    );
  }

  if (rawPolicy === "deny") {
    return block(
      "EXTERNAL_SIDE_EFFECT_POLICY_DENIED",
      "외부 전송 정책에 의해 요청이 차단되었습니다.",
    );
  }

  if (explicitBlock === "1" || explicitBlock === "true") {
    const allowPublicMarketData =
      process.env.REXTORA_ALLOW_PUBLIC_MARKET_DATA?.trim().toLowerCase();
    if (
      transport === "public_market_data" &&
      (allowPublicMarketData === "1" || allowPublicMarketData === "true")
    ) {
      return { allowed: true };
    }
    return block(
      "EXTERNAL_SIDE_EFFECT_POLICY_DENIED",
      "외부 전송 정책에 의해 요청이 차단되었습니다.",
    );
  }

  return { allowed: true };
}

export function isExternalSideEffectBlocked(
  transport: ExternalTransportKind,
): boolean {
  return !evaluateExternalSideEffectPolicy(transport, { countAttempt: false }).allowed;
}
