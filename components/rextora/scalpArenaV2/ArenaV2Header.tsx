"use client";

import Image from "next/image";
import Link from "next/link";
import type { WatchQuote, ArenaMode } from "@/src/lib/rextora/scalpArena/types";
import { ARENA_SOURCE_LABELS } from "@/src/lib/rextora/scalpArena/practice";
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
  dataSource,
  gameplayLabel,
  canSwitchMode,
  onMode,
  onOpenSettings,
}: {
  page: ArenaV2Page;
  onPage: (page: ArenaV2Page) => void;
  mode: ArenaMode;
  quote?: WatchQuote;
  dataSource: string;
  gameplayLabel: string;
  canSwitchMode: boolean;
  onMode: (mode: ArenaMode) => void;
  onOpenSettings: () => void;
}) {
  const connection = quote?.connection ?? "error";
  const status = connection === "live" ? "공개 시세 연결" : connection === "virtual" ? "가상 시세" : connection === "stale" ? "갱신 지연" : connection === "error" ? "연결 확인 필요" : "시세 대기";
  const nextMode: ArenaMode = mode === "virtual" ? "live_paper" : "virtual";
  return (
    <header className="arena-v2-header" data-testid="arena-v2-header">
      <Link className="arena-v2-brand" href="/scalp-arena" aria-label="Rextora Arena 홈">
        <span className="arena-v2-brand-art"><Image src="/arena-assets/arena-crystal-r.webp" width={512} height={512} alt="" unoptimized priority /></span>
        <span className="arena-v2-brand-copy"><strong>REXTORA <em>ARENA</em></strong><small>SIMULATION STUDIO</small></span>
      </Link>
      <nav className="arena-v2-primary-nav" aria-label="Arena 화면">
        {NAV.map((item) => <button key={item.id} type="button" className={page === item.id ? "is-active" : ""} aria-current={page === item.id ? "page" : undefined} onClick={() => onPage(item.id)}>{item.label}</button>)}
      </nav>
      <div className="arena-v2-header-actions">
        <button className="v2-mode-chip" type="button" disabled={!canSwitchMode} title={status} aria-label={`현재 ${ARENA_SOURCE_LABELS[mode]} · ${gameplayLabel}. ${canSwitchMode ? "다른 시세 출처로 전환" : "열린 포지션 또는 처리 중인 요청이 있어 전환할 수 없습니다"}`} onClick={() => onMode(nextMode)}>
          <span className={`v2-status-light ${connection}`} />
          <span><strong>{ARENA_SOURCE_LABELS[mode]}</strong><small>{gameplayLabel}</small></span>
          <i aria-hidden="true">⌄</i>
        </button>
        <button className="arena-v2-settings-shortcut" type="button" onClick={onOpenSettings} aria-label="매매 설정 바로 열기">설정</button>
        <span className="arena-v2-source-tip" title={dataSource}>주문 없음</span>
        <Link className="arena-v2-return" href="/dashboard"><span aria-hidden="true">←</span><span>운영센터로 돌아가기</span></Link>
      </div>
    </header>
  );
}
