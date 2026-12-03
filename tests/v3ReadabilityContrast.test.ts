import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("V3 customer body-copy contrast", () => {
  const readability = read("components/rextora/v3/readability.css");
  const strategy = read("components/rextora/v3/strategy-search.css");
  const paper = read("components/rextora/v3/paper.css");
  const live = read("components/rextora/v3/live.css");

  it("keeps Results sentences dark and semantic color on the evidence mark", () => {
    expect(readability).toContain(".v3-results .v3-res-evidence-list li");
    expect(readability).toContain(
      ".v3-results .v3-res-evidence-list[data-tone=\"success\"] .v3-res-evidence-mark",
    );
    expect(readability).toContain("color: var(--v3-text-primary)");
  });

  it("forces confirmed Strategy Search, Backtest, Paper, and Live sentences onto primary text", () => {
    expect(readability).toContain(".v3-strategy-search [class~=\"text-sky-50\"]");
    expect(readability).toContain(".v3-strategy-search [class~=\"text-amber-50\"]");
    expect(readability).toContain(".v3-strategy-search .ss-next-step-card__block");
    expect(readability).toContain(".v3-backtest :is(p, li)[class*=\"text-amber-\"]");
    expect(readability).toContain(".v3-paper .v3-pp-banner p");
    expect(readability).toContain(".v3-paper .v3-pp-soft");
    expect(readability).toContain(".v3-live :is(p, li)[class*=\"text-orange-\"]");
    expect(readability).toContain(".v3-status-copy__icon--success");
    expect(readability).toContain(".v3-status-copy__icon--warning");
  });

  it("keeps Agent and Settings body sentences on primary text", () => {
    const strip = read("components/rextora/agent/AgentContextStrip.tsx");
    const settings = read("components/rextora/settings/AiProviderSettingsPanel.tsx");
    const guard = read("components/rextora/settings/ExpertRouteGuard.tsx");
    expect(strip).not.toContain("text-emerald-100/90");
    expect(strip).not.toContain("text-amber-200/90");
    expect(strip).toContain("text-emerald-400");
    expect(settings).not.toContain("<p className=\"mt-1 text-xs text-emerald-300\">");
    expect(settings).not.toContain("<p className=\"mt-2 text-sm text-amber-300\">");
    expect(settings).not.toContain("<p className=\"mt-1 text-xs text-rose-300\">");
    expect(settings).not.toContain("<p className=\"mt-2 text-sm text-rose-300\">");
    expect(settings).toContain("text-xs text-rose-300");
    expect(guard).not.toContain("text-amber-50");
    expect(guard).not.toContain("text-amber-100/90");
    expect(guard).toContain("border-amber-500/40");
    expect(readability).toContain(".v3-settings :is(p, li)[class*=\"text-amber-\"]");
    expect(readability).toContain(".v3-settings :is(p, li)[class*=\"text-red-\"]");
    expect(readability).toContain(".v3.v3-backtest [data-testid=\"expert-guard-blocked\"]");
    expect(readability).toContain(".v3-shell .rextora-agent-drawer");
    expect(readability).toContain("--text-primary: #f1f5fb");
    expect(readability).not.toContain(".rextora-agent-panel p");
    expect(readability).not.toMatch(/\*\s*\{\s*color:/);
  });

  it("leaves chart strokes, compact status color, and the dark Live hero metrics alone", () => {
    expect(strategy).toContain(".v3-strategy-search .ss-qualify-fill");
    expect(strategy).toMatch(/\.ss-qualify-fill[\s\S]*stroke:\s*var\(--v3-brand\)/);
    expect(strategy).toContain(".v3-strategy-search .ss-rank-pill--pass");
    expect(strategy).toMatch(/\.ss-rank-pill--pass[\s\S]*color:\s*var\(--v3-success\)/);
    expect(strategy).toContain(".v3-ss-tone-ok { color: var(--v3-success) !important; }");
    expect(paper).toMatch(/stroke:\s*var\(--v3-success\)/);
    expect(live).toContain(".v3-lv-hero-cell b.ok { color: #76dfa9; }");
    expect(live).toContain(".v3-lv-metric b.ok { color: var(--v3-success); }");
    expect(readability).not.toContain(".ss-qualify-fill");
    expect(readability).not.toContain(".v3-lv-hero");
    expect(readability).toContain(":not(.ss-rank-status)");
  });
});
