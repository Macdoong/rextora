"use client";

import { useEffect, useId, useRef } from "react";

export type AiCoreState =
  | "idle"
  | "listening"
  | "analyzing"
  | "processing"
  | "approval"
  | "completed"
  | "error";

export const AI_CORE_STATUS_LABEL: Record<AiCoreState, string> = {
  idle: "대기 · 승인 후 실행",
  listening: "입력 감지 중",
  analyzing: "시장 구조 분석 중",
  processing: "후보 검증 처리 중",
  approval: "사용자 승인 대기",
  completed: "최근 응답 완료",
  error: "세션 또는 연결 확인 필요",
};

/**
 * Subtle Workspace V3 ambient depth layer.
 * Renders sparse low-opacity ambient dots when reduced motion is off.
 */
export function WorkspaceAtmosphere() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motionQuery.matches) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const particles = Array.from({ length: 28 }, (_, i) => ({
      x: (i * 113) % 1600,
      y: (i * 179) % 1000,
      vx: ((i % 5) - 2) * 0.06,
      vy: -0.04 - (i % 3) * 0.03,
      r: 1 + (i % 2) * 0.45,
      violet: i % 2 === 0,
    }));

    let rafId = 0;
    const tick = () => {
      if (motionQuery.matches) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.clearRect(0, 0, w, h);
      for (const p of particles) {
        p.x = (p.x + p.vx + w) % Math.max(1, w);
        p.y = (p.y + p.vy + h) % Math.max(1, h);
        ctx.fillStyle = p.violet
          ? "rgba(156, 134, 242, 0.16)"
          : "rgba(28, 216, 152, 0.14)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div className="ws-v3-atmosphere" aria-hidden="true">
      <canvas ref={canvasRef} className="ws-v3-ambient-canvas" />
    </div>
  );
}

/** Integrated V3 AI Core Orb animated by real session state. */
export function AiCoreOrb({
  state,
  size = 36,
}: {
  state: AiCoreState;
  size?: number;
}) {
  const gradId = useId();
  return (
    <span className="ws-v3-ai-core-wrap" data-ai-state={state} aria-hidden="true">
      <span className="ws-v3-ai-core-glow" />
      <svg
        className="ws-v3-ai-core-svg"
        width={size}
        height={size}
        viewBox="0 0 70 70"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#9c86f2" />
            <stop offset="100%" stopColor="#1cd898" />
          </linearGradient>
        </defs>
        <circle
          cx="35"
          cy="35"
          r="30"
          fill="none"
          stroke="rgba(156, 134, 242, 0.42)"
          strokeWidth="1.4"
          strokeDasharray="14 7"
          className="ws-v3-orb-outer"
        />
        <circle
          cx="35"
          cy="35"
          r="22"
          fill="none"
          stroke="rgba(28, 216, 152, 0.56)"
          strokeWidth="1.5"
          strokeDasharray="18 10"
          className="ws-v3-orb-inner"
        />
        <circle cx="35" cy="35" r="10" fill={`url(#${gradId})`} opacity="0.92" />
      </svg>
    </span>
  );
}

/** Independent geometric SVG crypto emblem (zero letter-in-a-box placeholders). */
export function CryptoAssetMark({
  symbol,
  size = 20,
}: {
  symbol: string;
  size?: number;
}) {
  const upper = symbol.trim().toUpperCase();
  if (upper === "BTC") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="10"
          fill="rgba(247, 147, 26, 0.16)"
          stroke="#f7931a"
          strokeWidth="1.4"
        />
        <path
          d="M9.5 7.5h3.8a2.1 2.1 0 0 1 0 4.2H9.5zm0 4.2h4.2a2.2 2.2 0 0 1 0 4.4H9.5zM11 6v12M13.2 6v12"
          fill="none"
          stroke="#f7931a"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (upper === "ETH") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="10"
          fill="rgba(130, 152, 245, 0.14)"
          stroke="#8fa8ff"
          strokeWidth="1.4"
        />
        <polygon
          points="12,5 17,12 12,15 7,12"
          fill="none"
          stroke="#8fa8ff"
          strokeWidth="1.3"
        />
        <polyline
          points="7,14 12,19 17,14"
          fill="none"
          stroke="#8fa8ff"
          strokeWidth="1.3"
        />
      </svg>
    );
  }
  if (upper === "SOL") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="10"
          fill="rgba(28, 216, 152, 0.14)"
          stroke="#1cd898"
          strokeWidth="1.4"
        />
        <path
          d="M7 9h8.5l1.5-1.5H8.5zM8.5 12h8.5L15.5 13.5H7zM7 16.5h8.5l1.5-1.5H8.5z"
          fill="none"
          stroke="#1cd898"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (upper === "BNB") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="10"
          fill="rgba(243, 186, 47, 0.14)"
          stroke="#f3ba2f"
          strokeWidth="1.4"
        />
        <polygon
          points="12,6.5 15,9.5 12,12.5 9,9.5"
          fill="none"
          stroke="#f3ba2f"
          strokeWidth="1.3"
        />
        <path
          d="M6.5 12l2-2m7 2l2-2M12 17.5l3-3-3-3-3 3z"
          fill="none"
          stroke="#f3ba2f"
          strokeWidth="1.3"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="10"
        fill="rgba(165, 180, 200, 0.14)"
        stroke="#a5b4c8"
        strokeWidth="1.4"
      />
      <path
        d="M7.5 8l4.5 3.5L16.5 8M7.5 16l4.5-3.5L16.5 16"
        fill="none"
        stroke="#a5b4c8"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SummaryLibraryRing({ count }: { count: number | null }) {
  const ratio = count == null ? 0 : Math.min(1, Math.max(0.08, count / 10));
  const circumference = 81.6;
  const offset = count == null || count === 0 ? circumference : circumference * (1 - ratio);
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
      <circle
        cx="17"
        cy="17"
        r="13"
        fill="none"
        stroke="rgba(255, 255, 255, 0.1)"
        strokeWidth="3"
      />
      <circle
        cx="17"
        cy="17"
        r="13"
        fill="none"
        stroke={count && count > 0 ? "#1cd898" : "#8b95a5"}
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform="rotate(-90 17 17)"
      />
    </svg>
  );
}

export function SummarySearchSpectrum({ active }: { active: boolean }) {
  return (
    <span className={`ws-v3-micro-spec${active ? " is-running" : ""}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function SummaryValidationTrack({ completed }: { completed: boolean }) {
  const color = completed ? "#1cd898" : "#8b95a5";
  const fillOpacity = completed ? 1 : 0.45;
  return (
    <svg width="46" height="14" viewBox="0 0 46 14" aria-hidden="true">
      <circle cx="5" cy="7" r="3" fill={color} fillOpacity={fillOpacity} />
      <line x1="8" y1="7" x2="14" y2="7" stroke="rgba(255, 255, 255, 0.24)" />
      <circle cx="17" cy="7" r="3" fill={color} fillOpacity={fillOpacity} />
      <line x1="20" y1="7" x2="26" y2="7" stroke="rgba(255, 255, 255, 0.24)" />
      <circle cx="29" cy="7" r="3" fill={color} fillOpacity={fillOpacity} />
      <line x1="32" y1="7" x2="38" y2="7" stroke="rgba(255, 255, 255, 0.24)" />
      <circle cx="41" cy="7" r="3" fill={color} fillOpacity={fillOpacity} />
    </svg>
  );
}

export function SummaryPaperRail({ active }: { active: boolean }) {
  return (
    <svg width="44" height="16" viewBox="0 0 44 16" aria-hidden="true">
      <circle cx="6" cy="8" r="3.5" fill={active ? "#1cd898" : "#8b95a5"} />
      <line x1="10" y1="8" x2="18" y2="8" stroke="rgba(255, 255, 255, 0.25)" />
      <circle
        cx="22"
        cy="8"
        r="3.5"
        fill={active ? "#1cd898" : "none"}
        stroke="#8b95a5"
        strokeWidth="1.5"
      />
      <line x1="26" y1="8" x2="34" y2="8" stroke="rgba(255, 255, 255, 0.18)" />
      <circle
        cx="38"
        cy="8"
        r="3.5"
        fill="none"
        stroke="#8b95a5"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function SummaryLiveLock({ unlocked }: { unlocked: boolean }) {
  const color = unlocked ? "#1cd898" : "#eb6674";
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d={unlocked ? "M7 11V7a5 5 0 0 1 9.5-2" : "M7 11V7a5 5 0 0 1 10 0v4"} />
    </svg>
  );
}

export function RiskRadialGauge({
  label,
  valueText,
  current,
  limit,
  tone,
  statusLabel,
}: {
  label: string;
  valueText: string;
  current: number | null | undefined;
  limit: number | null | undefined;
  tone: "ok" | "warn" | "bad" | "idle";
  statusLabel: string;
}) {
  const arcLen = 75.4;
  const hasRatio =
    current != null &&
    limit != null &&
    Number.isFinite(current) &&
    Number.isFinite(limit) &&
    limit > 0;
  const ratio = hasRatio ? Math.max(0, Math.min(1, Math.abs(current) / Math.abs(limit))) : 0;
  const dashOffset = arcLen * (1 - ratio);
  const stroke =
    tone === "bad"
      ? "#eb6674"
      : tone === "warn"
        ? "#e9b456"
        : tone === "ok"
          ? "#1cd898"
          : "#8b95a5";

  return (
    <div className="ws-v3-risk-cell">
      <svg width="64" height="42" viewBox="0 0 64 42" style={{ flex: "none" }} aria-hidden="true">
        <path
          d="M8 36 A24 24 0 0 1 56 36"
          fill="none"
          stroke="rgba(255, 255, 255, 0.1)"
          strokeWidth="4.5"
          strokeLinecap="round"
        />
        <path
          d="M8 36 A24 24 0 0 1 56 36"
          fill="none"
          stroke={stroke}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={arcLen}
          strokeDashoffset={dashOffset.toFixed(1)}
        />
      </svg>
      <div>
        <div className="ws-v3-risk-meta">
          <span>{label}</span>
          <span aria-hidden="true">·</span>
          <span style={{ color: stroke, fontWeight: 600 }}>{statusLabel}</span>
        </div>
        <strong className="ws-v3-risk-val tnum">{valueText}</strong>
      </div>
    </div>
  );
}
