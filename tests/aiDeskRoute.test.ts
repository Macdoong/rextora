import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SIDEBAR_NAV_ITEMS,
  shellPageLocationLabel,
  V3_MOBILE_PRIMARY_NAV_IDS,
  V3_MORE_SHEET_NAV_IDS,
  V3_OPERATIONS_NAV_IDS,
} from "../components/rextora/shell/navigationModel";

describe("primary AI Desk route", () => {
  it("is the primary landing and mobile destination without removing Dashboard", () => {
    const item = SIDEBAR_NAV_ITEMS.find((entry) => entry.id === "ai-desk");
    expect(item).toMatchObject({ href: "/ai-desk", label: "AI Desk", group: "dashboard" });
    expect(item?.lifecycleStage).toBeUndefined();
    expect(item?.isActive("/ai-desk")).toBe(true);
    expect(shellPageLocationLabel("/ai-desk")).toBe("AI Desk");
    expect(V3_MORE_SHEET_NAV_IDS).not.toContain("ai-desk");
    expect(V3_MOBILE_PRIMARY_NAV_IDS[0]).toBe("ai-desk");
    expect(V3_MORE_SHEET_NAV_IDS).toContain("dashboard");

    const home = fs.readFileSync(path.join(process.cwd(), "components/rextora/firstRun/EntryExperience.tsx"), "utf8");
    const gate = fs.readFileSync(path.join(process.cwd(), "components/rextora/shell/AppShellGate.tsx"), "utf8");
    const loginForm = fs.readFileSync(path.join(process.cwd(), "app/login/LoginForm.tsx"), "utf8");
    const sidebar = fs.readFileSync(path.join(process.cwd(), "components/rextora/Sidebar.tsx"), "utf8");
    expect(home).toContain('href="/ai-desk"');
    expect(home).toContain('href="/dashboard"');
    expect(gate).toContain('if (user) redirect("/ai-desk")');
    expect(loginForm).toContain('searchParams.get("next") || "/ai-desk"');
    expect(loginForm).toContain('nextPath.startsWith("/") ? nextPath : "/ai-desk"');
    expect(sidebar).toContain('href="/dashboard"');
    expect(sidebar).toContain('data-testid="sidebar-ai-desk-nav"');
    expect(SIDEBAR_NAV_ITEMS.some((entry) => entry.id === "dashboard" && entry.href === "/dashboard")).toBe(true);
  });

  it("keeps AI Desk prominent in desktop navigation and first in the mobile drawer", () => {
    const sidebar = fs.readFileSync(path.join(process.cwd(), "components/rextora/Sidebar.tsx"), "utf8");
    const mobileDrawer = sidebar.slice(sidebar.indexOf('id="rextora-mobile-drawer"'));
    expect(V3_OPERATIONS_NAV_IDS).not.toContain("ai-desk");
    expect(sidebar).toContain('data-testid="sidebar-ai-desk-nav"');
    expect(sidebar).toContain('data-testid="mobile-ai-desk-nav"');
    expect(sidebar.indexOf('data-testid="sidebar-ai-desk-nav"')).toBeLessThan(
      sidebar.indexOf('data-testid="sidebar-lifecycle-nav"'),
    );
    expect(mobileDrawer.indexOf('data-testid="mobile-ai-desk-nav"')).toBeLessThan(
      mobileDrawer.indexOf('<section aria-label="전략 검증">'),
    );
  });

  it("reuses the shared Agent session and existing workspace panel", () => {
    const page = fs.readFileSync(path.join(process.cwd(), "app/ai-desk/page.tsx"), "utf8");
    expect(page).toContain("initialResearchJobId={jobId}");
    expect(page).toContain("searchParams");
    expect(page).toContain("최종 결정은 사용자에게 있습니다");
    expect(page).not.toMatch(/demo|mock|sample performance|가상 수익/i);
  });

  it("uses consistent AI research and user-approval positioning in page metadata", () => {
    const layout = fs.readFileSync(path.join(process.cwd(), "app/layout.tsx"), "utf8");
    expect(layout).toContain('const PRODUCT_TITLE = "Rextora — AI Quant Research Lab"');
    expect(layout).toContain("AI Trading Employee가 실제 저장된 탐색·백테스트 근거를 정리합니다.");
    expect(layout).toContain("추천 검토와 모의매매 시작은 사용자 승인 후 진행됩니다.");
    expect(layout.match(/title: PRODUCT_TITLE/g)).toHaveLength(3);
    expect(layout.match(/description: PRODUCT_DESCRIPTION/g)).toHaveLength(3);
    expect(layout).not.toContain("Private Binance Futures quant automation dashboard");
  });
});
