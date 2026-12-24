"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/primitives";
import { displayLabel } from "@/src/lib/rextora/displayLabels";
import { formatPercent, formatScore } from "@/src/lib/rextora/displayFormat";
import type { AiCandidate, CandidateStatus } from "@/lib/types";
import styles from "./AiCandidatesWorkbench.module.css";

const statusTone: Record<CandidateStatus, "success" | "warning" | "danger" | "muted"> = {
  "진입 가능": "success",
  "관찰 필요": "warning",
  "비용 초과로 차단": "danger",
  "리스크 초과로 차단": "danger",
  "과열 구간 차단": "danger",
  "신호 약함": "muted",
};

export function AiCandidateDetailPanel({ candidates }: { candidates: AiCandidate[] }) {
  const topFive = useMemo(() => candidates.slice(0, 5), [candidates]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [selectedRank, setSelectedRank] = useState(topFive[0]?.rank ?? 1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return topFive.filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.symbol.toLowerCase().includes(q) ||
        displayLabel(c.signalType).toLowerCase().includes(q)
      );
    });
  }, [topFive, query, statusFilter]);

  const selected = filtered.find((c) => c.rank === selectedRank) ?? filtered[0] ?? null;

  return (
    <div className={styles.root} data-testid="ai-candidates-workbench">
      <div className={styles.notice} role="note">
        참고: 표시되는 후보 지표는 비용·리스크 필터 기반 검토 정보이며, 확정 수익률이나 성공 확률을 의미하지 않습니다.
        자동 모의매매·실전 승격은 지원하지 않습니다.
      </div>

      <div className={styles.toolbar}>
        <input
          type="search"
          className={styles.searchInput}
          placeholder="심볼 · 신호 유형 검색"
          aria-label="AI 후보 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="candidates-search"
        />
        <select
          className={styles.filterSelect}
          aria-label="후보 상태 필터"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          data-testid="candidates-status-filter"
        >
          <option value="all">전체 상태</option>
          <option value="진입 가능">진입 가능</option>
          <option value="관찰 필요">관찰 필요</option>
          <option value="비용 초과로 차단">비용 초과로 차단</option>
          <option value="리스크 초과로 차단">리스크 초과로 차단</option>
          <option value="과열 구간 차단">과열 구간 차단</option>
          <option value="신호 약함">신호 약함</option>
        </select>
        <span className="text-sm text-slate-400" data-testid="candidates-count">
          {filtered.length}건 표시
        </span>
      </div>

      <div className={styles.workbenchGrid}>
        <section className={styles.surface} aria-label="AI 후보 목록">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-100">AI 진입 후보 TOP 5</h2>
            <Badge tone="info">후보 캐시</Badge>
          </div>
          <div
            className="overflow-x-auto rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
            role="region"
            aria-label="AI 진입 후보 표 가로 스크롤 영역"
            tabIndex={0}
          >
            <table className="rextora-table w-full min-w-[560px] text-left">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="px-2 py-2">순위</th>
                  <th className="px-2 py-2">코인</th>
                  <th className="px-2 py-2">방향</th>
                  <th className="px-2 py-2">신호</th>
                  <th className="px-2 py-2">참고 점수</th>
                  <th className="px-2 py-2">참고 비용</th>
                  <th className="px-2 py-2">리스크</th>
                  <th className="px-2 py-2">상태</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const isSel = selected?.rank === c.rank;
                  return (
                    <tr
                      key={c.symbol}
                      className={`cursor-pointer border-b border-slate-800/60 hover:bg-slate-800/40 ${isSel ? styles.rowSelected : ""}`}
                      aria-selected={isSel}
                      data-testid={`candidate-row-${c.rank}`}
                      onClick={() => setSelectedRank(c.rank)}
                    >
                      <td className="px-2 py-2 font-semibold text-emerald-300">#{c.rank}</td>
                      <td className="px-2 py-2 font-medium text-slate-100">{c.symbol}</td>
                      <td className={`px-2 py-2 ${c.direction === "롱" ? "text-emerald-300" : "text-rose-300"}`}>
                        {c.direction}
                      </td>
                      <td className="px-2 py-2">{displayLabel(c.signalType)}</td>
                      <td className="px-2 py-2">{formatScore(c.aiScore)}</td>
                      <td className="px-2 py-2 text-amber-300">{formatPercent(c.expectedCostPct)}</td>
                      <td className="px-2 py-2">{c.riskGrade}</td>
                      <td className="px-2 py-2">
                        <Badge tone={statusTone[c.status]}>{c.status}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">
              필터 조건에 맞는 후보가 없습니다.
            </p>
          ) : (
            <p className="rextora-helper mt-3">
              행을 클릭하면 우측 상세 근거 패널이 갱신됩니다. 실제 진입 전 백테스트 검증이 필수입니다.
            </p>
          )}
        </section>

        <section
          className={styles.surface}
          aria-label="후보 상세 근거"
          data-testid="candidate-detail-panel"
        >
          {selected ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-slate-100">
                  #{selected.rank} {selected.symbol} 상세 근거
                </h2>
                <Badge tone={statusTone[selected.status]}>{selected.status}</Badge>
              </div>
              <p className="mt-2 text-sm text-slate-300">
                {selected.entryReason ?? "별도의 선정 사유 설명이 기록되지 않았습니다."}
              </p>
              <div className={styles.kvGrid}>
                <div className={styles.kvCell}>
                  <span className={styles.kvLabel}>신호 유형</span>
                  <span className={styles.kvValue}>{selected.signalReason ?? displayLabel(selected.signalType)}</span>
                </div>
                <div className={styles.kvCell}>
                  <span className={styles.kvLabel}>참고 방향</span>
                  <span className={styles.kvValue}>{selected.direction}</span>
                </div>
                <div className={styles.kvCell}>
                  <span className={styles.kvLabel}>비용 판단</span>
                  <span className={styles.kvValue}>{selected.costPassed ? "통과" : "차단"}</span>
                </div>
                <div className={styles.kvCell}>
                  <span className={styles.kvLabel}>리스크 판단</span>
                  <span className={styles.kvValue}>{selected.riskPassed ? "통과" : "차단"}</span>
                </div>
              </div>
              {selected.blockReason ? (
                <p className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
                  차단 사유: {selected.blockReason}
                </p>
              ) : null}
              <div className={styles.actions}>
                <Link
                  href={`/backtest?symbol=${encodeURIComponent(selected.symbol)}`}
                  className={`${styles.actionLink} ${styles.actionLinkPrimary}`}
                  data-testid="candidate-backtest-link"
                >
                  백테스트에서 검증 ↗
                </Link>
                <Link
                  href="/strategies?expert=1"
                  className={styles.actionLink}
                  data-testid="candidate-builder-link"
                >
                  전략 빌더에서 검토 ↗
                </Link>
              </div>
              <p className="mt-3 text-xs text-slate-400">
                실시간 유료 AI 생성 호출 없이 로컬 후보 캐시와 비용/리스크 규칙 결과를 표시합니다.
              </p>
            </>
          ) : (
            <p className="text-sm text-slate-400">선택된 후보가 없습니다.</p>
          )}
        </section>
      </div>
    </div>
  );
}
