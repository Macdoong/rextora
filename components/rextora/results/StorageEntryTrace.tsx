"use client";

import { useState } from "react";

export type StorageEntryMarks = {
  mounted?: number;
  scheduled?: number;
  request?: number;
  headers?: number;
  parsed?: number;
  rendered?: number;
  serverTiming?: string | null;
};

// Never include query strings, identifiers, cookies, response bodies, or headers
// other than the three numeric Server-Timing values emitted by our endpoint.
export function storageTraceResourceLabel(url: string, origin: string): string | null {
  try {
    const parsed = new URL(url, origin);
    if (parsed.origin !== origin) return null;
    const path = parsed.pathname;
    if (path === "/api/rextora/strategy-search/storage-summary") return "storage-summary";
    if (path === "/api/rextora/strategy-search") return "strategy-search-list";
    if (path === "/api/rextora/strategies") return "strategies-list";
    if (path === "/api/rextora/paper/session") return "paper-session";
    if (path === "/api/rextora/agent/session") return "agent-session";
    if (path === "/api/rextora/agent/sessions") return "agent-sessions-list";
    if (path.startsWith("/api/")) return "other-api";
    if (path.startsWith("/_next/static/") && path.endsWith(".js")) return "next-script";
    return null;
  } catch { return null; }
}

function collectTrace(marks: StorageEntryMarks) {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  const relevant = resources.flatMap((entry) => {
    const label = storageTraceResourceLabel(entry.name, location.origin);
    return label ? [{ label, start: entry.startTime, responseStart: entry.responseStart,
      end: entry.responseEnd, encodedBytes: entry.encodedBodySize, transferBytes: entry.transferSize }] : [];
  });
  const scripts = relevant.filter((r) => r.label === "next-script");
  const api = relevant.filter((r) => r.label !== "next-script");
  return {
    units: "ms from navigation start; bytes",
    document: nav ? { start: nav.startTime, request: nav.requestStart, responseStart: nav.responseStart,
      responseEnd: nav.responseEnd, domInteractive: nav.domInteractive,
      domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd } : null,
    shellAuthMs: document.querySelector("[data-rextora-shell-auth-ms]")?.getAttribute("data-rextora-shell-auth-ms") ?? null,
    marks, scripts: { count: scripts.length, firstStart: scripts.length ? Math.min(...scripts.map((r) => r.start)) : null,
      lastEnd: scripts.length ? Math.max(...scripts.map((r) => r.end)) : null,
      encodedBytes: scripts.reduce((n, r) => n + r.encodedBytes, 0) },
    completedApiRequests: api.slice(0, 40),
    storageRequests: api.filter((r) => r.label === "storage-summary").length,
    note: "Resource timing includes completed requests only; render is a double animation-frame estimate.",
  };
}

export function StorageEntryTrace({ marks }: { marks: StorageEntryMarks }) {
  const [snapshot, setSnapshot] = useState("");
  return <details className="v3-res-maintenance-note" data-testid="storage-entry-trace"
    onToggle={(event) => { if (event.currentTarget.open) setSnapshot(JSON.stringify(collectTrace(marks), null, 2)); }}>
    <summary>로컬 저장소 진입 타임라인</summary>
    <button type="button" onClick={() => setSnapshot(JSON.stringify(collectTrace(marks), null, 2))}>계측 다시 수집</button>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 400, overflow: "auto" }}>{snapshot}</pre>
  </details>;
}
