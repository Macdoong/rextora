"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Card } from "@/components/ui/primitives";
import type {
  SafeV44Params,
  StoredStrategy,
} from "@/src/lib/rextora/strategy/strategyTypes";
import {
  displayParamsHashLabel,
  displaySourceStatus,
  displayStrategyHashLabel,
  displayTimeframeLabel,
  formatShortHash,
  uiLabel,
} from "@/src/lib/rextora/displayLabels";
import { clearPaperPrepareIdempotencyKey, paperPrepareIdempotencyKey } from "@/src/lib/rextora/paper/paperActionIdempotency";
import { requestOpenAssistant } from "@/components/rextora/agent/agentPersistence";

export function StrategyManagerPanel() {
  const [strategies, setStrategies] = useState<StoredStrategy[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [message, setMessage] = useState("");
  const [editParams, setEditParams] = useState<SafeV44Params | null>(null);
  const [editName, setEditName] = useState("");
  const [editBaseStrategyRevision, setEditBaseStrategyRevision] = useState<string | undefined>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creatingStrategy, setCreatingStrategy] = useState(false);
  const [strategyFollowUpPending, setStrategyFollowUpPending] = useState(false);
  const creatingStrategyRef = useRef(false);
  const copyingStrategyRef = useRef(false);
  const pendingStrategyCreateRef = useRef<{
    idempotencyKey: string;
    name: string;
  } | null>(null);
  const pendingStrategyCopyRef = useRef<{ sourceId: string; idempotencyKey: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/rextora/strategies");
    const json = await res.json();
    const list = (json.data ?? []) as StoredStrategy[];
    setStrategies(list);
    if (list.length && !list.find((s) => s.id === selectedId)) {
      setSelectedId(list[0].id);
      setEditParams({ ...list[0].params });
      setEditName(list[0].name);
      setEditBaseStrategyRevision(list[0].strategyRevision);
    }
  }, [selectedId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const selected = strategies.find((s) => s.id === selectedId) ?? null;

  function selectStrategy(id: string) {
    setSelectedId(id);
    const s = strategies.find((item) => item.id === id);
    if (s) {
      setEditParams({ ...s.params });
      setEditName(s.name);
      setEditBaseStrategyRevision(s.strategyRevision);
    }
  }

  async function act(
    action: string,
    extra: Record<string, unknown> = {},
    idempotencyKey?: string,
  ) {
    const res = await fetch("/api/rextora/strategies", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({ action, id: selectedId, ...extra }),
    });
    const json = await res.json();
    if (
      action === "create" &&
      idempotencyKey &&
      (typeof res.status !== "number" || res.status < 500) &&
      pendingStrategyCreateRef.current?.idempotencyKey === idempotencyKey
    ) pendingStrategyCreateRef.current = null;
    if (
      (action === "copy" || action === "clone") && idempotencyKey &&
      (typeof res.status !== "number" || res.status < 500) &&
      pendingStrategyCopyRef.current?.idempotencyKey === idempotencyKey
    ) {
      try { sessionStorage.removeItem(`rextora.strategy-copy:${pendingStrategyCopyRef.current.sourceId}`); } catch { /* storage can be unavailable */ }
      pendingStrategyCopyRef.current = null;
    }
    setMessage(json.ok ? "완료" : (json.error ?? "실패"));
    if (action === "save" && json.ok && json.data?.strategyRevision) {
      setEditBaseStrategyRevision(json.data.strategyRevision);
    }
    await load();
    if (json.data?.id) {
      const nextSelected = json.data as StoredStrategy;
      setSelectedId(nextSelected.id);
      if (action === "create" || action === "copy" || action === "clone") {
        setEditParams({ ...nextSelected.params });
        setEditName(nextSelected.name);
        setEditBaseStrategyRevision(nextSelected.strategyRevision);
      }
    }
    return json;
  }

  async function createNewStrategy() {
    if (creatingStrategyRef.current) return;
    creatingStrategyRef.current = true;
    setCreatingStrategy(true);
    try {
      const pending = pendingStrategyCreateRef.current ?? {
        idempotencyKey: crypto.randomUUID(),
        name: `사용자전략_${Date.now().toString(36)}`,
      };
      pendingStrategyCreateRef.current = pending;
      await act("create", {
        name: pending.name,
      }, pending.idempotencyKey);
    } catch {
      setMessage("응답을 확인할 수 없습니다. 다시 시도하면 같은 전략 생성 요청을 확인합니다.");
    } finally {
      creatingStrategyRef.current = false;
      setCreatingStrategy(false);
    }
  }

  async function copySelectedStrategy() {
    if (!selectedId || copyingStrategyRef.current) return;
    copyingStrategyRef.current = true;
    const sourceId = selectedId;
    try {
      let pending = pendingStrategyCopyRef.current?.sourceId === sourceId
        ? pendingStrategyCopyRef.current
        : null;
      if (!pending) {
        let idempotencyKey: string | null = null;
        try { idempotencyKey = sessionStorage.getItem(`rextora.strategy-copy:${sourceId}`); } catch { /* use in-memory fallback */ }
        pending = { sourceId, idempotencyKey: idempotencyKey || crypto.randomUUID() };
        pendingStrategyCopyRef.current = pending;
        try { sessionStorage.setItem(`rextora.strategy-copy:${sourceId}`, pending.idempotencyKey); } catch { /* keep in-memory key */ }
      }
      await act("copy", {}, pending.idempotencyKey);
    } catch {
      setMessage("응답을 확인할 수 없습니다. 다시 시도하면 같은 복사 요청을 확인합니다.");
    } finally {
      copyingStrategyRef.current = false;
    }
  }

  async function preparePaper() {
    if (!selectedId) return;
    const identity = `strategy:${selectedId}:hash:${selected?.strategyHash ?? selected?.paramsHash ?? "unknown"}`;
    const idempotencyKey = paperPrepareIdempotencyKey(identity);
    const result = await act("apply_paper", { idempotencyKey }, idempotencyKey);
    if (result?.ok) clearPaperPrepareIdempotencyKey(identity);
  }

  async function requestStrategyFollowUp() {
    if (!selected || strategyFollowUpPending) return;
    setStrategyFollowUpPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/rextora/strategy-search/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "strategy", strategyId: selected.id }),
      });
      const payload = await response.json() as {
        ok?: boolean;
        error?: string;
        data?: {
          suggestedCreateJobBody?: {
            symbols?: unknown;
            timeframe?: unknown;
            operatorPlan?: unknown;
            researchBasis?: {
              source?: unknown;
              strategyId?: unknown;
              strategyHash?: unknown;
              paramsHash?: unknown;
            };
            autoStart?: unknown;
          };
        };
      };
      const proposal = payload.data?.suggestedCreateJobBody;
      const basis = proposal?.researchBasis;
      if (
        !response.ok || !payload.ok || !proposal ||
        basis?.source !== "strategy" || basis.strategyId !== selected.id ||
        typeof basis.strategyHash !== "string" || !basis.strategyHash ||
        (selected.strategyHash && basis.strategyHash !== selected.strategyHash) ||
        (basis.paramsHash !== undefined && basis.paramsHash !== selected.paramsHash) ||
        !Array.isArray(proposal.symbols) || proposal.symbols.length === 0 ||
        !proposal.symbols.every((symbol) =>
          typeof symbol === "string" && /^[A-Z0-9]{3,20}$/.test(symbol),
        ) ||
        typeof proposal.timeframe !== "string" ||
        proposal.autoStart !== false
      ) {
        throw new Error(payload.error || "저장된 전략의 후속 탐색 근거를 확인할 수 없습니다.");
      }
      const operatorPlan = proposal.operatorPlan && typeof proposal.operatorPlan === "object"
        ? proposal.operatorPlan as Record<string, unknown>
        : {};
      const reviewDraft = {
        strategyId: basis.strategyId,
        strategyHash: basis.strategyHash,
        paramsHash: basis.paramsHash,
        symbols: proposal.symbols,
        timeframe: proposal.timeframe,
        candidateBudget: typeof operatorPlan.candidateBudget === "number"
          ? operatorPlan.candidateBudget
          : null,
        maxRuntimeMs: typeof operatorPlan.maxRuntimeMs === "number"
          ? operatorPlan.maxRuntimeMs
          : null,
        autoStart: false,
      };
      requestOpenAssistant({
        query:
          "선택한 저장 전략을 출처로 한 후속 탐색 제안입니다. 전략 해시와 범위·예산을 검토해 설명하고, 사용자가 별도로 승인하기 전에는 탐색을 생성하거나 시작하지 마세요. " +
          JSON.stringify(reviewDraft),
        context: { route: "/strategies", strategyId: selected.id },
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "후속 탐색 근거를 확인할 수 없습니다.");
    } finally {
      setStrategyFollowUpPending(false);
    }
  }

  function updateParam<K extends keyof SafeV44Params>(
    key: K,
    value: SafeV44Params[K],
  ) {
    if (!editParams) return;
    setEditParams({ ...editParams, [key]: value });
  }

  return (
    <div className="space-y-4" data-testid="strategy-manager">
      <div className="flex flex-wrap gap-2">
        {selected ? (
          <Button
            data-testid="strategy-follow-up"
            disabled={strategyFollowUpPending}
            aria-busy={strategyFollowUpPending}
            onClick={() => void requestStrategyFollowUp()}
          >
            {strategyFollowUpPending ? "근거 확인 중…" : "AI 후속 탐색 제안"}
          </Button>
        ) : null}
        {selected?.locked ? (
          <Button
            tone="success"
            data-testid="strategy-copy"
            onClick={() => void copySelectedStrategy()}
          >
            복사해서 수정하기
          </Button>
        ) : (
          <>
            <Button
              tone="success"
              data-testid="strategy-create"
              disabled={creatingStrategy}
              onClick={() => void createNewStrategy()}
            >
              {creatingStrategy ? "만드는 중..." : "새 전략 만들기"}
            </Button>
            <Button
              data-testid="strategy-copy"
              onClick={() => void copySelectedStrategy()}
            >
              전략 복사
            </Button>
            <Button
              tone="success"
              data-testid="strategy-save"
              disabled={!editBaseStrategyRevision}
              onClick={() =>
                void act("save", {
                  expectedStrategyRevision: editBaseStrategyRevision,
                  patch: { name: editName, params: editParams },
                })
              }
            >
              전략 저장
            </Button>
            <Button
              data-testid="strategy-apply-paper"
              onClick={() => void preparePaper()}
            >
              모의 매매에 적용
            </Button>
            <Button
              tone="warning"
              data-testid="strategy-apply-live"
              onClick={() => void act("mark_live_candidate")}
            >
              실전 후보로 지정
            </Button>
          </>
        )}
        <Link
          href={
            selected
              ? `/backtest?strategyId=${encodeURIComponent(selected.id)}`
              : "/backtest"
          }
          className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200"
        >
          백테스트 실행
        </Link>
        {!selected?.locked && (
          <div className="relative">
            <Button tone="muted" onClick={() => setMenuOpen((v) => !v)}>
              추가 작업
            </Button>
            {menuOpen && (
              <div className="absolute left-0 z-10 mt-1 min-w-[160px] rounded-lg border border-slate-700 bg-slate-950 p-2 shadow-lg">
                <Button
                  tone="danger"
                  data-testid="strategy-delete"
                  className="w-full"
                  onClick={() => void act("delete")}
                >
                  전략 삭제
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      {message && <p className="text-sm text-slate-300">{message}</p>}

      <Card title="전략 목록" data-testid="strategy-list">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-left text-sm text-slate-200">
            <thead className="text-slate-400">
              <tr>
                <th className="py-2">전략명</th>
                <th>유형</th>
                <th>시간봉</th>
                <th>{displayStrategyHashLabel()}</th>
                <th>최근 수익률</th>
                <th>최대 낙폭</th>
                <th>거래 수</th>
                <th>승률</th>
                <th>실전</th>
                <th>활성</th>
              </tr>
            </thead>
            <tbody>
              {strategies.map((s) => (
                <tr
                  key={s.id}
                  className={`cursor-pointer border-t border-slate-900 ${selectedId === s.id ? "bg-violet-500/10" : ""}`}
                  data-testid={`strategy-row-${s.id}`}
                  onClick={() => selectStrategy(s.id)}
                >
                  <td className="py-2">
                    {s.name} {s.locked && <Badge tone="warning">잠금</Badge>}
                  </td>
                  <td>{s.type}</td>
                  <td>{displayTimeframeLabel(s.timeframe)}</td>
                  <td className="font-mono text-xs">
                    {formatShortHash(s.strategyHash ?? s.paramsHash)}
                  </td>
                  <td>
                    {s.lastBacktest
                      ? `${(s.lastBacktest.totalReturn * 100).toFixed(1)}%`
                      : "-"}
                  </td>
                  <td>
                    {s.lastBacktest
                      ? `${(s.lastBacktest.mdd * 100).toFixed(1)}%`
                      : "-"}
                  </td>
                  <td>{s.lastBacktest?.trades ?? "-"}</td>
                  <td>
                    {s.lastBacktest
                      ? `${(s.lastBacktest.winRate * 100).toFixed(1)}%`
                      : "-"}
                  </td>
                  <td>{s.liveActive ? "지정" : "-"}</td>
                  <td>
                    {s.paperActive ? "모의" : s.liveActive ? "실전" : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {selected && editParams && (
        <>
          <Card title="전략 상세" data-testid="strategy-details">
            <div className="grid gap-2 text-sm text-slate-300 md:grid-cols-2">
              <div>
                전략명:{" "}
                {selected.locked ? (
                  selected.name
                ) : (
                  <input
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                )}
              </div>
              <div>설명: {selected.description}</div>
              <div>유형: {selected.type}</div>
              <div>시간봉: {displayTimeframeLabel(selected.timeframe)}</div>
              <div>롱 조건: {selected.longConditionSummary}</div>
              <div>숏 조건: {selected.shortConditionSummary}</div>
              <div>손절: {selected.stopLossSummary}</div>
              <div>익절: {selected.takeProfitSummary}</div>
              <div>
                트레일링: {selected.params.use_trailing ? "사용" : "미사용"}
              </div>
              <div>
                동적 레버리지:{" "}
                {selected.params.use_dynamic_leverage ? "사용" : "미사용"}
              </div>
              <div>
                비용 방어:{" "}
                {selected.params.cost_guard
                  ? `사용 (${uiLabel("cost_guard_k")}=${selected.params.cost_guard_k})`
                  : "미사용"}
              </div>
              <div>
                {displayStrategyHashLabel()}:{" "}
                <span className="font-mono">
                  {formatShortHash(selected.strategyHash ?? selected.paramsHash)}
                </span>
              </div>
              <div className="text-xs text-slate-500">
                {displayParamsHashLabel()}:{" "}
                <span className="font-mono">{selected.paramsHash}</span>
              </div>
              <div>
                전략 유형: {selected.locked ? "잠긴 전략" : "사용자 전략"}
              </div>
              <div>출처: {displaySourceStatus(selected.sourceStatus)}</div>
            </div>
          </Card>

          <Card title="파라미터 편집" data-testid="strategy-param-editor">
            <div className="grid gap-3 md:grid-cols-3">
              {(
                [
                  ["ema_fast", "빠른 이동평균"],
                  ["ema_mid", "중간 이동평균"],
                  ["ema_slow", "느린 이동평균"],
                  ["rsi_period", "RSI 기간"],
                  ["rsi_max_long", "롱 최대 RSI"],
                  ["atr_period", "ATR 기간"],
                  ["sl_atr_mult", "손절 ATR 배수"],
                  ["tp_atr_mult", "익절 ATR 배수"],
                  ["trail_atr_mult", "트레일링 ATR"],
                  ["vol_ratio_min", "최소 거래량 배수"],
                  ["max_hold_bars", "최대 보유 봉"],
                  ["cooldown_bars", "쿨다운 봉"],
                  ["lev_min", "최소 레버리지"],
                  ["lev_base", "기본 레버리지"],
                  ["lev_max", "최대 레버리지"],
                  ["cost_guard_k", "비용 안전 계수"],
                  ["base_bal_pct", "기본 진입 비율"],
                ] as Array<[keyof SafeV44Params, string]>
              ).map(([key, label]) => (
                <label key={key} className="block text-sm text-slate-300">
                  {label}
                  <input
                    type="number"
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1"
                    disabled={selected.locked}
                    value={Number(editParams[key])}
                    onChange={(e) =>
                      updateParam(
                        key,
                        Number(e.target.value) as SafeV44Params[typeof key],
                      )
                    }
                  />
                </label>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
