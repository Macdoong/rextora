// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SettingsTabs } from "../components/rextora/settings/SettingsTabs";
import { createDefaultSettings } from "../src/lib/rextora/settings/defaultSettings";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsTabs explicit Live and risk confirmation", () => {
  it("requires the explicit phrase and sends independent permission confirmations without starting Live", async () => {
    let persisted = createDefaultSettings();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          settings: ReturnType<typeof createDefaultSettings>;
          confirmLivePermission?: boolean;
          livePermissionConfirmationText?: string;
          confirmRiskSettings?: boolean;
        };
        persisted = {
          ...body.settings,
          trading: {
            ...body.settings.trading,
            liveTradingEnabled: body.settings.trading.allowLiveTrading,
          },
          risk: {
            ...body.settings.risk,
            riskSettingsConfirmed: body.confirmRiskSettings === true
              ? true
              : persisted.risk.riskSettingsConfirmed,
          },
        };
        return { ok: true, json: async () => ({ ok: true, data: { settings: persisted } }) };
      }
      return { ok: true, json: async () => ({ ok: true, data: { settings: persisted, secretsNotice: "" } }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = render(<SettingsTabs initialCategory="trading" hideTabBar />);
    const livePermission = await screen.findByRole("checkbox", { name: /실전 거래 허용/ });
    fireEvent.click(livePermission);
    fireEvent.click(screen.getByRole("button", { name: "저장", exact: true }));
    await waitFor(() => expect(screen.getByText(/확인 문구.*실전 매매 허용/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1); // initial GET only

    fireEvent.change(screen.getByTestId("settings-live-permission-confirmation"), {
      target: { value: "실전 매매 허용" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /위험 한도 검토 확인/ }));
    fireEvent.click(screen.getByRole("button", { name: "저장", exact: true }));

    await waitFor(() => expect(screen.getByText("설정이 저장되었습니다.")).toBeTruthy());
    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(putCall).toBeDefined();
    const payload = JSON.parse(String(putCall?.[1]?.body));
    expect(payload).toMatchObject({
      confirmLivePermission: true,
      livePermissionConfirmationText: "실전 매매 허용",
      confirmRiskSettings: true,
      settings: { trading: { allowLiveTrading: true }, risk: {} },
    });
    expect(persisted.trading.allowLiveTrading).toBe(true);
    expect(persisted.trading.liveTradingEnabled).toBe(true);
    expect(persisted.risk.riskSettingsConfirmed).toBe(true);
    expect(fetchMock.mock.calls.every(([url]) => url === "/api/rextora/settings")).toBe(true);

    view.unmount();
    render(<SettingsTabs initialCategory="trading" hideTabBar />);
    expect((await screen.findByRole("checkbox", { name: /실전 거래 허용/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("settings-risk-confirmation") as HTMLInputElement).checked).toBe(false);
  });
});
