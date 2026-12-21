import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { getApiStatus } from "@/src/lib/rextora/apiStatusService";
import { denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";
import { getUnifiedRiskView } from "@/src/lib/rextora/metrics/riskService";
import { resolveRiskState } from "@/src/lib/rextora/riskEngine";
import { getRiskStatus } from "@/src/lib/rextora/riskManager";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { getAssistantStatus } from "@/src/lib/rextora/telegramAssistant";

export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  const start = Date.now();
  try {
    const api = getApiStatus();
    const telegram = getAssistantStatus();
    const settings = getRextoraSettings();
    const liveAllowed =
      settings.trading.allowLiveTrading || settings.trading.liveTradingEnabled;
    const baseRisk = getRiskStatus();
    const riskView = getUnifiedRiskView();

    return apiJsonResponse(
      {
        apiConfigured: api.configured,
        liveGateFacts: {
          futuresPermission: api.futuresPermission,
          orderPermission: api.orderPermission,
          liveAllowed,
        },
        exchangeFacts: {
          testnetEnv: api.configured.binanceTestnet,
          serviceState: api.serviceState,
          realOrderEngineConnected: api.realOrderEngineConnected,
        },
        telegramConfigured: telegram.configured,
        telegramServiceState: telegram.serviceState,
        telegramEnabled: settings.telegram.telegramEnabled,
        defaultMode: settings.trading.defaultMode,
        liveAllowed,
        liveTradingEnabled: settings.trading.liveTradingEnabled,
        allowLiveTradingFlag: settings.trading.allowLiveTrading,
        serverTpSlRequired: settings.tpSl.serverTpSlRequired,
        risk: {
          ...baseRisk,
          riskState: resolveRiskState(baseRisk),
          riskView,
        },
      },
      {
        source: "settings-bootstrap",
        cached: false,
        durationMs: Date.now() - start,
      },
    );
  } catch (error) {
    return apiErrorResponse(
      error instanceof Error
        ? error.message
        : "설정 정보를 불러오지 못했습니다.",
      Date.now() - start,
    );
  }
}
