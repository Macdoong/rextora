// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { FirstRunOnboarding } from "../components/rextora/firstRun/FirstRunOnboarding";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("first-run unreadable evidence presentation", () => {
  it("shows the unavailable state instead of offering demo or new-research onboarding", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      json: async () => ({
        ok: true,
        data: {
          status: {
            mode: "UNAVAILABLE",
            evidenceReadStatus: "unavailable",
            recommendedAction: "none",
            messagesKo: ["저장된 연구 근거 일부를 읽지 못해 현재 데이터가 비어 있는지 판단할 수 없습니다."],
          },
        },
      }),
    })));

    render(<FirstRunOnboarding forceShow />);

    expect(await screen.findByTestId("first-run-evidence-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("first-run-onboarding")).toBeNull();
    expect(screen.queryByTestId("first-run-demo-cta")).toBeNull();
    expect(screen.queryByTestId("first-run-real-cta")).toBeNull();
  });
});
