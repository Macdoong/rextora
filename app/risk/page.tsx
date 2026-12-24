"use client";

import { useEffect, useState } from "react";
import { useSetOperatorPageContext } from "@/components/rextora/shell/OperatorPageContext";
import { RiskOperatorWorkbench } from "@/components/rextora/risk/RiskOperatorWorkbench";
import type { UnifiedRiskView } from "@/src/lib/rextora/metrics/types";
import {
  liveGateLiveStatusLabel,
  liveGateRealOrderLabel,
} from "@/src/lib/rextora/live/liveGateOperatorPresentation";
import { riskOperatorStatePresentation } from "@/src/lib/rextora/risk/riskOperatorPresentation";
import "./risk-workbench.css";

export default function RiskOperatorPage() {
  const [riskView, setRiskView] = useState<UnifiedRiskView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [flags, setFlags] = useState({
    liveTradingEnabled: false,
    allowLiveTrading: false,
  });
  const [emergencyStopActive, setEmergencyStopActive] = useState(false);
  const [requestError, setRequestError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function readRiskSource(url: string) {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      const result = await response.json();
      if (!response.ok || result.ok === false || !result.data) {
        throw new Error("Risk source unavailable");
      }
      return result;
    }
      void Promise.all([
        readRiskSource("/api/rextora/bot/status"),
        readRiskSource("/api/rextora/settings"),
        readRiskSource("/api/rextora/live/readiness"),
      ])
        .then(([bot, settingsRes, ready]) => {
          if (controller.signal.aborted) return;
          setRiskView(bot.data?.riskView ?? null);
          const trading = settingsRes.data?.settings?.trading as
            | { liveTradingEnabled?: boolean; allowLiveTrading?: boolean }
            | undefined;
          setFlags({
            liveTradingEnabled: trading?.liveTradingEnabled === true,
            allowLiveTrading: trading?.allowLiveTrading === true,
          });
          const emergency = (
            ready.data?.checklist as
              | Array<{ id: string; status: string }>
              | undefined
          )?.find((item) => item.id === "emergency_status");
          setEmergencyStopActive(emergency?.status === "blocked");
          setLoaded(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) setRequestError(true);
        });
    return () => controller.abort();
  }, [refreshKey]);

  const liveStatus = liveGateLiveStatusLabel(flags);
  const realOrderStatus = liveGateRealOrderLabel(flags);
  const riskState = riskOperatorStatePresentation({
    riskState: riskView?.riskState ?? null,
    emergencyStopActive,
    limitBreached: Boolean(riskView?.limitBreached),
  });

  useSetOperatorPageContext({
    source: "live_gate",
    strategyId: null,
    runId: null,
    paperSessionId: null,
    symbol: null,
    timeframe: null,
    readinessLabel: loaded ? riskState.labelKo : "위험 상태 미확인",
  });

  return (
    <div className="rextora-page v3 v3-risk" data-testid="risk-operator-page">
      {!loaded ? (
        <section className="studio-panel">
          <h1 className="rextora-page-title">위험 관리</h1>
          {requestError ? (
            <div className="studio-row" role="alert">
              <p>위험 한도와 실전 허용 상태를 확인하지 못했습니다.</p>
              <div className="studio-actions">
                <button type="button" onClick={() => {
                  setRequestError(false);
                  setRefreshKey((key) => key + 1);
                }}>다시 조회</button>
              </div>
            </div>
          ) : <p role="status">위험 한도와 계정 상태를 확인하고 있습니다.</p>}
        </section>
      ) : <RiskOperatorWorkbench
        loaded={loaded}
        riskView={riskView}
        riskState={riskState}
        liveStatus={liveStatus}
        realOrderStatus={realOrderStatus}
        emergencyStopActive={emergencyStopActive}
        approvalLabel="위험 페이지 · 승인 변경 없음"
        modeLabel="검증 모드"
        onRefresh={() => {
          setLoaded(false);
          setRequestError(false);
          setRefreshKey((key) => key + 1);
        }}
      />}
    </div>
  );
}
