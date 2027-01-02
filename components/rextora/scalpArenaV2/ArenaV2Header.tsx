"use client";

import Image from "next/image";
import Link from "next/link";
import type { WatchQuote, ArenaMode } from "@/src/lib/rextora/scalpArena/types";
import type { ArenaMarketFreshnessAssessment } from "@/src/lib/rextora/scalpArena/marketFreshness";
import type { ArenaV2Page } from "./ArenaV2SecondaryViews";

const NAV: Array<{ id: ArenaV2Page; label: string }> = [
  { id: "trade", label: "매매" },
  { id: "journal", label: "거래 기록" },
  { id: "analytics", label: "성과 분석" },
  { id: "sessions", label: "세션" },
  { id: "settings", label: "설정" },
];

export function ArenaV2Header({
  page,
  onPage,
  mode,
  quote,
  freshness,
  dataSource,
  publicVirtual = false,
  gameplayLabel,
  sessionState,
  sessionActionLabel,
  sessionActionPending,
  sessionActionDisabled,
  onSessionAction,
  canSwitchMode,
  onMode,
  onOpenSettings,
  onOpenLiveAccount,
  presentationPreference,
  menuOpen,
  onOpenMenu,
}: {
  page: ArenaV2Page;
  onPage: (page: ArenaV2Page) => void;
  mode: ArenaMode;
  quote?: WatchQuote;
  freshness?: ArenaMarketFreshnessAssessment;
  dataSource: string;
  publicVirtual?: boolean;
  gameplayLabel: string;
  sessionState: string;
  sessionActionLabel: "세션 시작" | "세션 종료";
  sessionActionPending: boolean;
  sessionActionDisabled: boolean;
  onSessionAction: () => void;
  canSwitchMode: boolean;
  onMode: (mode: ArenaMode) => void;
  onOpenSettings: () => void;
  onOpenLiveAccount: () => void;
  presentationPreference: "standard" | "focus";
  menuOpen: boolean;
  onOpenMenu: () => void;
}) {
  const connection = freshness?.connectionTone ?? quote?.connection ?? "error";
  const status = freshness?.statusLabelKo ?? (connection === "live" ? "공개 시세 연결" : connection === "virtual" ? "가상 시세" : connection === "stale" ? "갱신 지연" : connection === "error" ? "연결 확인 필요" : "시세 대기");
  const nextMode: ArenaMode = mode === "virtual" ? "live_paper" : "virtual";
  const modeLabel = publicVirtual ? "가상 자금" : "모의매매";
  const modeDescription = publicVirtual ? "Binance 공개 시세 · 가상 자금 · 거래소 주문 없음" : mode === "live_paper"
    ? "Binance 공개 시세 기반 Paper · 별도 Live 세션은 명시적 승인 후 사용"
    : "기존 합성 기록 경로 · 새 합성 세션은 격리 내부 시험에서만 허용";
  return (
    <header className="arena-v2-header" data-testid="arena-v2-header">
      <Link className="arena-v2-brand" href="/scalp-arena" prefetch={true} aria-label="Rextora Arena 홈">
        <span className="arena-v2-brand-art"><Image src="/arena-assets/arena-crystal-r.webp" width={512} height={512} alt="" unoptimized priority /></span>
        <span className="arena-v2-brand-copy"><strong>REXTORA <em>ARENA</em></strong><small>SIMULATION STUDIO</small></span>
      </Link>
      <nav className="arena-v2-primary-nav" aria-label="Arena 화면">
        {NAV.map((item) => <button key={item.id} type="button" className={page === item.id ? "is-active" : ""} aria-current={page === item.id ? "page" : undefined} onClick={() => onPage(item.id)}>{item.label}</button>)}
      </nav>
      <div className="arena-v2-header-actions">
        <button className="v2-live-account-trigger" type="button" onClick={onOpenLiveAccount}>Live Trading</button>
        <button className="v2-mode-chip" type="button" disabled={!canSwitchMode} title={`${status} · ${modeDescription}`} aria-label={`${sessionState} · ${modeLabel} · ${gameplayLabel}. ${modeDescription}${canSwitchMode ? " 거래 모드 전환" : ""}`} onClick={() => onMode(nextMode)}>
          <span className={`v2-status-light ${connection}`} />
          <span data-testid="arena-active-modes"><small>{sessionState}</small><strong>{modeLabel} · {gameplayLabel}</strong><small>{publicVirtual ? "Binance 공개 시세 · 가상 자금" : mode === "live_paper" ? (freshness?.isFresh ? "바이낸스 공개 시세 · 모의 자금" : freshness?.state === "stopped" ? "중지됨 · 과거 시세 기록" : freshness?.state === "stale" ? "시세 정체 · 진입 차단" : "공개 시세 연결 대기 · 모의 자금") : "기존 가상 시세 · 모의 자금"}</small></span>
          {canSwitchMode ? <i aria-hidden="true">⌄</i> : null}
        </button>
        <button
          type="button"
          className="arena-v2-session-control"
          data-testid="arena-v2-session-control"
          disabled={sessionActionDisabled || sessionActionPending}
          aria-busy={sessionActionPending}
          onClick={onSessionAction}
          title={sessionActionDisabled ? "현재 모드에서는 세션을 시작할 수 없습니다." : undefined}
        >
          {sessionActionPending ? "처리 중…" : sessionActionLabel}
        </button>
        <button className="arena-v2-settings-shortcut" type="button" onClick={onOpenSettings} aria-label="매매 설정 바로 열기">설정</button>
        {presentationPreference === "focus" ? <button className="arena-v2-focus-menu-trigger" type="button" aria-haspopup="dialog" aria-expanded={menuOpen} aria-label="집중 매매 메뉴 열기" onClick={onOpenMenu}><span aria-hidden="true">☰</span></button> : null}
        <span className="arena-v2-source-tip" title={dataSource}>주문 없음</span>
        <Link className="arena-v2-return" href="/dashboard" prefetch={true}><span aria-hidden="true">←</span><span>운영센터로 돌아가기</span></Link>
      </div>
    </header>
  );
}
