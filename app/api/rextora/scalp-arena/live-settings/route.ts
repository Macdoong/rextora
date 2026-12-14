import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { ensureArenaLivePreferences, readArenaSettings, saveArenaLivePreferences } from "@/src/lib/rextora/scalpArena/store";
import { applyArenaLivePreferences } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { arenaRequestOwner } from "@/src/lib/rextora/scalpArena/requestScope";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  try {
    const ownerUserId = arenaRequestOwner(auth.user.userId, new URL(request.url).searchParams.get("isolation"));
    const global = getRextoraSettings();
    const settings = ensureArenaLivePreferences(ownerUserId, global);
    if (!settings.livePreferences) throw new Error("ARENA_LIVE_SETTINGS_MISSING");
    const effective = applyArenaLivePreferences(global, settings.livePreferences);
    return apiJsonResponse({
      revision: settings.livePreferencesRevision ?? settings.revision,
      updatedAt: settings.updatedAt,
      preferences: settings.livePreferences,
      effective: {
        positionSizeMode: effective.execution.positionSizeMode,
        fixedOrderUsdt: effective.execution.fixedOrderUsdt,
        positionSizePct: effective.execution.positionSizePct,
        requestedLeverage: effective.execution.defaultLeverage,
        marginType: effective.trading.marginType,
        takeProfitPct: effective.tpSl.takeProfitPct,
        stopLossPct: effective.tpSl.stopLossPct,
        useAtrBasedTpSl: effective.tpSl.useAtrBasedTpSl,
        atrTpMultiplier: effective.tpSl.atrTpMultiplier,
        atrSlMultiplier: effective.tpSl.atrSlMultiplier,
        risk: {
          maxPositionNotionalUsdt: effective.risk.maxPositionNotionalUsdt,
          maxPositionSizePct: effective.risk.maxPositionSizePct,
          maxPositions: effective.risk.maxPositions,
          maxConcurrentPositions: effective.execution.maxConcurrentPositions,
          maxDailyLossPct: effective.risk.maxDailyLossPct,
          maxTotalLossPct: effective.risk.maxTotalLossPct,
          maxConsecutiveLosses: effective.risk.maxConsecutiveLosses,
          maxTradesPerDay: effective.risk.maxTradesPerDay,
        },
      },
      authorization: {
        liveAllowed: global.trading.allowLiveTrading || global.trading.liveTradingEnabled,
        riskSettingsConfirmed: global.risk.riskSettingsConfirmed,
        configuredGlobalMaxLeverage: global.trading.maxLeverage,
      },
      globalHardCeilings: {
        maxPositionNotionalUsdt: global.risk.maxPositionNotionalUsdt,
        maxPositionSizePct: global.risk.maxPositionSizePct,
        maxPositions: global.risk.maxPositions,
        maxConcurrentPositions: global.execution.maxConcurrentPositions,
        maxDailyLossPct: global.risk.maxDailyLossPct,
        maxTotalLossPct: global.risk.maxTotalLossPct,
        maxConsecutiveLosses: global.risk.maxConsecutiveLosses,
        maxTradesPerDay: global.risk.maxTradesPerDay,
      },
      applicability: "다음 Arena Live 진입부터 적용 · 열린 포지션/승인 스냅샷은 변경하지 않음",
    }, { source: "arena-live-settings", durationMs: 0, cached: false });
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "Arena Live 설정을 읽지 못했습니다.", 0, 500);
  }
}

export async function PUT(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null) as {
    expectedRevision?: number; preferences?: Record<string, unknown>;
  } | null;
  if (!body?.preferences || !Number.isInteger(body.expectedRevision)) return apiErrorResponse("Arena Live 설정과 저장 기준 버전이 필요합니다.", 0, 400);
  try {
    const ownerUserId = arenaRequestOwner(auth.user.userId, new URL(request.url).searchParams.get("isolation"));
    const global = getRextoraSettings();
    if (typeof body.preferences.requestedLeverage === "number" && body.preferences.requestedLeverage > global.trading.maxLeverage) {
      return apiErrorResponse(`요청 레버리지는 공용 Rextora 최대 레버리지 ${global.trading.maxLeverage}x를 넘을 수 없습니다.`, 0, 400);
    }
    const currentRecord = ensureArenaLivePreferences(ownerUserId, global);
    const saved = saveArenaLivePreferences({
      ownerUserId,
      patch: body.preferences,
      expectedRevision: body.expectedRevision!,
      now: Date.now(),
      current: currentRecord.livePreferences!,
    });
    if (saved.status === "conflict") return apiJsonResponse({ conflict: true, revision: saved.settings.livePreferencesRevision ?? saved.settings.revision, preferences: saved.settings.livePreferences }, { source: "arena-live-settings", durationMs: 0, cached: false, ok: false }, { status: 409 });
    if (saved.status === "invalid") return apiJsonResponse({ issues: saved.issues }, { source: "arena-live-settings", durationMs: 0, cached: false, ok: false }, { status: 400 });
    return apiJsonResponse({ revision: saved.settings.livePreferencesRevision ?? saved.settings.revision, updatedAt: saved.settings.updatedAt, preferences: saved.settings.livePreferences, applicability: "다음 Arena Live 진입부터 적용 · Live 권한, 거래소 레버리지/증거금, 세션 시작은 별도 작업" }, { source: "arena-live-settings", durationMs: 0, cached: false });
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "Arena Live 설정을 저장하지 못했습니다.", 0, 500);
  }
}
