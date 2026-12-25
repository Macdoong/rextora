import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluateExternalSideEffectPolicy,
  getExternalIsolationTelemetry,
  resetExternalIsolationTelemetryForTests,
} from "../src/lib/rextora/storage/externalSideEffectGuard";
import { resolvePublicMarketBaseUrl } from "../src/lib/rextora/env";
import {
  publicGet,
  publicSpotGet,
  signedGet,
  signedApiRestrictionsGet,
  signedRequest,
  keyOnlyRequest,
} from "../src/lib/rextora/binance/binanceHttpClient";
import * as orderLedger from "../src/lib/rextora/binance/exchangeOrderAttemptLedger";
import { sendTestMessage } from "../src/lib/rextora/telegramService";
import { OpenAIAdapter } from "../src/lib/rextora/agent/providers/openaiAdapter";
import { GeminiAdapter } from "../src/lib/rextora/agent/providers/geminiAdapter";
import { startArenaSupervisor, runArenaMaintenanceOnce } from "../src/lib/rextora/scalpArena/supervisor";
import { startBacktestExecutionJobWorker } from "../src/lib/rextora/backtest/backtestExecutionJobWorker";
import {
  emergencyStopLive,
  closeAllLivePositions,
  cancelAllLiveOrders,
} from "../src/lib/rextora/emergencyControls";
import {
  startArenaLiveSession,
  getArenaLiveSession,
  setArenaLiveRuntimeIdForTests,
} from "../src/lib/rextora/scalpArena/liveSessionStore";
import { evaluatePaperRuntimeRecovery } from "../src/lib/rextora/paper/paperRuntimeRecovery";

const ORIG_ENV = { ...process.env };

function clearIsolationEnvForNonIsolatedPolicyTest(): void {
  delete process.env.REXTORA_ISOLATED_RUNTIME;
  delete process.env.REXTORA_DATA_DIR;
  delete process.env.VITEST;
  delete process.env.VITEST_WORKER_ID;
  delete process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY;
  delete process.env.NEXT_PHASE;
  delete process.env.npm_lifecycle_event;
  (process.env as Record<string, string | undefined>).NODE_ENV = "production";
}

describe("RELEASE-01-G Safe Functional Service Readiness", () => {
  let tmpDir: string | null = null;

  beforeEach(() => {
    resetExternalIsolationTelemetryForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in ORIG_ENV)) delete process.env[k];
      else process.env[k] = ORIG_ENV[k];
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
    vi.restoreAllMocks();
  });

  it("1. separates unauthenticated public_market_data from blocked exchange_api when REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS=1 and REXTORA_ALLOW_PUBLIC_MARKET_DATA=1", async () => {
    clearIsolationEnvForNonIsolatedPolicyTest();
    process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS = "1";
    process.env.REXTORA_ALLOW_PUBLIC_MARKET_DATA = "1";
    process.env.BINANCE_TESTNET = "true";
    process.env.BINANCE_PUBLIC_MARKET_BASE_URL = "https://fapi.binance.com";
    process.env.BINANCE_PUBLIC_SPOT_BASE_URL = "https://api.binance.com";
    process.env.BINANCE_API_KEY = "synthetic-key-must-never-send";
    process.env.BINANCE_API_SECRET = "synthetic-secret-must-never-send";
    process.env.OPENAI_API_KEY = "sk-synthetic-must-never-send";
    process.env.GEMINI_API_KEY = "gm-synthetic-must-never-send";
    process.env.TG_TOKEN = "tg-synthetic";
    process.env.TG_CHAT_ID = "12345";

    const seenUrls: string[] = [];
    const seenAuthHeaders: boolean[] = [];
    vi.spyOn(orderLedger, "noteExchangeOrderAttempt").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.has("x-mbx-apikey"));
      return new Response(JSON.stringify({ serverTime: 1700000000000 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    // Public market data allowlisted GET succeeds with zero API-key headers
    const serverTime = await publicGet<{ serverTime: number }>("/fapi/v1/time");
    expect(serverTime.serverTime).toBe(1700000000000);
    await publicSpotGet("/api/v3/ticker/price", { symbol: "BTCUSDT" });
    expect(seenUrls).toEqual([
      "https://fapi.binance.com/fapi/v1/time",
      "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT",
    ]);
    expect(seenAuthHeaders).toEqual([false, false]);

    // Non-allowlisted paths rejected even on publicGet
    await expect(publicGet("/fapi/v1/order")).rejects.toThrow(/PUBLIC_MARKET_PATH_NOT_ALLOWED/);
    await expect(publicGet("/fapi/v2/account")).rejects.toThrow(/PUBLIC_MARKET_PATH_NOT_ALLOWED/);
    await expect(publicGet("/sapi/v1/account/apiRestrictions")).rejects.toThrow(/PUBLIC_MARKET_PATH_NOT_ALLOWED/);

    // Authenticated / mutating / other external transports remain strictly blocked
    await expect(signedGet("/fapi/v2/account")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_POLICY_DENIED/);
    await expect(signedApiRestrictionsGet()).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_POLICY_DENIED/);
    await expect(signedRequest("POST", "/fapi/v1/order", { symbol: "BTCUSDT" })).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_POLICY_DENIED/);
    await expect(keyOnlyRequest("POST", "/fapi/v1/listenKey")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_POLICY_DENIED/);

    const tg = await sendTestMessage();
    expect(tg.ok).toBe(false);
    const oa = await new OpenAIAdapter("gpt-4o-mini").call({} as never, new AbortController().signal);
    const gm = await new GeminiAdapter("gemini-2.5-flash").call({} as never, new AbortController().signal);
    expect(oa.ok).toBe(false);
    expect(gm.ok).toBe(false);

    expect(evaluateExternalSideEffectPolicy("email").allowed).toBe(false);
    expect(evaluateExternalSideEffectPolicy("webhook").allowed).toBe(false);
    expect(evaluateExternalSideEffectPolicy("agent_external_tool").allowed).toBe(false);

    // Fetch was called ONLY twice (the two allowlisted unauthenticated public GETs)
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const tel = getExternalIsolationTelemetry();
    expect(tel.byTransportInvoked.public_market_data).toBe(2);
    expect(tel.byTransportInvoked.exchange_api ?? 0).toBe(0);
    expect(tel.byTransportInvoked.telegram ?? 0).toBe(0);
    expect(tel.byTransportInvoked.ai_provider ?? 0).toBe(0);
  });

  it("2. keeps public_market_data blocked in isolated runtime even when REXTORA_ALLOW_PUBLIC_MARKET_DATA=1", async () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS = "1";
    process.env.REXTORA_ALLOW_PUBLIC_MARKET_DATA = "1";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(publicGet("/fapi/v1/time")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("3. explicit global REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY=deny overrides REXTORA_ALLOW_PUBLIC_MARKET_DATA=1", () => {
    clearIsolationEnvForNonIsolatedPolicyTest();
    process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY = "deny";
    process.env.REXTORA_ALLOW_PUBLIC_MARKET_DATA = "1";
    const decision = evaluateExternalSideEffectPolicy("public_market_data");
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("EXTERNAL_SIDE_EFFECT_POLICY_DENIED");
  });

  it("4. validates BINANCE_PUBLIC_MARKET_BASE_URL strictly", () => {
    expect(resolvePublicMarketBaseUrl("https://fapi.binance.com/", "https://testnet.binancefuture.com")).toBe("https://fapi.binance.com");
    expect(resolvePublicMarketBaseUrl("http://127.0.0.1:4555/", "https://testnet.binancefuture.com")).toBe("http://127.0.0.1:4555");
    expect(resolvePublicMarketBaseUrl("http://evil.example.com", "https://testnet.binancefuture.com")).toBe("https://testnet.binancefuture.com");
    expect(resolvePublicMarketBaseUrl("https://user:pass@fapi.binance.com", "https://testnet.binancefuture.com")).toBe("https://testnet.binancefuture.com");
    expect(resolvePublicMarketBaseUrl("not-a-url", "https://testnet.binancefuture.com")).toBe("https://testnet.binancefuture.com");
  });

  it("5. blocks outbound requests, supervisor, and backtest worker during Next.js build phase", async () => {
    clearIsolationEnvForNonIsolatedPolicyTest();
    process.env.NEXT_PHASE = "phase-production-build";
    process.env.REXTORA_BACKTEST_WORKER_ENABLED = "1";
    process.env.REXTORA_ARENA_SUPERVISOR = "1";
    process.env.REXTORA_ALLOW_PUBLIC_MARKET_DATA = "1";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(publicGet("/fapi/v1/time")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_BLOCKED_IN_BUILD/);
    expect(startBacktestExecutionJobWorker()).toBe(false);
    startArenaSupervisor();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("6. rejects LIVE emergencyStop, closeAll, and cancelAll when Live is not approved or exchange_api is blocked", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rx-rel01g-emg-"));
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpDir;
    process.env.REXTORA_LIVE_APPROVED = "false";
    process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS = "1";
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const stopRes = await emergencyStopLive("LIVE");
    expect(stopRes.ok).toBe(false);
    expect(stopRes.serviceState).toBe("live-blocked");

    const closeRes = await closeAllLivePositions("LIVE");
    expect(closeRes.ok).toBe(false);
    expect(closeRes.serviceState).toBe("live-blocked");

    const cancelRes = await cancelAllLiveOrders("LIVE");
    expect(cancelRes.ok).toBe(false);
    expect(cancelRes.serviceState).toBe("live-blocked");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
  });

  it("7. Paper supervision and Paper startup recovery never touch persisted Arena Live sessions", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rx-rel01g-live-iso-"));
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpDir;
    process.env.REXTORA_LIVE_APPROVED = "false";
    process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS = "1";

    setArenaLiveRuntimeIdForTests("boot-prev");
    const created = startArenaLiveSession({
      ownerUserId: "synthetic-owner",
      authorizedBy: "synthetic-owner",
      environment: "mainnet",
      accountBindingHash: "synthetic-hash-001",
    });
    expect(created.status).toBe("active");

    // Simulate process restart with new runtimeId -> recovery_required
    setArenaLiveRuntimeIdForTests("boot-next");
    const before = getArenaLiveSession("synthetic-owner");
    expect(before?.status).toBe("recovery_required");

    // Paper supervisor sweep ignores Live sessions completely
    const sweep = await runArenaMaintenanceOnce();
    expect(sweep.scanned).toBe(0);
    expect(sweep.closed).toBe(0);

    // Paper startup recovery evaluates only Paper sessions
    const paperRec = evaluatePaperRuntimeRecovery(undefined, {
      listSessions: () => [],
      getCurrent: () => null,
      getExecutable: () => null,
      getSettings: () => ({ trading: { liveTradingEnabled: false, allowLiveTrading: false } }),
      getBootMode: () => "PAPER",
      isRuntimeActive: () => false,
    });
    expect(paperRec.action).toBe("skipped");
    expect(paperRec.reason).toBe("no_session");

    const after = getArenaLiveSession("synthetic-owner");
    expect(after?.status).toBe("recovery_required");
    expect(after?.id).toBe(created.id);
    expect(after?.recoveryStatus).toBe("recovery_required");
  });
});
