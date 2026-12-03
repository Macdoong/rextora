"use client";

import type { ReactNode } from "react";
import type { ArenaEffectSettings } from "@/components/rextora/scalpArena/arenaEffects";
import { ArenaPreferencesView } from "@/components/rextora/scalpArena/ArenaPreferencesView";
import { ArenaTradeSettings } from "@/components/rextora/scalpArena/ArenaTradeSettings";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";

export function ArenaV2Settings({
  session,
  settingsTab,
  effects,
  onSettingsTab,
  onConfigure,
  onSaveEffects,
  busy,
  practiceSelection,
}: {
  session: ArenaView["session"];
  settingsTab: "trading" | "environment";
  effects: ArenaEffectSettings;
  onSettingsTab: (tab: "trading" | "environment") => void;
  onConfigure: (body: Record<string, unknown>) => void;
  onSaveEffects: (settings: ArenaEffectSettings) => void;
  busy: boolean;
  practiceSelection: ReactNode;
}) {
  return (
    <section className="arena-v2-secondary" aria-labelledby="v2-settings-title" data-testid="arena-v2-settings">
      <header className="v2-page-heading">
        <div><span className="v2-eyebrow">환경과 위험 설정</span><h1 id="v2-settings-title">세션 설정</h1><p>기존 Arena 설정과 브라우저 효과 설정을 사용합니다. 거래 계산과 보호 규칙은 바뀌지 않습니다.</p></div>
        <span className="v2-settings-state">{session.status === "running" ? "세션 진행 중" : session.status === "ended" ? "세션 종료" : "세션 대기"}</span>
      </header>
      <div className="v2-settings-tabs" role="tablist" aria-label="설정 분류">
        <button role="tab" type="button" aria-selected={settingsTab === "trading"} onClick={() => onSettingsTab("trading")}>매매 · 위험 한도</button>
        <button role="tab" type="button" aria-selected={settingsTab === "environment"} onClick={() => onSettingsTab("environment")}>화면 · 효과</button>
      </div>
      <div className="v2-settings-content" role="tabpanel">
        {settingsTab === "trading" ? <>
          {practiceSelection}
          <div className="v2-settings-caution"><strong>기존 모의 엔진 설정</strong><span>저장한 변경은 다음 진입부터 적용됩니다. 이미 열린 포지션의 가격·보호 설정은 바뀌지 않습니다.</span></div>
          <ArenaTradeSettings session={session} openToken={0} onConfigure={onConfigure} />
          {busy ? <p role="status" className="v2-action-message">설정을 저장하고 있습니다…</p> : null}
        </> : <ArenaPreferencesView effects={effects} onSaveEffects={onSaveEffects} />}
      </div>
    </section>
  );
}
