import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { evaluateLiveSafetyGate } from "../src/lib/rextora/liveSafetyGate";
import { getRextoraSettings, updateRextoraSettings } from "../src/lib/rextora/settings/settingsService";
import { resetSettings, clearSettingsCache } from "../src/lib/rextora/settings/settingsStore";
import { initializeServerTpSlManagerReadiness, resetServerTpSlManagerReadiness } from "../src/lib/rextora/serverTpSlReadiness";
import type { BinanceDiagnosticsReport } from "../src/lib/rextora/binanceDiagnosticsTypes";

const healthyReport: BinanceDiagnosticsReport = {
  checkedAt: new Date().toISOString(),
  network: "testnet",
  baseUrl: "https://testnet.binancefuture.com",
  items: [
    { id: "connection", label: "Binance 연결", status: "normal", reason: "ok", nextAction: "ok" },
    { id: "account", label: "계정 조회", status: "normal", reason: "ok", nextAction: "ok" },
    { id: "balance", label: "잔고 조회", status: "normal", reason: "ok", nextAction: "ok" },
    { id: "position", label: "포지션 조회", status: "normal", reason: "ok", nextAction: "ok" },
    { id: "futures_permission", label: "Futures 권한", status: "normal", reason: "ok", nextAction: "ok" },
    { id: "order_permission", label: "주문 권한", status: "normal", reason: "ok", nextAction: "ok" }
  ]
};

describe("liveSafetyGate", () => {
  beforeEach(() => {
    clearSettingsCache();
    resetSettings();
    resetServerTpSlManagerReadiness();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks LIVE when allowLiveTrading is false", () => {
    const gate = evaluateLiveSafetyGate({ fatalOnly: true, mode: "LIVE", operatorLiveStartRequested: true, diagnostics: healthyReport });
    expect(gate.passed).toBe(false);
    expect(gate.blockedReasons.some((r) => r.includes("실전 거래 허용"))).toBe(true);
  });

  it("accepts an owner-authorized Arena execution context without changing shared Live settings", () => {
    const shared = getRextoraSettings();
    const arena = structuredClone(shared);
    arena.trading.allowLiveTrading = true;
    arena.trading.liveTradingEnabled = true;
    arena.risk.riskSettingsConfirmed = true;
    vi.stubEnv("REXTORA_LIVE_APPROVED", "true");
    const gate = evaluateLiveSafetyGate({ fatalOnly: true, mode: "LIVE", operatorLiveStartRequested: true, diagnostics: healthyReport, executionSettings: arena });
    expect(gate.blockedReasons).not.toContain("설정에서 실전 거래 허용을 켜야 합니다.");
    expect(getRextoraSettings().trading.allowLiveTrading).toBe(shared.trading.allowLiveTrading);
  });

  it("blocks new Live exposure when the documented server approval is off", () => {
    vi.stubEnv("REXTORA_LIVE_APPROVED", "false");
    const gate = evaluateLiveSafetyGate({ readinessOnly: true, diagnostics: healthyReport });
    expect(gate.blockedReasons).toContain("서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다.");
  });

  it("allows close-only checks to bypass the server approval switch", () => {
    vi.stubEnv("REXTORA_LIVE_APPROVED", "false");
    const gate = evaluateLiveSafetyGate({ readinessOnly: true, closeOnly: true, diagnostics: healthyReport });
    expect(gate.blockedReasons).not.toContain("서버 실전 거래 승인(REXTORA_LIVE_APPROVED)이 꺼져 있습니다.");
  });

  it("does not block on strategy approval or confirmation phrase", () => {
    vi.stubEnv("REXTORA_LIVE_APPROVED", "true");
    const gate = evaluateLiveSafetyGate({ readinessOnly: true, diagnostics: healthyReport });
    expect(gate.blockedReasons.some((r) => r.includes("실전 거래 승인 환경변수"))).toBe(false);
  });

  it("does not block on strategy approval or confirmation phrase", () => {
    const gate = evaluateLiveSafetyGate({ readinessOnly: true, diagnostics: healthyReport });
    expect(gate.blockedReasons.some((r) => r.includes("전략 실전 승인"))).toBe(false);
    expect(gate.blockedReasons.some((r) => r.includes("실전 확인 문구"))).toBe(false);
    expect(gate.blockedReasons.some((r) => r.includes("리스크 설정 확인"))).toBe(false);
  });

  it("does not block on order permission warning when fatalOnly", () => {
    const warningReport: BinanceDiagnosticsReport = {
      ...healthyReport,
      items: healthyReport.items.map((item) =>
        item.id === "order_permission" ? { ...item, status: "warning" as const } : item
      )
    };
    const settings = getRextoraSettings();
    updateRextoraSettings({
      trading: { ...settings.trading, allowLiveTrading: true, liveTradingEnabled: true }
    });
    const gate = evaluateLiveSafetyGate({
      fatalOnly: true,
      mode: "LIVE",
      operatorLiveStartRequested: true,
      diagnostics: warningReport
    });
    expect(gate.blockedReasons.some((r) => r.includes("주문 권한"))).toBe(false);
  });

  it("passes readiness when LIVE allowed and TP/SL manager ready", async () => {
    const settings = getRextoraSettings();
    updateRextoraSettings({
      trading: { ...settings.trading, allowLiveTrading: true, liveTradingEnabled: true }
    });
    await initializeServerTpSlManagerReadiness({ exchangeInfoValidated: true });
    const gate = evaluateLiveSafetyGate({ fatalOnly: true, mode: "LIVE", operatorLiveStartRequested: true, diagnostics: healthyReport });
    expect(gate.blockedReasons.some((r) => r.includes("서버 TP/SL"))).toBe(false);
    expect(gate.blockedReasons.some((r) => r.includes("실전 거래 승인 환경변수"))).toBe(false);
  });
});
