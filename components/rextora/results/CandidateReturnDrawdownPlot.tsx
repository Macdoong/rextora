"use client";

import { useState } from "react";
import { candidateScatterModel } from "@/components/rextora/results/resultsVisualModel";
import { formatMddAbsPct, formatPct } from "@/components/rextora/strategySearch/formatters";

type PlotRow = {
  id: string;
  netReturn: number | null;
  maxDrawdown: number | null;
  qualified: boolean;
  finalRecommendable: boolean;
  selected: boolean;
  label: string;
  tradeCount: number | null;
  rank: number;
  statusLabel: string;
};

const WIDTH = 640;
const HEIGHT = 280;
const PAD = { l: 52, r: 16, t: 16, b: 36 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Deterministic rank label placement within the plot region. */
export function placeRankLabel(input: {
  cx: number;
  cy: number;
  isFinal: boolean;
  isSelected: boolean;
}): { x: number; y: number; textAnchor: "start" | "end" } {
  const plotRight = WIDTH - PAD.r;
  const plotLeft = PAD.l;
  const plotTop = PAD.t;
  const plotBottom = HEIGHT - PAD.b;
  const labelW = 26;
  const labelH = 11;
  let dx = 9;
  let dy = -7;
  let textAnchor: "start" | "end" = "start";
  if (input.cx + dx + labelW > plotRight - 2) {
    dx = -9;
    textAnchor = "end";
  }
  if (input.cy + dy - labelH < plotTop + 2 || (input.isFinal && dy < 0)) {
    dy = 9;
  }
  if (input.isSelected && input.isFinal && dy < 0) {
    dy = 10;
  }
  const x = clamp(
    input.cx + dx,
    textAnchor === "end" ? plotLeft + labelW : plotLeft + 2,
    textAnchor === "end" ? plotRight - 2 : plotRight - labelW,
  );
  const y = clamp(input.cy + dy, plotTop + labelH, plotBottom - 2);
  return { x, y, textAnchor };
}

export function CandidateReturnDrawdownPlot(props: {
  rows: PlotRow[];
  onSelect?: (id: string) => void;
}) {
  const { rows, onSelect } = props;
  const model = candidateScatterModel(
    rows.map((row) => ({
      id: row.id,
      netReturn: row.netReturn,
      maxDrawdown: row.maxDrawdown,
      qualified: row.qualified,
    })),
  );
  const [hoverId, setHoverId] = useState<string | null>(null);
  if (model.points.length === 0) {
    return (
      <p className="v3-res-plot-note" data-testid="candidate-scatter-empty">
        수익과 최대 낙폭이 모두 있는 후보가 없어 분포를 그리지 않습니다.
        {model.excluded > 0 ? ` 제외 ${model.excluded}개.` : ""}
      </p>
    );
  }
  const xs = model.points.map((point) => point.x);
  const ys = model.points.map((point) => point.y);
  const xMax = Math.max(...xs, 0.0001);
  const yMin = Math.min(...ys, 0);
  const yMax = Math.max(...ys, 0);
  const ySpan = yMax - yMin || 1;
  const innerW = WIDTH - PAD.l - PAD.r;
  const innerH = HEIGHT - PAD.t - PAD.b;
  const xOf = (value: number) => PAD.l + (value / xMax) * innerW;
  const yOf = (value: number) => PAD.t + ((yMax - value) / ySpan) * innerH;
  const selectedIds = new Set(rows.filter((row) => row.selected).map((row) => row.id));
  const hover = rows.find((row) => row.id === hoverId) ?? null;
  const xTicks = [0, xMax / 2, xMax];
  const yTicks = [yMin, (yMin + yMax) / 2, yMax];
  const selectedPoint = model.points.find((point) => selectedIds.has(point.id));
  const guideCx = selectedPoint ? xOf(selectedPoint.x) : null;
  const guideCy = selectedPoint ? yOf(selectedPoint.y) : null;

  return (
    <figure className="v3-res-plot" data-testid="candidate-return-drawdown-plot">
      <figcaption>
        현재 표시 후보 · 가로 최대 낙폭 · 세로 순수익
        {model.excluded > 0
          ? ` · 수익 또는 낙폭이 없는 ${model.excluded}개는 제외`
          : ""}
      </figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="현재 표시 후보의 순수익과 최대 낙폭">
        <line
          x1={PAD.l}
          y1={PAD.t}
          x2={PAD.l}
          y2={HEIGHT - PAD.b}
          className="v3-res-plot-axis"
        />
        <line
          x1={PAD.l}
          y1={HEIGHT - PAD.b}
          x2={WIDTH - PAD.r}
          y2={HEIGHT - PAD.b}
          className="v3-res-plot-axis"
        />
        <text
          x={PAD.l - 6}
          y={PAD.t + 10}
          textAnchor="end"
          className="v3-res-plot-axis-hint"
        >
          위로 갈수록 수익률 증가
        </text>
        <text
          x={WIDTH - PAD.r}
          y={HEIGHT - 2}
          textAnchor="end"
          className="v3-res-plot-axis-hint"
        >
          오른쪽으로 갈수록 최대 낙폭 증가
        </text>
        {guideCx != null && guideCy != null ? (
          <g className="v3-res-plot-guides" data-testid="scatter-selected-guides">
            <line
              x1={guideCx}
              y1={guideCy}
              x2={guideCx}
              y2={HEIGHT - PAD.b}
              className="v3-res-plot-guide"
            />
            <line
              x1={guideCx}
              y1={guideCy}
              x2={PAD.l}
              y2={guideCy}
              className="v3-res-plot-guide"
            />
          </g>
        ) : null}
        {xTicks.map((tick) => (
          <text
            key={`x-${tick}`}
            x={xOf(tick)}
            y={HEIGHT - 10}
            textAnchor="middle"
            className="v3-res-plot-label"
          >
            {formatMddAbsPct(tick) ?? ""}
          </text>
        ))}
        {yTicks.map((tick) => (
          <text
            key={`y-${tick}`}
            x={4}
            y={yOf(tick) + 3}
            className="v3-res-plot-label"
          >
            {formatPct(tick) ?? ""}
          </text>
        ))}
        {model.points.map((point) => {
          const row = rows.find((item) => item.id === point.id);
          const isSelected = selectedIds.has(point.id);
          const isFinal = row?.finalRecommendable === true;
          const isQualified = row?.qualified === true && !isFinal && !isSelected;
          const rankLabel = row ? `#${row.rank}` : "";
          const tip = [
            rankLabel,
            row?.label ?? "후보",
            `수익률 ${formatPct(point.y) ?? "없음"}`,
            `최대 낙폭 ${formatMddAbsPct(point.x) ?? "없음"}`,
            `거래 ${row?.tradeCount ?? "없음"}`,
            row?.statusLabel ?? "",
          ]
            .filter(Boolean)
            .join(" · ");
          const cx = xOf(point.x);
          const cy = yOf(point.y);
          const rankPos = placeRankLabel({ cx, cy, isFinal, isSelected });
          return (
            <g
              key={point.id}
              className={isSelected ? "v3-res-plot-hit is-selected" : "v3-res-plot-hit"}
              onMouseEnter={() => setHoverId(point.id)}
              onMouseLeave={() => setHoverId((current) => (current === point.id ? null : current))}
              onClick={() => onSelect?.(point.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect?.(point.id);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <title>{tip}</title>
              <circle
                cx={cx}
                cy={cy}
                r={14}
                className="v3-res-plot-focus-ring"
              />
              {isSelected ? (
                <circle cx={cx} cy={cy} r={10} className="v3-res-plot-halo" />
              ) : null}
              {isQualified ? (
                <circle cx={cx} cy={cy} r={5.5} className="v3-res-plot-qualify" />
              ) : null}
              <circle
                cx={cx}
                cy={cy}
                r={isSelected ? 4.6 : 3}
                className={isSelected ? "v3-res-plot-point is-selected" : "v3-res-plot-point"}
              />
              {isFinal ? (
                <path
                  d={`M ${cx} ${cy - 7} l 0.9 1.8 2 0.3 -1.4 1.4 0.3 2 -1.8 -1 -1.8 1 0.3 -2 -1.4 -1.4 2 -0.3 z`}
                  className="v3-res-plot-star"
                />
              ) : null}
              {rankLabel ? (
                <text
                  x={rankPos.x}
                  y={rankPos.y}
                  textAnchor={rankPos.textAnchor}
                  className="v3-res-plot-rank"
                >
                  {rankLabel}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {hover ? (
        <p className="v3-res-plot-tip" data-testid="scatter-tooltip" role="status">
          #{hover.rank} {hover.label} · 수익률 {formatPct(hover.netReturn) ?? "없음"} · 최대
          낙폭 {formatMddAbsPct(hover.maxDrawdown) ?? "없음"} · 거래 {hover.tradeCount ?? "없음"} ·{" "}
          {hover.statusLabel}
        </p>
      ) : (
        <p className="v3-res-plot-tip">점에 올리면 순위, 이름, 수익, 낙폭, 거래 수, 상태가 표시됩니다.</p>
      )}
    </figure>
  );
}
