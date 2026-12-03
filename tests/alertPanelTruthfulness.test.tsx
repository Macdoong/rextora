// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { AlertPanel } from "../components/rextora/AlertPanel";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { getRecentAlerts } from "../src/lib/rextora/telegramAssistant";
import type { AlertItem, TelegramAlertSettings } from "../src/lib/rextora/types";
import type { AgentPaperStatus } from "../src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";

const roots: string[] = [];

const settings: TelegramAlertSettings = {
  entryCandidate: true,
  entry: true,
  exit: true,
  pnl: true,
  risk: true,
  dailyReport: true,
  topCandidateBriefing: true,
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  invalidateJsonStoreCache();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Alerts truthfulness", () => {
  function stubPaperMonitoring(monitoring: AgentPaperStatus | null) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, data: { monitoring } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("starts with no historical alerts instead of presenting seeded examples as activity", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-alerts-empty-"));
    roots.push(root);
    vi.stubEnv("REXTORA_DATA_DIR", root);
    invalidateJsonStoreCache();

    expect(getRecentAlerts()).toEqual([]);
    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "mock", message: "미설정" }}
        settings={settings}
        alerts={getRecentAlerts()}
      />,
    );
    expect(screen.getByText("실제 알림 기록이 없습니다.")).toBeTruthy();
  });

  it("labels mock history and display-only alert settings explicitly", () => {
    const alerts: AlertItem[] = [{
      id: "mock-alert",
      time: "2026-10-18 12:00",
      symbol: "BTCUSDT",
      content: "예시 후보 감지",
      riskLevel: "낮음",
      status: "mock",
      serviceState: "mock",
    }];

    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "mock", message: "테스트 전용" }}
        settings={settings}
        alerts={alerts}
      />,
    );

    expect(screen.getByText("현재 ON/OFF 값은 참고용 표시이며 이벤트 감지·실제 발송 규칙에 연결되지 않았습니다.")).toBeTruthy();
    expect(screen.getByText("모의 예시 기록은 실제로 감지되거나 Telegram으로 전송된 알림이 아닙니다.")).toBeTruthy();
    expect(screen.getByText("예시 · 모의 기록")).toBeTruthy();
  });

  it("shows the persisted real-send status without marking it as an example", () => {
    const sentAlert: AlertItem = {
      id: "sent-alert",
      time: "2026-10-18 12:30",
      symbol: "BTCUSDT",
      content: "확인된 위험 알림 전송",
      riskLevel: "중간",
      status: "전송됨",
      serviceState: "read-only",
    };

    render(
      <AlertPanel
        telegramStatus={{ configured: true, serviceState: "read-only", message: "연결 확인됨" }}
        settings={settings}
        alerts={[sentAlert]}
      />,
    );

    expect(screen.getByText("전송됨")).toBeTruthy();
    expect(screen.queryByText("예시 · 모의 기록")).toBeNull();
    expect(screen.queryByText("모의 예시 기록은 실제로 감지되거나 Telegram으로 전송된 알림이 아닙니다.")).toBeNull();
  });

  it("shows the actual owner-scoped Paper drawdown review signal without implying an automatic stop or delivery", async () => {
    const monitoring: AgentPaperStatus = {
      id: "paper_owned_fixture",
      status: "active",
      updatedAt: "2026-10-18T12:30:00.000Z",
      exchangeCalled: false,
      realizedPnlUsdt: 10,
      unrealizedPnlAvailable: true,
      unrealizedPnlUsdt: 0,
      openPositionCount: 0,
      tradeCount: 3,
      signalCount: 4,
      realizedMaxDrawdownPct: 12,
      realizedDrawdownTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      heartbeatAt: "2026-10-18T12:00:00.000Z",
      heartbeatFreshness: {
        state: "delayed",
        ageMs: 1_800_000,
        expectedIntervalMs: 15_000,
        delayedAfterMs: 45_000,
      },
      drawdownComparison: {
        baselineStatus: "verified",
        backtestMddPct: 5,
        differencePercentagePoints: 7,
        alertThresholdPercentagePoints: 5,
        alert: true,
        backtestFromDate: "2026-01-01",
        backtestToDate: "2026-06-01",
      },
    };
    const fetchMock = stubPaperMonitoring(monitoring);

    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "read-only", message: "연결 정보" }}
        settings={settings}
        alerts={[]}
      />,
    );

    await waitFor(() => expect(screen.getByText(/Paper MDD가 연결 Backtest보다 \+7\.00%p 높습니다/)).toBeTruthy());
    expect(screen.getByText("Paper 실행 확인이 지연되었습니다. 세션 상태를 확인하세요.")).toBeTruthy();
    expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
    expect(screen.getByText("저장된 Paper 기록에 기반한 검토 신호이며, 자동 중지 또는 Telegram 발송을 의미하지 않습니다.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/rextora/paper/session?active=1", expect.objectContaining({ cache: "no-store" }));
  });

  it("does not present missing Paper state as a detected alert", async () => {
    stubPaperMonitoring(null);
    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "read-only", message: "연결 정보" }}
        settings={settings}
        alerts={[]}
      />,
    );
    expect(await screen.findByText("현재 확인 가능한 활성 Paper 세션이 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refreshes persisted Paper monitoring so a later drawdown warning is not left stale", async () => {
    vi.useFakeTimers();
    const monitoring: AgentPaperStatus = {
      id: "paper_poll_fixture",
      status: "active",
      updatedAt: "2026-10-18T12:30:00.000Z",
      exchangeCalled: false,
      realizedPnlUsdt: 0,
      unrealizedPnlAvailable: true,
      unrealizedPnlUsdt: 0,
      openPositionCount: 0,
      tradeCount: 3,
      signalCount: 4,
      realizedMaxDrawdownPct: 0,
      realizedDrawdownTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      heartbeatAt: "2026-10-18T12:30:00.000Z",
      heartbeatFreshness: { state: "fresh", ageMs: 0, expectedIntervalMs: 15_000, delayedAfterMs: 45_000 },
      drawdownComparison: {
        baselineStatus: "verified",
        backtestMddPct: 5,
        differencePercentagePoints: 0,
        alertThresholdPercentagePoints: 5,
        alert: false,
        backtestFromDate: "2026-01-01",
        backtestToDate: "2026-06-01",
      },
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, data: { monitoring } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        ok: true,
        data: { monitoring: {
          ...monitoring,
          drawdownComparison: { ...monitoring.drawdownComparison!, differencePercentagePoints: 6, alert: true },
        } },
      }) });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "read-only", message: "연결 정보" }}
        settings={settings}
        alerts={[]}
      />,
    );

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText(/편차는 0\.00%p입니다/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(screen.getByText(/Paper MDD가 연결 Backtest보다 \+6\.00%p 높습니다/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("warns when executor heartbeat is fresh but open-position market marks are unavailable", async () => {
    stubPaperMonitoring({
      id: "paper_stale_market_fixture",
      status: "active",
      updatedAt: "2026-10-18T12:30:00.000Z",
      exchangeCalled: false,
      realizedPnlUsdt: 0,
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "market_data_unavailable",
      openPositionCount: 1,
      tradeCount: 1,
      signalCount: 1,
      evaluationCount: 1,
      rejectedEvaluationCount: 0,
      evaluationTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      realizedMaxDrawdownPct: 0,
      realizedDrawdownTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      heartbeatAt: "2026-10-18T12:30:00.000Z",
      heartbeatFreshness: { state: "fresh", ageMs: 0, expectedIntervalMs: 15_000, delayedAfterMs: 45_000 },
      drawdownComparison: {
        baselineStatus: "verified",
        backtestMddPct: 5,
        differencePercentagePoints: 0,
        alertThresholdPercentagePoints: 5,
        alert: false,
        backtestFromDate: "2026-01-01",
        backtestToDate: "2026-06-01",
      },
    });

    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "read-only", message: "연결 정보" }}
        settings={settings}
        alerts={[]}
      />,
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "포지션의 최신 시세를 확인할 수 없어 미실현 손익을 표시하지 않습니다.",
    );
    expect(screen.queryByText("Paper 실행 확인이 정상 범위입니다.")).toBeNull();
  });

  it("does not report normal monitoring when position count is unavailable", async () => {
    stubPaperMonitoring({
      id: "paper_missing_positions_fixture",
      status: "active",
      updatedAt: "2026-10-18T12:30:00.000Z",
      exchangeCalled: false,
      realizedPnlUsdt: 0,
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "position_data_unavailable",
      openPositionCount: null,
      tradeCount: 0,
      signalCount: 0,
      evaluationCount: 0,
      rejectedEvaluationCount: 0,
      evaluationTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      realizedMaxDrawdownPct: 0,
      realizedDrawdownTrackingStartedAt: "2026-10-18T12:00:00.000Z",
      heartbeatAt: "2026-10-18T12:30:00.000Z",
      heartbeatFreshness: { state: "fresh", ageMs: 0, expectedIntervalMs: 15_000, delayedAfterMs: 45_000 },
      drawdownComparison: {
        baselineStatus: "verified",
        backtestMddPct: 5,
        differencePercentagePoints: 0,
        alertThresholdPercentagePoints: 5,
        alert: false,
        backtestFromDate: "2026-01-01",
        backtestToDate: "2026-06-01",
      },
    });

    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "read-only", message: "연결 정보" }}
        settings={settings}
        alerts={[]}
      />,
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "포지션 자료를 확인할 수 없어 미실현 손익 상태를 확인하지 못했습니다.",
    );
    expect(screen.queryByText("Paper 실행 확인이 정상 범위입니다.")).toBeNull();
  });
});
