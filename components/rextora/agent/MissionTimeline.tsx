"use client";

import { CheckCircle2, CircleDashed, Clock3, ShieldAlert, ArrowRight } from "lucide-react";
import Link from "next/link";
import type { MissionTimeline as MissionTimelineModel } from "@/src/lib/rextora/agent/missionTimeline";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";

interface MissionTimelineProps {
  timeline: MissionTimelineModel;
  compact?: boolean;
  variant?: "drawer" | "embedded" | "workspace";
}

function StatusIcon({ status }: { status: string }) {
  if (status === "completed") {
    return <CheckCircle2 className="size-3.5 text-emerald-400" />;
  }
  if (status === "awaiting_approval" || status === "next") {
    return <Clock3 className="size-3.5 text-amber-300" />;
  }
  if (status === "blocked") {
    return <ShieldAlert className="size-3.5 text-rose-300" />;
  }
  return <CircleDashed className="size-3.5 text-slate-500" />;
}

export function MissionTimeline({
  timeline,
  compact = false,
  variant = "drawer",
}: MissionTimelineProps) {
  const isWorkspace = variant === "workspace";
  const rows = [
    ...timeline.completed.slice(0, compact ? 2 : 4),
    ...timeline.pendingApprovals.slice(0, 2),
    ...(timeline.nextRecommendation ? [timeline.nextRecommendation] : []),
  ].filter(
    (item, index, arr) => arr.findIndex((x) => x.id === item.id) === index,
  );

  return (
    <div
      className={isWorkspace ? "rx-ins-section" : "space-y-2"}
      data-testid="agent-mission-timeline"
      aria-label="미션 타임라인"
    >
      <div className={isWorkspace ? "rx-ins-title" : "flex items-center justify-between gap-2"}>
        <p className={isWorkspace ? "text-[13.5px] font-semibold text-[#f1f3f7]" : "text-xs font-medium text-slate-400"}>
          미션 타임라인
        </p>
        <p className={isWorkspace ? "text-[12.5px] text-[#a0a9b8]" : "text-[11px] text-slate-500"} data-testid="agent-mission-stage">
          현재 단계 · {sanitizePrimaryUserText(timeline.lifecycleLabelKo)}
        </p>
      </div>
      <p className={isWorkspace ? "text-[13.5px] font-medium text-[#6ef0c2]" : "text-sm text-emerald-100/90"} data-testid="agent-mission-objective">
        {sanitizePrimaryUserText(timeline.currentObjectiveKo)}
      </p>
      <ul className={isWorkspace ? "rx-timeline-list" : "space-y-1.5"}>
        {rows.map((item) => (
          <li
            key={item.id}
            className={isWorkspace ? "rx-tl-row" : "flex items-start gap-2 text-xs text-slate-300"}
            data-tone={isWorkspace
              ? item.status === "awaiting_approval" || item.status === "blocked"
                ? "warn"
                : item.status === "next"
                  ? "active"
                  : undefined
              : undefined}
            data-testid={`agent-mission-item-${item.status}`}
          >
            {!isWorkspace ? <StatusIcon status={item.status} /> : null}
            <div className="min-w-0 flex-1">
              <p className={isWorkspace ? "text-[13.5px] text-[#f1f3f7]" : "truncate"}>
                {sanitizePrimaryUserText(item.labelKo)}
              </p>
              {item.detailKo && !compact ? (
                <p className={isWorkspace ? "mt-0.5 text-[12.5px] text-[#a0a9b8]" : "mt-0.5 text-[11px] text-slate-500"}>
                  {sanitizePrimaryUserText(item.detailKo)}
                </p>
              ) : null}
            </div>
            {item.href ? (
              <Link
                href={item.href}
                className={isWorkspace
                  ? "inline-flex min-h-6 shrink-0 items-center gap-0.5 rounded px-1 text-[12.5px] text-[#8cb8ff] hover:underline"
                  : "inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-0.5 rounded px-1 text-[11px] text-sky-400/90 hover:underline"}
              >
                열기
                <ArrowRight className="size-3" />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
