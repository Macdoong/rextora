/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArenaLiveAccountReadOnly } from "../components/rextora/scalpArenaV2/ArenaLiveAccountReadOnly";

const accountPayload = {
  status: "connected",
  readOnly: true,
  observedAt: new Date().toISOString(),
  liveModeSelectable: true,
  accountConnected: true,
  liveSessionAuthorized: true,
  liveExecutionReady: true,
  liveExecutionEnabled: true,
  newExposurePermitted: false,
  positionClosurePermitted: true,
  sessionStartPermitted: false,
  sessionEndPermitted: false,
  executionPendingOrUncertain: false,
  liveEnvironment: "mainnet",
  protectionReady: true,
  closePermission: true,
  capabilityBlockReasons: [],
  newExposureBlockReasons: ["기존 포지션이 있어 신규 진입은 차단됩니다."],
  configurationReadiness: {
    accountTradingCapability: { futuresAccountV2CanTrade: true, accountConfigurationCanTrade: true, contradictory: false, combinedCanTrade: true },
    apiOrderPermission: "enabled", multiAssetsMargin: false, positionMode: "one-way", requestedLeverage: 2, requestedMarginType: "CROSSED", marginModeCompatible: true, marginModeReason: "compatible",
    symbol: "BTCUSDT", exchangeLeverage: 2, globalLeverageMaximum: 2.5, exchangeSymbolMaximum: 150, exchangeMarginType: "CROSSED", leverageMatches: true, marginMatches: true,
    symbolConfigurationAvailable: true, newExposurePermitted: false, newExposureBlockReasons: ["기존 포지션이 있어 신규 진입은 차단됩니다."], observedAt: new Date().toISOString(), actualOrderExecutionVerified: false,
  },
  session: { id: "isolated-session", startedAt: "2026-12-04T12:00:00.000Z", authorizedBy: "isolated-user", executionState: "idle", lastExecutionMessage: null, accounting: null },
  source: "Binance authenticated read-only",
  message: "isolated fixture",
  riskSettings: { confirmed: true, liveAllowed: true, orderSizeMode: "FIXED_USDT", orderSize: 50, maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxDailyLossPct: -5, maxTotalLossPct: -10, maxLeverage: 2, takeProfitPct: 0.8, stopLossPct: 0.4, protectionRequired: true },
  account: {
    equity: 1000, walletBalance: 1000, availableBalance: 800, usdtAvailableBalance: 800, unrealizedPnl: 0, unit: "USDT", usdtWalletBalance: 1000, canTrade: true, positionMode: "one-way", multiAssetsMargin: false, bnbFeeBurn: true, openPositionCount: 1, openOrderCount: 2, openAlgoOrderCount: 1,
    positions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, entryPrice: 50000, markPrice: 50100, unrealizedPnl: 1, leverage: 2, marginType: "isolated", liquidationPrice: 30000, protection: "verified", arenaTracked: true }],
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Arena Live execution receipt", () => {
  it("shows exchange-confirmed partial-close quantity, price, and remaining exposure", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: accountPayload }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        ok: false,
        data: { result: { ok: false, message: "부분 종료 확인 · 잔량 0.006", execution: { symbol: "BTCUSDT", positionSide: "LONG", status: "PARTIALLY_FILLED", executedQuantity: 0.004, averagePrice: 50010, remainingQuantity: 0.006 } }, session: null },
      }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { ...accountPayload, account: { ...accountPayload.account, openPositionCount: 1, positions: [{ ...accountPayload.account.positions[0], quantity: 0.006 }] } } }) });
    vi.stubGlobal("fetch", fetchMock);

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "즉시 종료 · LONG" }));

    const receipt = await screen.findByTestId("arena-live-execution-receipt");
    expect(receipt.textContent).toContain("부분 체결 확인");
    expect(receipt.textContent).toContain("체결 수량 0.004");
    expect(receipt.textContent).toContain("평균 체결가 50,010");
    expect(receipt.textContent).toContain("잔여 수량 0.006");
    expect(receipt.getAttribute("data-live-confirmed")).toBe("close");
    expect(screen.getByTestId("arena-live-accounting-scope").textContent).toContain("계좌 전체 평가액·미실현 손익은 Arena 세션 손익에 합산하지 않습니다");
    await waitFor(() => expect(screen.getByLabelText("실제 보유 포지션").textContent).toContain("수량 0.006"));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/rextora/scalp-arena/live-account?readOnly=true&symbol=BTCUSDT");
  });

  it("marks an old account snapshot stale and blocks new exposure controls", async () => {
    const stale = structuredClone(accountPayload);
    stale.observedAt = new Date(Date.now() - 45_000).toISOString();
    stale.newExposurePermitted = true;
    stale.sessionStartPermitted = true;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: stale }) }));

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    expect((await screen.findByTestId("arena-live-account-freshness")).getAttribute("data-fresh")).toBe("false");
    expect((screen.getByRole("button", { name: "LONG 진입" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "SHORT 진입" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "즉시 종료 · LONG" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("blocks both entry controls on confirmed leverage mismatch while preserving authorized close", async () => {
    const mismatch = structuredClone(accountPayload);
    const reason = "레버리지 불일치: Arena 요청 2x · Binance 확인 20x. 심볼 설정을 확인하기 전까지 신규 진입을 차단합니다.";
    mismatch.newExposurePermitted = false;
    mismatch.newExposureBlockReasons = [reason];
    mismatch.configurationReadiness.exchangeLeverage = 20;
    mismatch.configurationReadiness.leverageMatches = false;
    mismatch.configurationReadiness.newExposurePermitted = false;
    mismatch.configurationReadiness.newExposureBlockReasons = [reason];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: mismatch }) }));

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    expect(await screen.findByTestId("arena-live-symbol-mismatch")).toBeTruthy();
    expect((screen.getByRole("button", { name: "LONG 진입" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "SHORT 진입" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "즉시 종료 · LONG" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("refreshes a stale read-only snapshot once and enables session approval only with current readiness and explicit confirmation", async () => {
    const stale = structuredClone(accountPayload);
    const fresh = structuredClone(accountPayload);
    for (const fixture of [stale, fresh]) {
      fixture.liveSessionAuthorized = false;
      fixture.liveExecutionReady = false;
      fixture.liveExecutionEnabled = false;
      fixture.newExposurePermitted = false;
      fixture.sessionStartPermitted = true;
      fixture.capabilityBlockReasons = ["신규 노출 전에 Live 세션을 명시적으로 시작해야 합니다."];
      fixture.account.openPositionCount = 0;
      fixture.account.openOrderCount = 0;
      fixture.account.openAlgoOrderCount = 0;
      fixture.account.positions = [];
    }
    stale.observedAt = new Date(Date.now() - 45_000).toISOString();
    fresh.observedAt = new Date().toISOString();

    let accountReads = 0;
    let sessionPosts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/rextora/scalp-arena/live-account")) {
        accountReads += 1;
        return { ok: true, json: async () => ({ data: accountReads === 1 ? stale : fresh }) };
      }
      if (url.includes("/api/rextora/scalp-arena/live-session") && init?.method === "POST") sessionPosts += 1;
      return { ok: true, json: async () => ({ ok: true, data: {} }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    await waitFor(() => expect(accountReads).toBeGreaterThanOrEqual(2));
    expect((await screen.findByTestId("arena-live-account-freshness")).getAttribute("data-fresh")).toBe("true");
    expect((screen.getByRole("button", { name: "명시적으로 승인하고 Live 세션 시작" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox", { name: /Binance Mainnet Live 세션 시작을 승인/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "실전 거래 확인 문구" }), { target: { value: "실전 거래 시작" } });
    expect((screen.getByRole("button", { name: "명시적으로 승인하고 Live 세션 시작" }) as HTMLButtonElement).disabled).toBe(false);
    expect(sessionPosts).toBe(0);
  });

  it("does not offer Arena close for an exchange position not tracked by this Arena session", async () => {
    const untrackedPayload = structuredClone(accountPayload);
    untrackedPayload.account.positions[0]!.arenaTracked = false;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: untrackedPayload }) }));

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    expect(await screen.findByText("Arena 세션 추적 대상이 아니므로 이 화면에서 종료할 수 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "즉시 종료 · LONG" })).toBeNull();
  });

  it("shows Live readiness blockers and routes the owner to existing settings when the account is unavailable", async () => {
    const unavailablePayload = structuredClone(accountPayload);
    unavailablePayload.status = "unavailable";
    unavailablePayload.capabilityBlockReasons = ["거래 설정에서 실전매매 허용을 켜야 합니다.", "위험 한도를 검토하고 확인해야 합니다."];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: unavailablePayload }) }));

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    expect(await screen.findByText("거래 설정에서 실전매매 허용을 켜야 합니다.")).toBeTruthy();
    expect(screen.getByText("위험 한도를 검토하고 확인해야 합니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "거래·위험 설정 확인 ↗" }).getAttribute("href")).toBe("/settings");
  });

  it("shows the verified BNB fee-burn flag and renders original asset commissions in Live accounting", async () => {
    const accounting = {
      fills: [{ symbol: "BTCUSDT", positionSide: "LONG", orderId: 11, tradeId: 12, executedAt: 1_700_000_000_000, quantity: 1, price: 100, realizedPnlUsdt: 2, commissionAmount: 0.00012, commissionAsset: "BNB", maker: false, commissionUsdt: 0.072, conversion: { source: "binance-spot-aggTrades", price: 600, tradeAt: 1_700_000_000_000 } }],
      funding: [], history: { tradesComplete: true, fundingComplete: true, withinExchangeRetention: true },
      grossRealizedPnlUsdt: 2, commissionUsdt: 0.072, fundingUsdt: 0, netPnlUsdt: 1.928,
      unresolvedCount: 0, unresolvedReasons: [], reconciledAt: "2026-12-04T12:01:00.000Z",
    };
    const withAccounting = { ...accountPayload, session: { ...accountPayload.session, accounting } };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: withAccounting }) }));

    render(<ArenaLiveAccountReadOnly onClose={() => undefined} />);

    expect((await screen.findByTestId("arena-bnb-fee-burn")).textContent).toContain("Binance API 확인: 사용");
    const disclosure = screen.getByTestId("arena-live-accounting-scope");
    fireEvent.click(disclosure.querySelector("summary")!);
    expect(disclosure.textContent).toContain("0.00012 BNB");
    expect(disclosure.textContent).toContain("0.072 USDT 환산");
    expect(disclosure.textContent).toContain("최종 순손익");
  });
});
