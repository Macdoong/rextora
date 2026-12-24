"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { displayLabel } from "@/src/lib/rextora/displayLabels";
import type { UnifiedTradeResult } from "@/src/lib/rextora/metrics/types";

type PaperSessionRow = {
  id: string;
  strategyId?: string;
  strategyName?: string;
  symbol?: string | null;
  symbols?: string[];
  timeframe?: string | null;
  status?: string;
  mode?: string;
  startedAt?: string | null;
  stoppedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  virtualBalance?: number | null;
  currentBalance?: number | null;
  equity?: number | null;
  realizedPnl?: number | null;
  tradeCount?: number | null;
  closedTradeCount?: number | null;
  winRate?: number | null;
  performance?: {
    totalTrades?: number | null;
    closedTrades?: number | null;
    winRate?: number | null;
    realizedPnl?: number | null;
  } | null;
};

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sessionSymbol(row: PaperSessionRow): string {
  if (row.symbol && row.symbol.trim()) return row.symbol.trim();
  if (Array.isArray(row.symbols) && row.symbols.length > 0) return row.symbols.join(", ");
  return "—";
}

function sessionTradeCount(row: PaperSessionRow): number | null {
  return (
    readNumber(row.closedTradeCount) ??
    readNumber(row.performance?.closedTrades) ??
    readNumber(row.tradeCount) ??
    readNumber(row.performance?.totalTrades) ??
    null
  );
}

function sessionRealizedPnl(row: PaperSessionRow): number | null {
  return readNumber(row.realizedPnl) ?? readNumber(row.performance?.realizedPnl);
}

function formatPnl(value: number | null): string {
  if (value === null) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)} USDT`;
}

function formatPrice(value: number | null): string {
  if (value === null) return "—";
  return value.toLocaleString("ko-KR", { maximumFractionDigits: 4 });
}

function formatQty(value: number | null): string {
  if (value === null) return "—";
  return value.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
}

function formatFee(value: number | null): string {
  if (value === null) return "—";
  return `${value.toFixed(4)} USDT`;
}

function formatTimestamp(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ko-KR");
}

function timestampMs(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === "") return 0;
  const ms = new Date(raw).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

export function TradesHistoryWorkbench() {
  const [sessions, setSessions] = useState<PaperSessionRow[]>([]);
  const [trades, setTrades] = useState<UnifiedTradeResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [symbolFilter, setSymbolFilter] = useState("all");
  const [sortBy, setSortBy] = useState<"recent" | "pnl_desc" | "pnl_asc">("recent");
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    async function load() {
      setLoading(true);
      setErrorMessage(null);
      try {
        const [sessionRes, tradeRes] = await Promise.all([
          fetch("/api/rextora/paper/session", { cache: "no-store", signal: controller.signal }),
          fetch("/api/rextora/trades", { cache: "no-store", signal: controller.signal }),
        ]);
        const sessionBody = (await sessionRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { sessions?: PaperSessionRow[] };
          error?: string;
        } | null;
        if (!sessionRes.ok || sessionBody?.ok === false) {
          throw new Error(sessionBody?.error || `거래 기록을 불러오지 못했습니다 (${sessionRes.status})`);
        }
        const tradeBody = (await tradeRes.json().catch(() => null)) as {
          ok?: boolean;
          data?: { trades?: UnifiedTradeResult[] };
          error?: string;
        } | null;
        if (!tradeRes.ok || tradeBody?.ok === false) {
          throw new Error(tradeBody?.error || `체결 원장을 불러오지 못했습니다 (${tradeRes.status})`);
        }
        if (!active) return;
        setSessions(Array.isArray(sessionBody?.data?.sessions) ? sessionBody.data.sessions : []);
        setTrades(Array.isArray(tradeBody?.data?.trades) ? tradeBody.data.trades : []);
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setErrorMessage(err instanceof Error ? err.message : "거래 기록 조회 중 오류가 발생했습니다.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [refreshKey]);

  const sessionMap = useMemo(() => {
    const map = new Map<string, PaperSessionRow>();
    for (const s of sessions) map.set(s.id, s);
    return map;
  }, [sessions]);

  const symbolOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      const sym = sessionSymbol(s);
      if (sym && sym !== "—") set.add(sym);
    }
    for (const t of trades) {
      if (t.symbol && t.symbol.trim()) set.add(t.symbol.trim());
    }
    return Array.from(set).sort();
  }, [sessions, trades]);

  const statusOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      if (s.status) set.add(s.status);
    }
    return Array.from(set).sort();
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      const sym = sessionSymbol(row);
      if (symbolFilter !== "all" && sym !== symbolFilter) return false;
      if (needle) {
        const hay = `${row.id} ${row.strategyName ?? ""} ${row.strategyId ?? ""} ${sym}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [sessions, query, statusFilter, symbolFilter]);

  const filteredTrades = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const out = trades.filter((t) => {
      if (statusFilter !== "all") {
        const sess = t.paperSessionId ? sessionMap.get(t.paperSessionId) : undefined;
        if (!sess || sess.status !== statusFilter) return false;
      }
      if (symbolFilter !== "all" && t.symbol !== symbolFilter) return false;
      if (needle) {
        const sess = t.paperSessionId ? sessionMap.get(t.paperSessionId) : undefined;
        const hay = `${t.id} ${t.paperSessionId ?? ""} ${t.strategyId} ${sess?.strategyName ?? ""} ${t.symbol} ${t.side}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    if (sortBy === "pnl_desc") {
      out.sort((a, b) => (b.realizedUsdt ?? -Infinity) - (a.realizedUsdt ?? -Infinity));
    } else if (sortBy === "pnl_asc") {
      out.sort((a, b) => (a.realizedUsdt ?? Infinity) - (b.realizedUsdt ?? Infinity));
    } else {
      out.sort((a, b) => timestampMs(b.timestamp) - timestampMs(a.timestamp));
    }
    return out;
  }, [trades, sessionMap, query, statusFilter, symbolFilter, sortBy]);

  const summary = useMemo(() => {
    let closedTrades = 0;
    let hasTradeCount = false;
    let pnlSum = 0;
    let hasPnl = false;
    let activeCount = 0;
    for (const row of filteredSessions) {
      const tc = sessionTradeCount(row);
      if (tc !== null) {
        closedTrades += tc;
        hasTradeCount = true;
      }
      const pnl = sessionRealizedPnl(row);
      if (pnl !== null) {
        pnlSum += pnl;
        hasPnl = true;
      }
      if (row.status === "active") activeCount += 1;
    }
    if (filteredTrades.length > 0 && !hasPnl) {
      pnlSum = filteredTrades.reduce((acc, t) => acc + (readNumber(t.realizedUsdt) ?? 0), 0);
      hasPnl = true;
    }
    return {
      sessionCount: filteredSessions.length,
      activeCount,
      closedTrades: filteredTrades.length > 0 ? filteredTrades.length : hasTradeCount ? closedTrades : null,
      netPnl: hasPnl ? pnlSum : null,
    };
  }, [filteredSessions, filteredTrades]);

  return (
    <div className="rextora-page rx-trades-page" data-testid="trades-history-page">
      <div className="rx-trades-head">
        <div>
          <h1 className="rextora-page-title">거래 기록</h1>
          <p>정식 체결 원장(`unified-trade-results.json`)과 저장된 모의 매매 세션을 읽기 전용으로 조회합니다.</p>
        </div>
        <div className="rx-trades-actions">
          <button
            type="button"
            className="rx-trades-btn"
            data-testid="trades-refresh-btn"
            onClick={() => setRefreshKey((n) => n + 1)}
          >
            새로 고침
          </button>
          <Link href="/paper-trading" className="rx-trades-btn" data-testid="trades-paper-link">
            모의 매매 열기
          </Link>
          <Link href="/results" className="rx-trades-btn" data-testid="trades-results-link">
            탐색 결과
          </Link>
        </div>
      </div>

      <section className="rx-trades-kpis" aria-label="거래 기록 요약">
        <div className="rx-trades-kpi">
          <span>표시 세션 수</span>
          <b data-testid="trades-kpi-sessions">{loading ? "—" : summary.sessionCount}</b>
        </div>
        <div className="rx-trades-kpi">
          <span>실행 중 세션</span>
          <b data-testid="trades-kpi-active">{loading ? "—" : summary.activeCount}</b>
        </div>
        <div className="rx-trades-kpi">
          <span>종료된 개별 거래</span>
          <b data-testid="trades-kpi-trades">{loading ? "—" : (summary.closedTrades ?? "—")}</b>
        </div>
        <div className="rx-trades-kpi">
          <span>누적 실현 손익</span>
          <b
            className={summary.netPnl === null ? "" : summary.netPnl >= 0 ? "pos" : "neg"}
            data-testid="trades-kpi-pnl"
          >
            {loading ? "—" : formatPnl(summary.netPnl)}
          </b>
        </div>
      </section>

      <div className="rx-trades-filters" role="search" aria-label="거래 기록 필터">
        <input
          type="search"
          className="rx-trades-filter rx-trades-filter-search"
          placeholder="거래 ID, 전략명, 세션 ID 또는 심볼 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="trades-filter-search"
        />
        <select
          className="rx-trades-filter"
          aria-label="세션 상태 필터"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          data-testid="trades-filter-status"
        >
          <option value="all">모든 상태</option>
          {statusOptions.map((st) => (
            <option key={st} value={st}>
              {displayLabel(st)}
            </option>
          ))}
        </select>
        <select
          className="rx-trades-filter"
          aria-label="심볼 필터"
          value={symbolFilter}
          onChange={(e) => setSymbolFilter(e.target.value)}
          data-testid="trades-filter-symbol"
        >
          <option value="all">모든 심볼</option>
          {symbolOptions.map((sym) => (
            <option key={sym} value={sym}>
              {sym}
            </option>
          ))}
        </select>
        <select
          className="rx-trades-filter"
          aria-label="거래 정렬 기준"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as "recent" | "pnl_desc" | "pnl_asc")}
          data-testid="trades-sort-select"
        >
          <option value="recent">최신 종료순</option>
          <option value="pnl_desc">실현 손익 높은순</option>
          <option value="pnl_asc">실현 손익 낮은순</option>
        </select>
      </div>

      <section className="rx-trades-card" aria-label="완료된 거래 원장">
        <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>완료된 거래 원장</h2>
        {loading ? (
          <p className="rx-trades-empty" role="status">
            정식 체결 원장을 불러오고 있습니다…
          </p>
        ) : errorMessage ? (
          <div className="rx-trades-error" role="alert" data-testid="trades-error-state">
            <p style={{ margin: "0 0 8px" }}>{errorMessage}</p>
            <button type="button" className="rx-trades-btn" onClick={() => setRefreshKey((n) => n + 1)}>
              다시 시도
            </button>
          </div>
        ) : filteredTrades.length === 0 ? (
          <p className="rx-trades-empty" data-testid="trades-completed-empty">
            완료된 개별 체결 기록이 없습니다. (세션 합계를 개별 거래로 대체하지 않습니다.)
          </p>
        ) : (
          <div className="rx-trades-table-wrap">
            <table className="rx-trades-table" data-testid="trades-completed-table">
              <thead>
                <tr>
                  <th>거래 ID</th>
                  <th>출처</th>
                  <th>전략</th>
                  <th>심볼</th>
                  <th>방향</th>
                  <th>수량</th>
                  <th>진입가</th>
                  <th>청산가</th>
                  <th>수수료</th>
                  <th>실현 손익</th>
                  <th>종료 시각</th>
                  <th>상세</th>
                </tr>
              </thead>
              <tbody>
                {filteredTrades.map((t) => {
                  const open = expandedTradeId === t.id;
                  const sess = t.paperSessionId ? sessionMap.get(t.paperSessionId) : undefined;
                  const strategyLabel = sess?.strategyName ?? t.strategyId;
                  const totalCost =
                    (readNumber(t.fee) ?? 0) +
                    (readNumber(t.funding) ?? 0) +
                    (readNumber(t.slippage) ?? 0) +
                    (readNumber(t.spread) ?? 0);
                  return (
                    <>
                      <tr key={t.id} data-testid={`trades-completed-row-${t.id}`}>
                        <td>{t.id.slice(0, 14)}</td>
                        <td>
                          <span className="rx-trades-status" data-status={t.mode === "LIVE" ? "live" : "paper"}>
                            {t.mode === "LIVE" ? "실전(Live)" : "모의(Paper)"}
                          </span>
                        </td>
                        <td>{strategyLabel}</td>
                        <td>{t.symbol}</td>
                        <td>{t.side}</td>
                        <td>{formatQty(readNumber(t.quantity))}</td>
                        <td>{formatPrice(readNumber(t.entryPrice))}</td>
                        <td>{formatPrice(readNumber(t.exitPrice))}</td>
                        <td>{formatFee(totalCost)}</td>
                        <td style={{ color: (readNumber(t.realizedUsdt) ?? 0) >= 0 ? "#64e4bc" : "#ff7a85" }}>
                          {formatPnl(readNumber(t.realizedUsdt))}
                        </td>
                        <td>{formatTimestamp(t.timestamp)}</td>
                        <td>
                          <button
                            type="button"
                            className="rx-trades-link"
                            style={{ background: "none", border: 0, cursor: "pointer", padding: 0, fontSize: 13 }}
                            data-testid={`trades-detail-toggle-${t.id}`}
                            onClick={() => setExpandedTradeId(open ? null : t.id)}
                          >
                            {open ? "접기" : "보기"}
                          </button>
                        </td>
                      </tr>
                      {open ? (
                        <tr key={`${t.id}-detail`} data-testid={`trades-detail-row-${t.id}`}>
                          <td colSpan={12} style={{ background: "#0f1318", fontSize: 12, color: "#b6c2d2" }}>
                            세션 ID: {t.paperSessionId ?? "—"} · 진입 시각: {formatTimestamp(t.openedAt)} · 보유: {t.holdingTimeLabel || "—"} · 총 비용: fee {formatFee(readNumber(t.fee))}, slippage {formatFee(readNumber(t.slippage))}, funding {formatFee(readNumber(t.funding))}, spread {formatFee(readNumber(t.spread))} · 종료 사유: {t.exitReason || "—"}
                          </td>
                        </tr>
                      ) : null}
                    </>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rx-trades-card" aria-label="모의 매매 세션 목록">
        <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>모의 매매 세션 기록</h2>
        {loading ? (
          <p className="rx-trades-empty" role="status" data-testid="trades-loading-state">
            저장된 세션 기록을 불러오고 있습니다…
          </p>
        ) : errorMessage ? null : filteredSessions.length === 0 ? (
          <p className="rx-trades-empty" data-testid="trades-empty-state">
            조건에 맞는 저장된 거래 세션 기록이 없습니다.
          </p>
        ) : (
          <div className="rx-trades-table-wrap">
            <table className="rx-trades-table" data-testid="trades-table">
              <thead>
                <tr>
                  <th>세션</th>
                  <th>전략</th>
                  <th>심볼</th>
                  <th>상태</th>
                  <th>종료 거래</th>
                  <th>실현 손익</th>
                  <th>최근 갱신</th>
                  <th>상세</th>
                </tr>
              </thead>
              <tbody>
                {filteredSessions.map((row) => {
                  const pnl = sessionRealizedPnl(row);
                  const tc = sessionTradeCount(row);
                  return (
                    <tr key={row.id} data-testid={`trades-row-${row.id}`}>
                      <td>{row.id.slice(0, 12)}</td>
                      <td>{row.strategyName ?? row.strategyId ?? "—"}</td>
                      <td>{sessionSymbol(row)}</td>
                      <td>
                        <span className="rx-trades-status" data-status={row.status ?? "unknown"}>
                          {displayLabel(row.status ?? "unknown")}
                        </span>
                      </td>
                      <td>{tc ?? "—"}</td>
                      <td style={{ color: pnl === null ? "#98a2b3" : pnl >= 0 ? "#64e4bc" : "#ff7a85" }}>
                        {formatPnl(pnl)}
                      </td>
                      <td>{formatTimestamp(row.updatedAt ?? row.stoppedAt ?? row.startedAt ?? row.createdAt)}</td>
                      <td>
                        <Link
                          href={`/paper-trading?sessionId=${encodeURIComponent(row.id)}`}
                          className="rx-trades-link"
                        >
                          세션 보기
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
