import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");

describe("approved V2 production presentation contract", () => {
  it("keeps the shared palette anchored to the approved V2 tokens", () => {
    const tokens = read("components/rextora/v3/tokens.css");
    for (const token of [
      "--v3-background: #080d13",
      "--v3-rail: #0c131b",
      "--v3-surface: #101923",
      "--v3-brand: #5ce7b5",
      "--v3-ai: #89b4ff",
      "--v3-warning: #f6c77c",
      "--v3-danger: #ff818d",
    ]) expect(tokens).toContain(token);
  });

  it("does not retain white page surfaces in the V2-migrated results, paper, risk, live, or admin screens", () => {
    for (const file of [
      "results.css",
      "paper.css",
      "risk.css",
      "live.css",
      "admin.css",
    ]) {
      const css = read(`components/rextora/v3/${file}`);
      expect(css, file).not.toMatch(/background(?:-color)?\s*:\s*(?:#fff(?:fff)?\b|white\b)/i);
    }
  });

  it("scopes legacy surface compatibility to authenticated non-V3 routes", () => {
    const fallback = read("components/rextora/v3/legacy-route-theme.css");
    expect(fallback).toContain(".dashboard-main:not(:has(.v3, .v3-oc-page, .v3-admin-users))");
    expect(fallback).toContain("prefers-reduced-motion: reduce");
    const globals = read("app/globals.css");
    expect(globals).toContain("../components/rextora/v3/legacy-route-theme.css");
  });
});
