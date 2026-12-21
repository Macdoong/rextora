// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import RiskOperatorPage from "../app/risk/page";

vi.mock("../components/rextora/shell/OperatorPageContext", () => ({
  useSetOperatorPageContext: vi.fn(),
}));
vi.mock("../components/rextora/risk/RiskOperatorWorkbench", () => ({
  RiskOperatorWorkbench: () => <p>위험 검토 데이터 준비됨</p>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("does not render an unverified risk snapshot, and supports retry after an HTTP error", async () => {
  let available = false;
  const fetchMock = vi.fn(async (url: string) => {
    const failed = !available && url.endsWith("/live/readiness");
    return {
      ok: !failed,
      json: async () => failed ? { ok: false } : { ok: true, data: {} },
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<RiskOperatorPage />);
  expect((await screen.findByRole("alert")).textContent).toContain("위험 한도와 실전 허용 상태를 확인하지 못했습니다.");
  expect(screen.queryByText("위험 검토 데이터 준비됨")).toBeNull();

  available = true;
  fireEvent.click(screen.getByRole("button", { name: "다시 조회" }));
  expect(await screen.findByText("위험 검토 데이터 준비됨")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(6);
});
