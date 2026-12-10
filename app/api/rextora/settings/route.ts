import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { exportSettingsJson, getRextoraSettings, importSettingsJson, resetRextoraSettings, updateRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { denyUnlessPermitted, denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";
import type { RextoraSettings } from "@/src/lib/rextora/settings/settingsTypes";

export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  const start = Date.now();
  const settings = getRextoraSettings();
  return apiJsonResponse(
    {
      settings,
      secretsNotice: "API 키와 Telegram 토큰은 환경변수로만 관리됩니다. settings.json에는 비밀값을 저장하지 않습니다."
    },
    { source: "settings", cached: false, durationMs: Date.now() - start }
  );
}

export async function PUT(request: Request) {
  const denied = await denyUnlessPermitted(request, "settings:write");
  if (denied) return denied;
  const start = Date.now();
  const body = await request.json().catch(() => ({}));
  const action = body.action as string | undefined;

  if (action === "reset") {
    const settings = resetRextoraSettings();
    return apiJsonResponse({ settings }, { source: "settings-reset", cached: false, durationMs: Date.now() - start });
  }

  if (action === "export") {
    return apiJsonResponse({ json: exportSettingsJson() }, { source: "settings-export", cached: false, durationMs: Date.now() - start });
  }

  if (action === "import") {
    const result = importSettingsJson(String(body.json ?? ""));
    if (!result.ok) return apiErrorResponse(result.errors?.map((e) => e.message).join("; ") ?? "import failed", Date.now() - start, 400);
    return apiJsonResponse({ settings: result.settings }, { source: "settings-import", cached: false, durationMs: Date.now() - start });
  }

  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : undefined;
  const current = getRextoraSettings();
  const incoming = (body.settings ?? body) as Partial<RextoraSettings>;
  const wantsLive = incoming.trading?.allowLiveTrading ?? incoming.trading?.liveTradingEnabled;
  const currentlyLive = current.trading.allowLiveTrading || current.trading.liveTradingEnabled;
  if (wantsLive === true && !currentlyLive
    && (body.confirmLivePermission !== true || body.livePermissionConfirmationText !== "실전 매매 허용")) {
    return apiErrorResponse("실전 매매 허용은 별도의 확인 문구를 포함한 settings:write 요청으로만 변경할 수 있습니다. 이 설정은 Live 세션을 시작하지 않습니다.", Date.now() - start, 400);
  }

  const changed = <K extends keyof RextoraSettings>(section: K, keys: readonly string[]) => {
    const patch = incoming[section] as unknown as Record<string, unknown> | undefined;
    const before = current[section] as unknown as Record<string, unknown>;
    return keys.some((key) => patch?.[key] !== undefined && patch[key] !== before[key]);
  };
  const riskSensitiveChange = changed("trading", ["defaultLeverage", "maxLeverage", "marginType"])
    || changed("execution", ["positionSizeMode", "fixedOrderUsdt", "positionSizePct", "balancePositionPct", "maxConcurrentPositions", "defaultLeverage"])
    || changed("risk", ["maxDailyLossPct", "maxTotalLossPct", "maxConsecutiveLosses", "maxPositions", "maxPositionSizePct", "maxPositionNotionalUsdt", "maxTradesPerDay", "maxTradesPerSymbolPerDay"])
    || changed("tpSl", ["takeProfitPct", "stopLossPct", "useAtrBasedTpSl", "atrTpMultiplier", "atrSlMultiplier"]);
  const riskPatch = incoming.risk;
  const mustClearConfirmation = riskSensitiveChange && body.confirmRiskSettings !== true;
  const requestedConfirmation = body.confirmRiskSettings === true;
  const settingsPatch = {
    ...incoming,
    ...((mustClearConfirmation || requestedConfirmation || riskPatch?.riskSettingsConfirmed === true)
      ? { risk: { ...riskPatch, riskSettingsConfirmed: requestedConfirmation } }
      : {}),
  } as Partial<RextoraSettings>;
  const result = updateRextoraSettings(settingsPatch, "operator", expectedUpdatedAt);
  if (result.stale && result.settings) {
    return apiJsonResponse(
      { settings: result.settings, error: "다른 화면에서 설정이 먼저 변경되었습니다. 최신 값을 확인한 뒤 다시 저장하세요." },
      { source: "settings-save", cached: false, durationMs: Date.now() - start, ok: false },
      { status: 409 },
    );
  }
  if (!result.ok) {
    return apiErrorResponse(result.errors?.map((e) => `${e.field}: ${e.message}`).join("; ") ?? "validation failed", Date.now() - start, 400);
  }
  return apiJsonResponse({ settings: result.settings }, { source: "settings-save", cached: false, durationMs: Date.now() - start });
}
