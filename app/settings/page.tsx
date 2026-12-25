"use client";

import { useEffect, useState } from "react";
import { LifecycleSettingsShell } from "@/components/rextora/settings/LifecycleSettingsShell";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { V3Card } from "@/components/rextora/v3/V3Card";
import { Button } from "@/components/ui/primitives";
import "./exchange-section.css";

type SettingsBootstrapPayload = {
  apiConfigured: {
    binanceApiKey: boolean;
    binanceApiSecret: boolean;
    telegramToken: boolean;
    telegramChatId: boolean;
  };
  liveGateFacts: {
    futuresPermission: string;
    orderPermission: string;
    liveAllowed: boolean;
  };
  exchangeFacts: {
    testnetEnv: boolean;
    serviceState: string;
    realOrderEngineConnected: boolean;
  };
  telegramConfigured: boolean;
  telegramServiceState: string;
  telegramEnabled: boolean;
  defaultMode: string;
  liveAllowed: boolean;
  liveTradingEnabled: boolean;
  allowLiveTradingFlag: boolean;
  serverTpSlRequired: boolean;
  risk: unknown;
};

const SAFE_SHELL_DEFAULT: SettingsBootstrapPayload = {
  apiConfigured: {
    binanceApiKey: false,
    binanceApiSecret: false,
    telegramToken: false,
    telegramChatId: false,
  },
  liveGateFacts: {
    futuresPermission: "조회 중",
    orderPermission: "차단",
    liveAllowed: false,
  },
  exchangeFacts: {
    testnetEnv: true,
    serviceState: "조회 중",
    realOrderEngineConnected: false,
  },
  telegramConfigured: false,
  telegramServiceState: "조회 중",
  telegramEnabled: false,
  defaultMode: "PAPER",
  liveAllowed: false,
  liveTradingEnabled: false,
  allowLiveTradingFlag: false,
  serverTpSlRequired: true,
  risk: null,
};

export default function SettingsPage() {
  const { user } = useAuth();
  const userScope = user?.userId ?? null;
  const [scopedPayload, setScopedPayload] = useState<{
    scope: string | null;
    data: SettingsBootstrapPayload;
  }>({ scope: null, data: SAFE_SHELL_DEFAULT });
  const [errorState, setErrorState] = useState<{
    scope: string | null;
    message: string;
  } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!userScope) return;
    const controller = new AbortController();
    let active = true;
    fetch("/api/rextora/settings/bootstrap", {
      cache: "no-store",
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        const json = (await response.json()) as {
          ok?: boolean;
          data?: SettingsBootstrapPayload;
          error?: string;
        };
        if (!response.ok || json.ok === false || !json.data) {
          throw new Error(json.error || `설정 상태 조회 실패 (${response.status})`);
        }
        if (!active) return;
        setErrorState(null);
        setScopedPayload({ scope: userScope, data: json.data });
      })
      .catch((error) => {
        if (controller.signal.aborted || !active) return;
        setErrorState({
          scope: userScope,
          message:
            error instanceof Error
              ? error.message
              : "설정 및 위험 상태를 불러오지 못했습니다.",
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [userScope, refreshKey]);

  const payload =
    scopedPayload.scope === userScope && userScope !== null
      ? scopedPayload.data
      : SAFE_SHELL_DEFAULT;
  const errorMessage =
    errorState && errorState.scope === userScope ? errorState.message : null;
  const accountFactsReady = userScope !== null && scopedPayload.scope === userScope;

  return (
    <div className="rextora-page v3 v3-settings" data-testid="settings-page">
      <div className="v3-st-pagehead">
        <header>
          <h1 className="rextora-page-title">시스템 설정</h1>
          <p>구역을 선택해 환경과 운영 설정을 관리하세요. 비밀값은 환경변수로만 관리합니다.</p>
        </header>
        <p className="v3-st-asof">구역별 저장</p>
      </div>
      {!accountFactsReady && !errorMessage && <p className="v3-st-note" role="status">
        계정 상태 조회 중 · 아직 연결 및 실전 허용 여부를 확인하지 못했습니다.
      </p>}
      {errorMessage ? (
        <div
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-sm text-rose-200"
          role="alert"
        >
          <span>{errorMessage}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setRefreshKey((n) => n + 1)}
          >
            다시 불러오기
          </Button>
        </div>
      ) : null}
      <LifecycleSettingsShell
        bootstrapLoading={!accountFactsReady && !errorMessage}
        apiConfigured={payload.apiConfigured}
        liveGateFacts={payload.liveGateFacts}
        exchangeFacts={payload.exchangeFacts}
        telegramConfigured={payload.telegramConfigured}
        telegramServiceState={payload.telegramServiceState}
        telegramEnabled={payload.telegramEnabled}
        defaultMode={payload.defaultMode}
        liveAllowed={payload.liveAllowed}
        liveTradingEnabled={payload.liveTradingEnabled}
        allowLiveTradingFlag={payload.allowLiveTradingFlag}
        serverTpSlRequired={payload.serverTpSlRequired}
        risk={payload.risk}
      />
      <V3Card title="안전 안내">
        <p className="v3-st-note">
          Rextora는 투자 조언이 아니며, 모든 자본 결정에 대한 책임은 사용자
          본인에게 있습니다. 현재 검증 모드에서는 실제 주문이 전송되지
          않습니다.
        </p>
      </V3Card>
    </div>
  );
}
