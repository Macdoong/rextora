"use client";

import { useState, type ReactNode } from "react";
import { ArenaAnalyticsView } from "@/components/rextora/scalpArena/ArenaAnalyticsView";
import { ArenaJournalView } from "@/components/rextora/scalpArena/ArenaJournalView";
import { ArenaSessionResult } from "@/components/rextora/scalpArena/ArenaSessionResult";
import { ArenaArtwork } from "@/components/rextora/scalpArena/ArenaArtwork";
import type { ArenaGrade } from "@/src/lib/rextora/scalpArena/grade";
import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import { ALL_ARENA_PRACTICE, arenaPracticeLabel, matchesArenaPractice } from "@/src/lib/rextora/scalpArena/practice";
import { ArenaPracticeFilters } from "./ArenaPracticeControls";
import type { ArenaV2Cue, ArenaHistoryItem } from "./ArenaV2App";
import { arenaDateTime, arenaIsoTime } from "@/components/rextora/scalpArena/arenaDisplay";

export type ArenaV2Page = "trade" | "journal" | "analytics" | "sessions" | "settings";

export function ArenaV2SecondaryViews({
  page,
  view,
  now,
  grade,
  history,
  cue,
  onAct,
  onEnd,
  onStart,
  onOpenSettings,
  onRefreshHistory,
}: {
  page: Exclude<ArenaV2Page, "trade" | "settings">;
  view: ArenaView;
  now: number;
  grade: ArenaGrade | null;
  history: ArenaHistoryItem[];
  cue: ArenaV2Cue;
  onAct: (body: Record<string, unknown>) => void;
  onEnd: () => void;
  onStart: () => void;
  onOpenSettings: (tab: "trading" | "environment") => void;
  onRefreshHistory: () => void;
}) {
  const [filter, setFilter] = useState(ALL_ARENA_PRACTICE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const currentId = view.session.id;
  const archives = history.filter((item) => item.session.id !== currentId);
  const candidates = [{ view, grade }, ...archives.map((item) => ({ view: item, grade: item.grade }))]
    .filter(({ view }) => matchesArenaPractice(view.session.mode, view.session.practice, filter));
  const selected = candidates.find((item) => item.view.session.id === selectedId) ?? candidates[0];
  const scope = <div className="v2-settings-content v2-practice-scope" data-testid="arena-record-scope">
    <ArenaPracticeFilters value={filter} onChange={setFilter} />
    {selected ? <div className="arena-filters v2-practice-options">
      <label>표시 세션
        <select aria-label="표시 세션" value={selected.view.session.id} onChange={(event) => setSelectedId(event.target.value)}>
          {candidates.map(({ view: candidate }) => (
            <option key={candidate.session.id} value={candidate.session.id}>
              {candidate.session.id === currentId ? "현재 · " : ""}{arenaDateTime(candidate.session.startedAt)}
            </option>
          ))}
        </select>
      </label>
      <p>{arenaPracticeLabel(selected.view.session.mode, selected.view.session.practice)}</p>
    </div> : <p className="arena-empty" role="status">선택한 분류에 해당하는 세션이 없습니다.</p>}
  </div>;
  if (page === "journal") return <section className="arena-v2-secondary" aria-labelledby="v2-journal-title" data-testid="arena-v2-journal">
    <PageHeading eyebrow="기록" title="거래 기록" copy="현재 또는 보관된 모의 세션의 실제 청산을 확인합니다." />
    {scope}
    {selected ? <ArenaJournalView key={selected.view.session.id} view={selected.view}
      candles={selected.view.session.candles[selected.view.session.selectedSymbol] ?? []}
      onSelectSymbol={(symbol) => { if (selected.view.session.id === currentId) onAct({ action: "configure", selectedSymbol: symbol }); }} /> : null}
  </section>;

  if (page === "analytics") return <section className="arena-v2-secondary" aria-labelledby="v2-analytics-title" data-testid="arena-v2-analytics">
    <PageHeading eyebrow="분석" title="성과 분석" copy="선택한 세션의 통계입니다. 서로 다른 시세·방식의 계좌 곡선은 합치지 않으며, 수익성이 검증되지 않았습니다." />
    {scope}
    {selected ? <ArenaAnalyticsView
      key={selected.view.session.id}
      view={selected.view}
      now={selected.view.session.endedAt ?? now}
      grade={selected.grade ?? undefined}
      onEnd={selected.view.session.id === currentId && view.session.status === "running" ? onEnd : undefined}
      onHistory={onRefreshHistory}
      history={candidates.filter((item) => item.view.session.id !== currentId)
        .map((item) => ({ id: item.view.session.id, equity: item.view.equity, grade: item.grade?.grade ?? "기록 없음" }))}
    /> : null}
  </section>;

  return <section className="arena-v2-secondary" aria-labelledby="v2-sessions-title" data-testid="arena-v2-sessions">
    <PageHeading eyebrow="세션 보관" title="세션 기록" copy="이 사용자에게 저장된 모의 세션의 요약과 실제 결과를 확인합니다." action={<button className="v2-button" type="button" onClick={onRefreshHistory}>기록 새로고침</button>} />
    <div className="v2-session-list">
      <article className="v2-session-row is-current" data-testid="arena-v2-current-session" data-cue={cue?.type === "end" ? "end" : ""}>
        <span className="v2-session-art"><ArenaArtwork name="session" /></span>
        <div className="v2-session-copy"><small>현재 세션 · {arenaPracticeLabel(view.session.mode, view.session.practice)}</small><strong><time dateTime={arenaIsoTime(view.session.startedAt)} data-time-ms={view.session.startedAt}>{arenaDateTime(view.session.startedAt)}</time></strong><span>{view.session.closed.length}건 청산 · {view.session.skips.length}건 관망 · 상태 {view.session.status === "ended" ? "종료" : "진행 중"}</span></div>
        <div className="v2-session-equity"><small>세션 순손익</small><strong data-tone={view.netPnl === 0 ? "flat" : view.netPnl > 0 ? "positive" : "negative"}>{view.netPnl > 0 ? "+" : ""}{view.netPnl.toFixed(2)} USDT</strong></div>
        {view.session.status === "ended" ? <button type="button" className="v2-button v2-session-new-button" onClick={onStart}>새 모의 세션 시작</button> : null}
        {view.session.status === "ended" && grade ? <details className="v2-session-result-disclosure"><summary>현재 결과 보기</summary><ArenaSessionResult session={view.session} equity={view.equity} netPnl={view.netPnl} grade={grade} /></details> : null}
      </article>
      {archives.length === 0 ? <div className="v2-empty-state"><ArenaArtwork name="empty-position" /><strong>저장된 이전 세션이 없습니다</strong><span>세션을 종료하면 이 목록에서 결과를 다시 확인할 수 있습니다.</span></div> : archives.map((item) => (
        <article className="v2-session-row" key={`${item.session.id}-${item.session.startedAt}`} data-testid="arena-v2-history-item">
          <span className="v2-session-art"><ArenaArtwork name="session" /></span>
          <div className="v2-session-copy"><small>저장된 세션 · {arenaPracticeLabel(item.session.mode, item.session.practice)}</small><strong><time dateTime={arenaIsoTime(item.session.startedAt)} data-time-ms={item.session.startedAt}>{arenaDateTime(item.session.startedAt)}</time></strong><span>{item.session.closed.length}건 청산 · {item.session.skips.length}건 관망</span></div>
          <div className="v2-session-equity"><small>기록 평가액</small><strong>{item.equity.toFixed(2)} USDT</strong></div>
          <details className="v2-session-result-disclosure"><summary>저장된 결과 보기</summary><ArenaSessionResult session={item.session} equity={item.equity} netPnl={item.netPnl} grade={item.grade} /></details>
        </article>
      ))}
    </div>
    <footer className="v2-session-footer"><button type="button" className="v2-text-action" onClick={() => onOpenSettings("trading")}>현재 세션 설정 <span aria-hidden="true">↗</span></button><span className="v2-unvalidated-note">실험용 가상 운용 기록이며 수익성이 검증되지 않았습니다.</span></footer>
    <span className="v2-visually-hidden" aria-live="polite">{cue?.type ? `최근 세션 이벤트: ${cue.type}` : ""}</span>
  </section>;
}

function PageHeading({ eyebrow, title, copy, action }: { eyebrow: string; title: string; copy: string; action?: ReactNode }) {
  return <header className="v2-page-heading"><div><span className="v2-eyebrow">{eyebrow}</span><h1>{title}</h1><p>{copy}</p></div>{action}</header>;
}
