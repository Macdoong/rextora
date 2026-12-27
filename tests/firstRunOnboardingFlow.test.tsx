// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

import { FirstRunOnboarding } from "../components/rextora/firstRun/FirstRunOnboarding";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("first-run product guide", () => {
  it("persists user choices, supports skip, and can be reopened without repeating login setup", async () => {
    let preferences = {
      version: 1,
      experienceLevel: null as "new" | "familiar" | "advanced" | null,
      researchObjective: null as "explore" | "test_idea" | "build_strategy" | "improve_process" | null,
      dismissedAt: null as string | null,
      completedAt: null as string | null,
      updatedAt: "2026-12-15T00:00:00.000Z",
    };
    const status = () => ({
      mode: "EMPTY",
      recommendedAction: "show_onboarding",
      messagesKo: [],
      onboarding: preferences,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method) {
        return { ok: true, json: async () => ({ ok: true, data: { status: status() } }) };
      }
      const body = JSON.parse(String(init.body));
      preferences = {
        ...preferences,
        ...(body.experienceLevel ? { experienceLevel: body.experienceLevel } : {}),
        ...(body.researchObjective ? { researchObjective: body.researchObjective } : {}),
        ...(body.action === "dismiss" ? { dismissedAt: "2026-12-15T00:01:00.000Z" } : {}),
        ...(body.action === "complete" ? { completedAt: "2026-12-15T00:01:00.000Z", dismissedAt: null } : {}),
      };
      return {
        ok: true,
        json: async () => ({ ok: true, data: { preferences, status: status() } }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<FirstRunOnboarding />);
    expect(await screen.findByTestId("first-run-onboarding")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "AI와 첫 연구" })).toBeTruthy();
    expect(screen.getByText("어떤 일부터 해볼까요?")).toBeTruthy();
    for (const name of ["직접 규칙 설계", "거래 화면 체험"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: "다음 안내" }));
    expect(await screen.findByText("어느 정도 익숙하신가요?")).toBeTruthy();
    expect(screen.getByRole("list",{name:"Rextora 연구 흐름"}).querySelector("li")?.getAttribute("data-active")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "처음 사용합니다" }));
    fireEvent.click(screen.getByRole("button", { name: "다음 안내" }));
    await waitFor(() => expect(preferences.experienceLevel).toBe("new"));
    expect(await screen.findByText("먼저 하고 싶은 일을 골라주세요")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "보유한 아이디어 검증하기" }));
    fireEvent.click(screen.getByRole("button", { name: "다음 안내" }));
    await waitFor(() => expect(preferences.researchObjective).toBe("test_idea"));
    expect((await screen.findByRole("link", { name: "백테스트 열기" })).getAttribute("href")).toBe("/backtest");
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "다음 안내" }));
    expect(screen.getByRole("link", { name: "연구 라이브러리 열기" }).getAttribute("href")).toBe("/results");

    fireEvent.click(screen.getByTestId("first-run-later"));
    expect(await screen.findByTestId("first-run-reopen")).toBeTruthy();
    expect(screen.queryByTestId("first-run-onboarding")).toBeNull();
    fireEvent.click(screen.getByTestId("first-run-reopen"));
    expect(await screen.findByTestId("first-run-onboarding")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/first-run/onboarding"))).toBe(true);
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).not.toContain("/auth/login");
  });
});
