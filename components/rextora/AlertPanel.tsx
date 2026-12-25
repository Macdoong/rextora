"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card, Metric } from "@/components/ui/primitives";
import { displayLabel } from "@/src/lib/rextora/displayLabels";
import type { AlertItem, TelegramAlertSettings } from "@/lib/types";
import type { AgentPaperStatus } from "@/src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";

type PaperMonitoringResponse = {
  ok?: boolean;
  data?: {
    monitoring?: AgentPaperStatus | null;
    monitoringAlerts?: {
      status?: "available" | "unavailable";
      events?: Array<{
        id: string;
        transition: "triggered" | "resolved";
        occurredAt: string;
        differencePercentagePoints: number;
        thresholdPercentagePoints: number;
        paperMddPercentage: number;
        backtestMddPercentage: number;
      }>;
    };
  };
};

function PaperMonitoringCard() {
  const [state, setState] = useState<
    | { kind: "loading" }
    | {
        kind: "loaded";
        monitoring: AgentPaperStatus | null;
        alertHistoryStatus: "available" | "unavailable";
        alertEvents: NonNullable<
          NonNullable<NonNullable<PaperMonitoringResponse["data"]>["monitoringAlerts"]>["events"]
        >;
      }
    | { kind: "unavailable" }
  >({ kind: "loading" });

  useEffect(() => {
    let requestInFlight = false;
    let disposed = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (requestInFlight || disposed) return;
      requestInFlight = true;
      const requestController = new AbortController();
      controller = requestController;
      try {
        const response = await fetch("/api/rextora/paper/session?active=1", {
          cache: "no-store",
          signal: requestController.signal,
        });
        if (!response.ok) throw new Error("Paper monitoring unavailable");
        const body = (await response.json()) as PaperMonitoringResponse;
        if (!body.ok || !body.data || !("monitoring" in body.data)) {
          throw new Error("Paper monitoring unavailable");
        }
        if (!disposed) setState({
          kind: "loaded",
          monitoring: body.data.monitoring ?? null,
          alertHistoryStatus: body.data.monitoringAlerts?.status ?? "available",
          alertEvents: body.data.monitoringAlerts?.events ?? [],
        });
      } catch {
        if (!disposed && !requestController.signal.aborted) setState({ kind: "unavailable" });
      } finally {
        requestInFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 8000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      controller?.abort();
    };
  }, []);

  const monitoring = state.kind === "loaded" ? state.monitoring : null;
  const alertEvents = state.kind === "loaded" ? state.alertEvents ?? [] : [];
  const comparison = monitoring?.drawdownComparison;
  const heartbeatState = monitoring?.status === "active"
    ? monitoring.heartbeatFreshness?.state
    : undefined;
  const heartbeatWarning = heartbeatState === "delayed"
    ? "Paper 실행 확인이 지연되었습니다. 세션 상태를 확인하세요."
    : heartbeatState === "missing"
      ? "Paper 실행 확인 기록이 없습니다. 세션 상태를 확인하세요."
      : heartbeatState === "invalid"
        ? "Paper 실행 확인 기록을 검증할 수 없습니다. 세션 상태를 확인하세요."
        : null;
  const positionDataWarning = !monitoring
    ? null
    : monitoring.openPositionCount === null
      ? "포지션 자료를 확인할 수 없어 미실현 손익 상태를 확인하지 못했습니다."
      : monitoring.openPositionCount > 0 && !monitoring.unrealizedPnlAvailable
        ? monitoring.unrealizedPnlStatus === "market_data_unavailable"
          ? "포지션의 최신 시세를 확인할 수 없어 미실현 손익을 표시하지 않습니다."
          : monitoring.unrealizedPnlStatus === "invalid_position_mark"
            ? "포지션 손익 자료를 검증할 수 없어 미실현 손익을 표시하지 않습니다."
            : "포지션 자료를 확인할 수 없어 미실현 손익을 표시하지 않습니다."
        : monitoring.openPositionCount === 0 && !monitoring.unrealizedPnlAvailable
          ? "포지션 수와 미실현 손익 자료 상태가 일치하지 않아 모니터링 상태를 확인해야 합니다."
          : null;
  const drawdownMessage = !comparison
    ? null
    : comparison.baselineStatus === "not_linked"
      ? "연결된 검증 Backtest가 없어 낙폭 편차를 계산하지 않았습니다."
      : comparison.baselineStatus === "unavailable"
        ? "연결 Backtest 근거를 확인할 수 없어 낙폭 편차를 계산하지 않았습니다."
        : comparison.backtestMddPct === null
          ? "연결 Backtest의 MDD 기록이 없습니다."
          : comparison.differencePercentagePoints === null
            ? `연결 Backtest MDD ${comparison.backtestMddPct.toFixed(2)}% · Paper 낙폭 자료가 부족해 편차를 계산하지 않았습니다.`
            : comparison.alert
              ? `완료 거래 기준 Paper MDD가 연결 Backtest보다 +${comparison.differencePercentagePoints.toFixed(2)}%p 높습니다. 검토 신호 기준 ${comparison.alertThresholdPercentagePoints.toFixed(2)}%p 초과이며 자동 중지 한도는 아닙니다.`
              : `완료 거래 기준 Paper와 연결 Backtest MDD 편차는 ${comparison.differencePercentagePoints > 0 ? "+" : ""}${comparison.differencePercentagePoints.toFixed(2)}%p입니다. 자동 중지 한도는 아닙니다.`;
  const hasWarning = Boolean(comparison?.alert || heartbeatWarning || positionDataWarning);

  return (
    <Card
      title="Paper 모니터링"
      action={monitoring ? <Badge tone={hasWarning ? "warning" : "muted"}>{displayLabel(monitoring.status)}</Badge> : undefined}
      data-testid="alerts-paper-monitoring"
    >
      {state.kind === "loading" ? (
        <p role="status" className="text-sm text-slate-400">저장된 Paper 상태를 확인하고 있습니다.</p>
      ) : state.kind === "unavailable" ? (
        <p role="status" className="text-sm text-amber-200">Paper 모니터링 상태를 불러오지 못했습니다. 현재 상태를 확인할 수 없습니다.</p>
      ) : !monitoring ? (
        <p role="status" className="text-sm text-slate-400">현재 확인 가능한 활성 Paper 세션이 없습니다.</p>
      ) : (
        <div className="space-y-2">
          {heartbeatWarning ? (
            <p role={hasWarning ? "alert" : "status"} className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              {heartbeatWarning}
            </p>
          ) : null}
          {positionDataWarning ? (
            <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              {positionDataWarning}
            </p>
          ) : null}
          {drawdownMessage ? (
            <p role={comparison?.alert ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${comparison?.alert ? "border-amber-500/30 bg-amber-500/10 text-amber-100" : "border-slate-800 bg-slate-950/40 text-slate-300"}`}>
              {drawdownMessage}
            </p>
          ) : null}
          {state.kind === "loaded" && state.alertHistoryStatus === "unavailable" ? (
            <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              저장된 Paper 검토 신호 이력을 불러오지 못했습니다. 현재 상태와 과거 이력을 혼동하지 마세요.
            </p>
          ) : null}
          {state.kind === "loaded" && state.alertHistoryStatus === "available" ? (
            <section aria-label="Paper 검토 신호 이력" data-testid="paper-monitoring-alert-history" className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
              <h3 className="text-xs font-semibold text-slate-300">저장된 검토 신호</h3>
              {alertEvents.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">저장된 낙폭 편차 신호가 없습니다.</p>
              ) : (
                <ol className="mt-2 space-y-2">
                  {alertEvents.slice(0, 5).map((event) => (
                    <li key={event.id} className="border-l-2 border-amber-500/50 pl-2 text-xs text-slate-300">
                      <p className="font-medium text-slate-200">
                        {event.transition === "triggered" ? "검토 신호 발생" : "검토 신호 해소"}
                        {` · ${event.differencePercentagePoints > 0 ? "+" : ""}${event.differencePercentagePoints.toFixed(2)}%p`}
                      </p>
                      <p className="mt-0.5 text-slate-500">
                        {new Date(event.occurredAt).toLocaleString("ko-KR")} · Paper MDD {event.paperMddPercentage.toFixed(2)}% / Backtest MDD {event.backtestMddPercentage.toFixed(2)}% · 기준 {event.thresholdPercentagePoints.toFixed(2)}%p
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ) : null}
          {!heartbeatWarning && !positionDataWarning && !comparison?.alert ? (
            <p role="status" className="text-sm text-slate-400">
              {monitoring.status === "active" && heartbeatState === "fresh"
                ? "Paper 실행 확인이 정상 범위입니다."
                : "저장된 Paper 모니터링 기록을 확인했습니다."}
            </p>
          ) : null}
          <p className="text-xs text-slate-500">저장된 Paper 기록에 기반한 검토 신호이며, 자동 중지 또는 Telegram 발송을 의미하지 않습니다.</p>
        </div>
      )}
    </Card>
  );
}

export function AlertPanel({
  telegramStatus,
  settings,
  alerts
}: {
  telegramStatus: { configured: boolean; serviceState: string; message: string };
  settings: TelegramAlertSettings;
  alerts: AlertItem[];
}) {
  const [testResult, setTestResult] = useState("");
  const [testPending, setTestPending] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<"all" | "높음" | "중간" | "낮음">("all");

  async function sendTest() {
    if (testPending) return;
    setTestPending(true);
    setTestResult("");
    try {
      const res = await fetch("/api/telegram/test", { method: "POST" });
      const body = await res.json();
      setTestResult(body.message ?? (res.ok ? "테스트 완료" : "테스트 발송 실패"));
    } catch {
      setTestResult("발송 결과를 확인하지 못했습니다. 알림 기록을 확인하세요.");
    } finally {
      setTestPending(false);
    }
  }

  const settingRows: Array<[string, boolean]> = [
    ["진입 후보 알림", settings.entryCandidate],
    ["진입 알림", settings.entry],
    ["청산 알림", settings.exit],
    ["손익 알림", settings.pnl],
    ["위험 알림", settings.risk],
    ["일일 리포트", settings.dailyReport],
    ["TOP 후보 브리핑", settings.topCandidateBriefing]
  ];
  const operationalAlerts = alerts.filter(
    (alert) => !(alert.status === "mock" || alert.serviceState === "mock"),
  );
  const exampleMockAlerts = alerts.filter(
    (alert) => alert.status === "mock" || alert.serviceState === "mock",
  );
  const hasMockAlerts = exampleMockAlerts.length > 0;
  const filteredOperational =
    severityFilter === "all"
      ? operationalAlerts
      : operationalAlerts.filter((alert) => alert.riskLevel === severityFilter);
  const filteredExamples =
    severityFilter === "all"
      ? exampleMockAlerts
      : exampleMockAlerts.filter((alert) => alert.riskLevel === severityFilter);

  return (
    <div className="v5-inspection">
      <div className="space-y-3">
      <Card title="최근 알림">
        <div
          className="rx-alerts-filter-row"
          role="group"
          aria-label="알림 위험도 필터"
          data-testid="alerts-severity-filter"
        >
          {(
            [
              ["all", "전체"],
              ["높음", "높음"],
              ["중간", "중간"],
              ["낮음", "낮음"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="rx-alerts-chip"
              aria-pressed={severityFilter === value}
              data-testid={`alerts-filter-${value}`}
              onClick={() => setSeverityFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto" role="region" aria-label="최근 알림 표" tabIndex={0}>
          <table className="rextora-table w-full text-left">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="px-2 py-2">시간</th>
                <th className="px-2 py-2">코인</th>
                <th className="px-2 py-2">내용</th>
                <th className="px-2 py-2">위험도</th>
                <th className="px-2 py-2">기록 상태</th>
              </tr>
            </thead>
            <tbody>
              {filteredOperational.length === 0 ? (
                <tr>
                  <td className="px-2 py-4 text-center text-slate-400" colSpan={5} data-testid="alerts-empty-state">
                    {operationalAlerts.length === 0 ? "실제 알림 기록이 없습니다." : "선택한 위험도에 해당하는 알림이 없습니다."}
                  </td>
                </tr>
              ) : filteredOperational.map((a) => (
                <tr key={a.id} className="border-b border-slate-800/60">
                  <td className="px-2 py-2">{a.time}</td>
                  <td className="px-2 py-2">{a.symbol}</td>
                  <td className="break-words px-2 py-2">{a.content}</td>
                  <td className="px-2 py-2">{a.riskLevel}</td>
                  <td className="px-2 py-2">
                    <Badge tone={a.status === "실패" ? "danger" : a.status === "전송됨" ? "success" : "muted"}>
                      {displayLabel(a.status)}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {hasMockAlerts ? (
        <Card title="예시 알림 기록 (모의)" data-testid="alerts-example-section">
          <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100" role="note">
            모의 예시 기록은 실제로 감지되거나 Telegram으로 전송된 알림이 아닙니다.
          </p>
          <div className="overflow-x-auto" role="region" aria-label="예시 모의 기록 표" tabIndex={0}>
            <table className="rextora-table w-full text-left">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="px-2 py-2">시간</th>
                  <th className="px-2 py-2">코인</th>
                  <th className="px-2 py-2">내용</th>
                  <th className="px-2 py-2">위험도</th>
                  <th className="px-2 py-2">기록 상태</th>
                </tr>
              </thead>
              <tbody>
                {filteredExamples.length === 0 ? (
                  <tr>
                    <td className="px-2 py-4 text-center text-slate-400" colSpan={5}>
                      선택한 위험도에 해당하는 예시 기록이 없습니다.
                    </td>
                  </tr>
                ) : filteredExamples.map((a) => (
                  <tr key={a.id} className="border-b border-slate-800/60">
                    <td className="px-2 py-2">{a.time}</td>
                    <td className="px-2 py-2">{a.symbol}</td>
                    <td className="break-words px-2 py-2">{a.content}</td>
                    <td className="px-2 py-2">{a.riskLevel}</td>
                    <td className="px-2 py-2">
                      <Badge tone="warning">예시 · 모의 기록</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      <PaperMonitoringCard />
      </div>
      <aside className="space-y-3">
      <Card title="Telegram 연결" action={<Badge tone={telegramStatus.configured ? "success" : "muted"}>{displayLabel(telegramStatus.serviceState)}</Badge>}>
        <Metric label="상태" value={telegramStatus.message} />
        <Button tone="purple" className="mt-3" type="button" disabled={testPending} onClick={sendTest}>{testPending ? "발송 확인 중…" : "테스트 발송"}</Button>
        {testResult && <p role="status" className="mt-2 text-sm text-slate-300">{testResult}</p>}
      </Card>
      <Card title="알림 설정">
        <p className="rextora-helper mb-1" role="note">
          현재 ON/OFF 값은 참고용 표시이며 이벤트 감지·실제 발송 규칙에 연결되지 않았습니다.
        </p>
        <p className="rextora-helper mb-3">
          환경 설정은 <Link href="/settings" className="underline hover:text-slate-100">시스템 설정</Link>에서 확인하세요.
        </p>
        <div className="grid grid-cols-1 gap-2">
          {settingRows.map(([label, enabled]) => (
            <div key={label} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 px-3 py-2 text-sm">
              <span>{label}</span>
              <Badge tone={enabled ? "success" : "muted"}>{enabled ? displayLabel("ON") : displayLabel("OFF")}</Badge>
            </div>
          ))}
        </div>
      </Card>
      </aside>
    </div>
  );
}
