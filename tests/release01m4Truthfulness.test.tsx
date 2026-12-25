// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { assessArenaMarketFreshness } from "../src/lib/rextora/scalpArena/marketFreshness";
import { eligibilityChecks } from "../components/rextora/scalpArena/arenaEligibility";
import { ArenaV2RadialHUD } from "../components/rextora/scalpArenaV2/ArenaV2RadialHUD";
import { AlertPanel } from "../components/rextora/AlertPanel";
import { SettingsSystemStatusView } from "../components/rextora/settings/SettingsSystemStatusView";
import {
  getCandidateSnapshotMeta,
  invalidateCandidateCache,
  rankCandidates,
} from "../src/lib/rextora/aiRanker";
import { createArenaSession, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import {
  createSearchJob,
  getSearchJob,
  listSearchJobs,
  markSearchJobCancelled,
  markSearchJobRunning,
  requestCancelSearchJob,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  archiveResearchJob,
  isJobArchived,
  listArchivedResearchJobs,
  restoreArchivedResearchJob,
} from "../src/lib/rextora/strategySearch/jobArchive";
import { fetchSearchStatusFacts } from "../src/lib/rextora/agent/agentDataFetcher";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import type { AlertItem, TelegramAlertSettings } from "../src/lib/rextora/types";

const tempRoots: string[] = [];
const savedEnv = {
  REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
  REXTORA_STRATEGY_SEARCH_DIR: process.env.REXTORA_STRATEGY_SEARCH_DIR,
};

function makeTmp(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

const defaultAlertSettings: TelegramAlertSettings = {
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
  invalidateCandidateCache();
  invalidateJsonStoreCache();
  vi.unstubAllGlobals();
  if (savedEnv.REXTORA_DATA_DIR === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = savedEnv.REXTORA_DATA_DIR;
  if (savedEnv.REXTORA_STRATEGY_SEARCH_DIR === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
  else process.env.REXTORA_STRATEGY_SEARCH_DIR = savedEnv.REXTORA_STRATEGY_SEARCH_DIR;
  while (tempRoots.length) {
    const dir = tempRoots.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("RELEASE-01-M-4 data truthfulness regressions", () => {
  it("Phase 3: Arena never labels 14-day-old or stopped historical quotes as real-time", () => {
    const now = Date.UTC(2026, 11, 25, 12, 0, 0);
    const fourteenDaysAgo = now - 14 * 24 * 60 * 60 * 1000;

    const stopped14d = assessArenaMarketFreshness({
      updatedAt: fourteenDaysAgo,
      nowMs: now,
      connection: "live",
      mode: "live_paper",
      sessionActive: false,
    });
    expect(stopped14d.state).toBe("stopped");
    expect(stopped14d.isFresh).toBe(false);
    expect(stopped14d.isExecutionReady).toBe(false);
    expect(stopped14d.statusLabelKo).toContain("14일 전");

    const fresh = assessArenaMarketFreshness({
      updatedAt: now - 500,
      nowMs: now,
      connection: "live",
      mode: "live_paper",
      sessionActive: true,
    });
    expect(fresh.state).toBe("fresh");
    expect(fresh.isFresh).toBe(true);
    expect(fresh.isExecutionReady).toBe(true);

    const session = createArenaSession({
      ownerUserId: "m4-hud-owner",
      mode: "live_paper",
      now: fourteenDaysAgo,
      symbols: ["BTCUSDT"],
      practice: newPracticeContext("live_paper"),
    });
    session.status = "ended";
    const quote = {
      symbol: "BTCUSDT",
      price: 92000,
      changePct: 0.2,
      direction: "long" as const,
      preferenceLabel: "상승 우위",
      score: 0.62,
      connection: "live" as const,
      updatedAt: fourteenDaysAgo,
      reasonsMet: [],
      reasonsMissing: [],
    };
    session.quotes.BTCUSDT = quote;
    const checks = eligibilityChecks({
      quote,
      available: 1000,
      orderMargin: 100,
      hasPosition: false,
      entriesPaused: false,
      nowMs: now,
      sessionActive: false,
    });
    const dataCheck = checks.find((c) => c.id === "data");
    expect(dataCheck?.state).toBe("미충족");
    expect(dataCheck?.detail).not.toContain("실시간 공개 시세");

    const view = viewArena(session, now);
    render(<ArenaV2RadialHUD view={view} quote={quote} freshness={stopped14d} />);
    const hudText = screen.getByTestId("arena-v2-hud").textContent ?? "";
    expect(hudText).not.toContain("신선한 공개 시세");
    expect(hudText).toContain("과거 시세 · 중지");
    expect(hudText).toContain("과거 수신 KST");
  });

  it("Phase 4: WorkspaceOverview never hardcodes a live feed label before stream events arrive", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/dashboard/WorkspaceOverview.tsx"),
      "utf8",
    );
    expect(src).toContain("조회 캐시 · 실시간 대기");
    expect(src).toContain("캐시 조회 · 기준 ${stamp} · 실시간 연결 대기");
    expect(src).not.toContain("<span>실시간 거래소 피드</span>");
  });

  it("Phase 5 & 6: isolated BTCUSDT research job retrieval, archive, and restore preserve owner scope", async () => {
    const root = makeTmp("rextora-m4-search-");
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
    invalidateJsonStoreCache();

    const job = createSearchJob(
      {
        searchVersion: "1",
        strategyTemplateId: "template_search_base",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "binance-v1",
        seed: 7,
        generatorType: "local",
        maxIterations: 2,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1 }],
        evaluationWindows: [
          {
            id: "full",
            label: "full",
            fromOpenTime: Date.UTC(2026, 8, 1),
            toOpenTime: Date.UTC(2026, 8, 27),
          },
        ],
        passCriteria: { minTradeCount: null },
        costStress: { enabled: false, multipliers: [1] },
        jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
      },
      { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR, ownerUserId: "m4-owner" },
    );

    const storeOpts = { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR };
    markSearchJobRunning(job.id, storeOpts);
    requestCancelSearchJob(job.id, storeOpts);
    markSearchJobCancelled(job.id, storeOpts);
    const facts = await fetchSearchStatusFacts({ userId: "m4-owner", role: "operator" }, job.id);
    expect(facts.some((f) => f.labelKo === "전체 탐색 작업" && f.value.includes("1"))).toBe(true);
    expect(listSearchJobs({ rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR })).toHaveLength(1);

    // Archive and restore
    archiveResearchJob(job.id, "m4-isolated-archive-check", {
      rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    });
    expect(isJobArchived(job.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR })).toBe(true);
    const archived = listArchivedResearchJobs({
      rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    });
    expect(archived.map((j) => j.jobId)).toContain(job.id);

    restoreArchivedResearchJob(job.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
    expect(isJobArchived(job.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR })).toBe(false);
    expect(getSearchJob(job.id, { rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR })?.id).toBe(job.id);
  });

  it("Phase 7: AI candidate seed fallback reports null evaluatedAt instead of fabricating Date.now()", () => {
    invalidateCandidateCache();
    expect(getCandidateSnapshotMeta().isSeedFallback).toBe(true);
    expect(getCandidateSnapshotMeta().evaluatedAt).toBeNull();

    const list = rankCandidates(5, { force: true });
    expect(list.length).toBeGreaterThan(0);
    const meta = getCandidateSnapshotMeta();
    if (meta.isSeedFallback) {
      expect(meta.evaluatedAt).toBeNull();
      expect(meta.source).toBe("seed-fallback");
    } else {
      expect(meta.evaluatedAt).not.toBeNull();
      expect(meta.source).toBe("market-ranked");
    }
  });

  it("Phase 8: Notification center separates mock example rows from real operational alerts", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, data: { monitoring: null } }) }),
    );
    const mockOnly: AlertItem[] = [
      {
        id: "m-1",
        time: "2026-12-25 12:00",
        symbol: "BTCUSDT",
        content: "예시 모의 후보 알림",
        riskLevel: "낮음",
        status: "mock",
        serviceState: "mock",
      },
    ];
    render(
      <AlertPanel
        telegramStatus={{ configured: false, serviceState: "mock", message: "미설정" }}
        settings={defaultAlertSettings}
        alerts={mockOnly}
      />,
    );
    // Main operational table honestly shows empty state; example row stays preserved in dedicated section.
    expect(screen.getByTestId("alerts-empty-state").textContent).toBe("실제 알림 기록이 없습니다.");
    const exampleSection = screen.getByTestId("alerts-example-section");
    expect(exampleSection.textContent).toContain("예시 모의 후보 알림");
    expect(exampleSection.textContent).toContain("모의 예시 기록은 실제로 감지되거나 Telegram으로 전송된 알림이 아닙니다.");
  });

  it("Phase 9: System settings separates API checkedAt from bot heartbeat and clarifies private Binance status", () => {
    render(
      <SettingsSystemStatusView
        runtime={{
          mode: "PAPER",
          running: false,
          state: "idle",
          emergencyStopped: false,
          scanInProgress: false,
          lastScanDurationMs: null,
          marketSnapshotAgeMs: null,
          lastHeartbeat: null,
        } as Parameters<typeof SettingsSystemStatusView>[0]["runtime"]}
        checkedAt="2026-12-25T13:00:00.000Z"
        engines={[]}
        binance={{
          apiConnected: false,
          readPermission: "미확인",
          orderPermission: "차단",
          marketData: "정상",
          serverTpSlActive: false,
        } as Parameters<typeof SettingsSystemStatusView>[0]["binance"]}
        defaultMode="PAPER"
        liveTradingEnabled={false}
        allowLiveTrading={false}
        serverTpSlRequired={true}
        riskState="안전"
      />,
    );
    expect(screen.getByTestId("settings-system-heartbeat").textContent).toContain("미실행 · 하트비트 없음");
    expect(screen.getByTestId("settings-system-checked-at").textContent).not.toContain("미실행");
    expect(screen.getByTestId("settings-system-services").textContent).toContain(
      "공개 시세 조회 가능 여부와 별개로, API 키 미설정 시 거래소 계좌·주문 연결은 미확인(차단) 상태로 표시됩니다.",
    );
  });
});
