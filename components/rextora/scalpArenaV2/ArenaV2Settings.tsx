"use client";

import { useState, type ReactNode } from "react";
import type { ArenaEffectSettings } from "@/components/rextora/scalpArena/arenaEffects";
import { ArenaPreferencesView } from "@/components/rextora/scalpArena/ArenaPreferencesView";
import { ArenaTradeSettings } from "@/components/rextora/scalpArena/ArenaTradeSettings";
import { ArenaLiveTradingSettings } from "./ArenaLiveTradingSettings";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaMode } from "@/src/lib/rextora/scalpArena/types";
import type { ArenaSettingsRecord } from "@/src/lib/rextora/scalpArena/arenaSettings";

export function ArenaV2Settings({
  session,
  mode,
  savedSettings,
  settingsTab,
  effects,
  onSettingsTab,
  onConfigure,
  onSaveDefaults,
  onSaveEffects,
  onOpenSymbolManager,
  busy,
  practiceSelection,
}: {
  session: ArenaView["session"] | null;
  mode: ArenaMode;
  savedSettings: ArenaSettingsRecord;
  settingsTab: "trading" | "environment";
  effects: ArenaEffectSettings;
  onSettingsTab: (tab: "trading" | "environment") => void;
  onConfigure: (body: Record<string, unknown>) => Promise<unknown>;
  onSaveDefaults: (body: Record<string, unknown>) => Promise<unknown>;
  onSaveEffects: (settings: ArenaEffectSettings) => void;
  onOpenSymbolManager: () => void;
  busy: boolean;
  practiceSelection: ReactNode;
}) {
  const [effectDraft, setEffectDraft] = useState<ArenaEffectSettings>();
  const [effectStatus, setEffectStatus] = useState<{ text: string; failed?: boolean }>();
  const [feeStatus, setFeeStatus] = useState<{ text: string; failed?: boolean }>();
  const saveEffects = (next: ArenaEffectSettings) => {
    try {
      onSaveEffects(next);
      setEffectDraft(undefined);
      setEffectStatus({ text: "저장 완료 · 이 브라우저의 화면에 적용" });
    } catch (error) {
      setEffectDraft(next);
      setEffectStatus({ text: `저장 실패 · ${error instanceof Error ? error.message : String(error)}`, failed: true });
    }
  };
  return (
    <section className="arena-v2-secondary" aria-labelledby="v2-settings-title" data-testid="arena-v2-settings">
      <header className="v2-page-heading">
        <div><span className="v2-eyebrow">환경과 위험 설정</span><h1 id="v2-settings-title">세션 설정</h1><p>기존 Arena 설정과 브라우저 효과 설정을 사용합니다. 거래 계산과 보호 규칙은 바뀌지 않습니다.</p></div>
        <span className="v2-settings-state">{!session ? "세션 대기" : session.status === "running" ? "세션 진행 중" : "세션 종료"}</span>
      </header>
      <div className="v2-settings-tabs" role="tablist" aria-label="설정 분류">
        <button role="tab" type="button" aria-selected={settingsTab === "trading"} onClick={() => onSettingsTab("trading")}>매매 · 위험 한도</button>
        <button role="tab" type="button" aria-selected={settingsTab === "environment"} onClick={() => onSettingsTab("environment")}>화면 · 효과</button>
      </div>
      <div className="v2-settings-content" role="tabpanel">
        {settingsTab === "trading" ? <>
          {practiceSelection}
          <div className="v2-settings-caution"><strong>기존 모의 엔진 설정</strong><span>저장한 변경은 다음 진입부터 적용됩니다. 이미 열린 포지션의 가격·보호 설정은 바뀌지 않습니다.</span></div>
          {session?.mode === "live_paper" && session.status === "running" ? <section className="v2-settings-caution" aria-label="Paper 수수료 가정">
            <strong>Paper 거래 수수료 가정</strong>
            <span>{session.fee.label} · 기준 요율 {(session.fee.rate * 100).toFixed(4)}%</span>
            <button type="button" disabled={busy || session.positions.length > 0 || (session.pendingPaperOrders?.length ?? 0) > 0} onClick={async () => {
              try {
                const result = await onConfigure({ action: "apply-paper-fee-assumption" });
                if (result === false) throw new Error("Binance 현재 수수료율을 적용하지 못했습니다.");
                setFeeStatus({ text: "읽기 전용 계정 상태를 새 Paper 체결의 모의 수수료 가정으로 저장했습니다. 실제 수수료 청구나 BNB 차감은 없습니다." });
              } catch (error) {
                setFeeStatus({ text: error instanceof Error ? error.message : "수수료율을 조회하지 못했습니다.", failed: true });
              }
            }}>Binance 현재 테이커율을 Paper 가정으로 적용</button>
            <span>{session.fee.bnbDiscount?.status === "eligible"
              ? "Binance USDⓈ-M 안내의 10% 할인율을 모의 BNB 잔액이 해당 체결의 수수료를 감당할 때만 한 번 적용합니다. 가상 잔액이 부족해지면 이후 체결은 기준 요율을 사용합니다."
              : session.fee.bnbDiscount?.status === "insufficient-balance"
                ? "BNB 할인 설정은 켜져 있지만 확인된 가용 BNB가 없어 기준 요율을 사용합니다."
                : session.fee.bnbDiscount?.status === "disabled"
                  ? "BNB 할인이 꺼진 것으로 확인되어 기준 요율을 사용합니다."
                  : "계정 수수료 정보를 확인할 수 없어 기존 Paper 기본 가정을 유지합니다."} 모든 요율과 할인은 Paper 모의값이며 실제 BNB는 청구되지 않습니다. 기존 거래 기록은 변경하지 않습니다.</span>
            {feeStatus ? <span role={feeStatus.failed ? "alert" : "status"}>{feeStatus.text}</span> : null}
          </section> : null}
          {session?.status === "running" ? <>
            <section className="v2-settings-caution"><strong>현재 세션의 유효 설정</strong><span>저장한 값은 이 세션에서 다음 진입부터 적용됩니다. 열린 포지션의 설정은 바꾸지 않습니다.</span></section>
            <ArenaTradeSettings key={`${session.id}-active`} session={session} openToken={0} onConfigure={onConfigure} />
            <section className="v2-settings-caution"><strong>다음 Paper 세션 기본값</strong><span>현재 세션 기록과 분리해 새 세션에 사용할 기본값을 저장합니다.</span></section>
          </> : null}
          <ArenaTradeSettings
            key={`${mode}-defaults`}
            session={null}
            configurationMode={mode}
            initialConfiguration={savedSettings.defaults[mode]}
            expectedSettingsRevision={savedSettings.revision}
            scope="defaults"
            openToken={savedSettings.revision}
            onConfigure={onSaveDefaults}
          />
          <ArenaLiveTradingSettings />
        </> : <>
          <section className="v2-settings-caution" aria-label="시장 감시 설정">
            <strong>시장 감시 종목</strong>
            <span>{session ? `${session.symbols.length}개 종목 · 선택된 ${session.selectedSymbol} · 종목 추가/제거는 현재 Paper 세션에 적용됩니다.` : "세션을 시작한 뒤 기존 종목 관리 화면을 사용하세요."}</span>
            <button type="button" className="v2-button" disabled={!session || busy} onClick={onOpenSymbolManager}>감시 종목 관리</button>
          </section>
          <ArenaPreferencesView effects={effectDraft ?? effects} onSaveEffects={saveEffects} />
          {effectStatus ? <p role={effectStatus.failed ? "alert" : "status"}>{effectStatus.text}</p> : null}
          {effectDraft ? <button type="button" disabled={busy} onClick={() => saveEffects(effectDraft)}>저장 다시 시도</button> : null}
        </>}
      </div>
    </section>
  );
}
