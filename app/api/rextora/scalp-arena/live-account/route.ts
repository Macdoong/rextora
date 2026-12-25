import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { getConfig } from "@/src/lib/rextora/config";
import { isExternalSideEffectBlocked } from "@/src/lib/rextora/storage/externalSideEffectGuard";
import { evaluateLiveSafetyGate } from "@/src/lib/rextora/liveSafetyGate";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { applyArenaLivePreferences } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { getServerTpSlReadiness, initializeServerTpSlManagerReadiness } from "@/src/lib/rextora/serverTpSlReadiness";
import { getArenaLiveAccountBindingHash, getArenaLiveAccountSnapshot } from "@/src/lib/rextora/scalpArena/liveAccount";
import { getArenaLiveSession, publicArenaLiveSession, reconcileArenaLiveSession } from "@/src/lib/rextora/scalpArena/liveSessionStore";
import { getFuturesLeverageBracketsReadOnly, getFuturesSymbolConfigurationReadOnly, getOpenOrders, getOrderByClientOrderIdReadOnly } from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { validateSettings } from "@/src/lib/rextora/settings/settingsValidation";
import { recoverArenaLiveProtection } from "@/src/lib/rextora/scalpArena/liveProtectionRecovery";
import { readArenaSettings } from "@/src/lib/rextora/scalpArena/store";
import { arenaLivePreferencesFromSnapshot, type ArenaLivePreferences } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { evaluateArenaLiveSymbolReadiness, isMarginModeSupportedByAccount } from "@/src/lib/rextora/scalpArena/liveLeverageConfiguration";

export const dynamic = "force-dynamic";

/** Authenticated Binance account snapshot plus server-derived Live capabilities. */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const url = new URL(request.url);
  const readOnly = url.searchParams.get("readOnly") === "true";
  const symbol = (url.searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 USDⓈ-M 심볼이 필요합니다.", Date.now() - started, 400);
  const [snapshot, symbolConfigurationResult, leverageBracketResult] = await Promise.all([
    getArenaLiveAccountSnapshot(),
    getFuturesSymbolConfigurationReadOnly(symbol),
    getFuturesLeverageBracketsReadOnly(symbol),
  ]);
  const currentProtectionReadiness = getServerTpSlReadiness();
  // Initialization is a local readiness check plus read-only exchangeInfo
  // retrieval. It never places, cancels, or recovers an order. Running this
  // safe check here avoids a cold-process false blocker while preserving the
  // readOnly contract: session reconciliation and protection recovery below
  // remain strictly disabled for readOnly requests.
  const protectionReadiness = snapshot.status === "connected"
    ? currentProtectionReadiness.managerReady
      ? currentProtectionReadiness
      : await initializeServerTpSlManagerReadiness()
    : currentProtectionReadiness;
  const settings = getRextoraSettings();
  const config = getConfig();
  let session = getArenaLiveSession(auth.user.userId);
  const recoveryObservedAt = snapshot.observedAt ? Date.parse(snapshot.observedAt) : Number.NaN;
  const recoveryAgeMs = Date.now() - recoveryObservedAt;
  const recoveryBindingHash = getArenaLiveAccountBindingHash();
  const recoverySnapshotComplete = snapshot.status === "connected" && Boolean(snapshot.account)
    && Number.isFinite(recoveryObservedAt) && recoveryAgeMs >= -5_000 && recoveryAgeMs <= 30_000
    && snapshot.sources?.positions === "available" && snapshot.sources.openOrders === "available"
    && snapshot.sources.protectiveOrders === "available"
    && Boolean(session && recoveryBindingHash && session.accountOwnership.credentialBindingHash === recoveryBindingHash);
  if (
    !readOnly &&
    session?.status === "recovery_required" &&
    recoverySnapshotComplete &&
    config.live?.approved === true &&
    !config.binance.testnet &&
    !isExternalSideEffectBlocked("exchange_api")
  ) {
    const [openOrders, pendingOrderResults] = await Promise.all([
      session.pendingOrderIdentifiers.length ? getOpenOrders() : Promise.resolve(null),
      Promise.all(session.pendingOrderIdentifiers.map(async (pending) => {
        const result = await getOrderByClientOrderIdReadOnly(pending.symbol, pending.clientOrderId);
        if (!result.ok || !result.data) return null;
        const isOpen = result.data.status === "NEW" || result.data.status === "PARTIALLY_FILLED";
        return {
          clientOrderId: result.data.clientOrderId ?? pending.clientOrderId,
          symbol: result.data.symbol,
          status: result.data.status,
          executedQuantity: Number(result.data.executedQty),
          averagePrice: Number(result.data.avgPrice),
          orderId: result.data.orderId,
          isOpen,
        };
      })),
    ]);
    session = reconcileArenaLiveSession({
      ownerUserId: auth.user.userId,
      environment: config.binance.testnet ? "testnet" : "mainnet",
      accountBindingHash: recoveryBindingHash,
      positions: snapshot.account!.positions.map((position) => ({
        symbol: position.symbol,
        positionSide: position.positionSide,
        quantity: position.quantity,
        entryPrice: position.entryPrice,
        protection: position.protection === "verified" ? "verified" as const : "missing" as const,
        protectionOrderIds: position.protectionOrderIds,
      })),
      ordersAvailable: snapshot.sources?.openOrders === "available" && snapshot.sources?.protectiveOrders === "available"
        && (!session.pendingOrderIdentifiers.length || openOrders?.ok === true),
      pendingOrderResults: pendingOrderResults.filter((item): item is NonNullable<typeof item> => item != null).map((item) => ({
        ...item,
        isOpen: item.isOpen || Boolean(openOrders?.data?.some((open) => open.clientOrderId === item.clientOrderId)),
      })),
    });
  }
  const latestProtectionIntent = session?.protectionIntents?.slice().reverse().find((intent) => intent.recoveryStatus !== "POSITION_CLOSED");
  if (!readOnly && session && latestProtectionIntent && recoverySnapshotComplete
    && (session.status === "recovery_required" || latestProtectionIntent.recoveryStatus !== "VERIFIED")) {
    const binding = recoveryBindingHash;
    if (binding) {
      await recoverArenaLiveProtection({
        ownerUserId: auth.user.userId,
        sessionId: session.id,
        accountBindingHash: binding,
        environment: config.binance.testnet ? "testnet" : "mainnet",
      });
      session = getArenaLiveSession(auth.user.userId);
    }
  }
  const hasStartPermission = roleHasPermission(auth.user.role, "live:start");
  const hasClosePermission = roleHasPermission(auth.user.role, "live:emergency_stop");
  const currentAccountBindingHash = getArenaLiveAccountBindingHash();
  const accountBindingMatches = Boolean(session && currentAccountBindingHash
    && session.accountOwnership.credentialBindingHash === currentAccountBindingHash);
  const isArenaTrackedPosition = (position: { symbol: string; positionSide: string }) => Boolean(accountBindingMatches
    && session?.trackedPositions.some((tracked) => tracked.symbol === position.symbol
      && (tracked.positionSide === position.positionSide || tracked.positionSide === "BOTH")));
  const accountForUi = snapshot.account ? {
    ...snapshot.account,
    positions: snapshot.account.positions.map((position) => ({ ...position, arenaTracked: isArenaTrackedPosition(position) })),
  } : undefined;
  let activeArenaPreferences: ArenaLivePreferences | null = null;
  try { activeArenaPreferences = readArenaSettings(auth.user.userId).livePreferences ?? null; }
  catch { /* Corrupt/unreadable preferences remain unknown and cannot authorize a mode change. */ }
  if (session) {
    try { activeArenaPreferences = arenaLivePreferencesFromSnapshot(session.approvedRiskConfiguration) ?? activeArenaPreferences; }
    catch { /* A legacy/incomplete snapshot is not permission to invent a setting. */ }
  }
  const arenaSettingsReady = Boolean(activeArenaPreferences);
  const liveSettings = activeArenaPreferences ? applyArenaLivePreferences(settings, activeArenaPreferences) : settings;
  if (activeArenaPreferences) {
    // Readiness preview uses the same owner-scoped settings that activation
    // will snapshot. The actual one-checkbox approval remains mandatory on POST.
    liveSettings.trading.allowLiveTrading = true;
    liveSettings.trading.liveTradingEnabled = true;
    liveSettings.risk.riskSettingsConfirmed = true;
  }
  const requestedMarginType = activeArenaPreferences?.marginType === "ISOLATED" || activeArenaPreferences?.marginType === "CROSSED"
    ? activeArenaPreferences.marginType : null;
  const requestedLeverage = activeArenaPreferences?.requestedLeverage ?? null;
  const symbolConfiguration = symbolConfigurationResult.ok && symbolConfigurationResult.data?.symbol === symbol
    ? symbolConfigurationResult.data : null;
  const symbolBracket = leverageBracketResult.ok && leverageBracketResult.data?.symbol === symbol
    ? leverageBracketResult.data : null;
  const firstBracket = symbolBracket?.brackets.slice().sort((left, right) => left.bracket - right.bracket)[0];
  const symbolMaximum = firstBracket && Number.isSafeInteger(firstBracket.initialLeverage) && firstBracket.initialLeverage > 0
    ? firstBracket.initialLeverage : null;
  const exchangeMarginType = symbolConfiguration?.marginType === "ISOLATED" || symbolConfiguration?.marginType === "CROSSED"
    ? symbolConfiguration.marginType : null;
  const marginCompatibility = requestedMarginType && snapshot.account
    ? isMarginModeSupportedByAccount(snapshot.account.multiAssetsMargin, requestedMarginType)
    : null;
  const symbolReadiness = evaluateArenaLiveSymbolReadiness({
    requestedLeverage,
    exchangeLeverage: symbolConfiguration?.leverage ?? null,
    globalMaximum: Number.isFinite(settings.trading.maxLeverage) ? settings.trading.maxLeverage : null,
    symbolMaximum,
    requestedMarginType,
    exchangeMarginType,
    multiAssetsMargin: snapshot.account?.multiAssetsMargin ?? null,
  });
  const symbolPreparationPermitted = Boolean(symbolConfiguration && symbolBracket
    && Number.isSafeInteger(requestedLeverage) && requestedLeverage! >= 1
    && Number.isFinite(settings.trading.maxLeverage) && requestedLeverage! <= settings.trading.maxLeverage
    && symbolMaximum != null && requestedLeverage! <= symbolMaximum
    && marginCompatibility?.supported);
  const snapshotAt = snapshot.observedAt ? Date.parse(snapshot.observedAt) : Number.NaN;
  const snapshotAgeMs = Date.now() - snapshotAt;
  const accountFresh = snapshot.status === "connected" && Number.isFinite(snapshotAgeMs)
    && snapshotAgeMs >= -5_000 && snapshotAgeMs <= 30_000;
  const settingsValid = arenaSettingsReady && validateSettings(liveSettings).ok;
  const gate = evaluateLiveSafetyGate({ mode: "LIVE", readinessOnly: true, executionSettings: liveSettings });
  const reasons = [...gate.blockedReasons];
  if (config.binance.testnet) reasons.push("Binance 연결이 Testnet이므로 실전 주문을 허용하지 않습니다.");
  if (!arenaSettingsReady) reasons.push("Arena Live 거래 설정을 저장해야 합니다.");
  if (!protectionReadiness.managerReady && settings.tpSl.serverTpSlRequired) reasons.push(protectionReadiness.reason);
  if (snapshot.account?.accountConfigurationCanTrade === false) reasons.push("Binance Futures 계정 설정(/fapi/v1/accountConfig)의 canTrade=false입니다. 계정 capability가 거래를 허용하지 않습니다.");
  if (snapshot.account?.accountCapabilityContradictory) reasons.push("문서화된 Binance Futures 계정 capability 응답이 서로 달라 신규 진입을 차단했습니다. 계정 상태를 확인하세요.");
  if (snapshot.account?.canTrade !== true && snapshot.account?.accountConfigurationCanTrade !== false && !snapshot.account?.accountCapabilityContradictory) reasons.push("Binance accountConfig.canTrade를 확인할 수 없어 신규 진입을 차단합니다.");
  if (snapshot.apiOrderPermission === "disabled") reasons.push("Binance API Restrictions의 enableFutures=false입니다. API Management에서 해당 키의 Futures 권한을 확인하세요.");
  else if (snapshot.apiOrderPermission === "authentication_failed") reasons.push(`API Restrictions 인증 또는 IP 확인이 실패했습니다${snapshot.apiOrderPermissionFailure === "authentication" ? " (Binance 인증 오류)" : ""}. 이 키의 Futures 주문 권한은 확인되지 않았으며, API key/IP 설정을 확인하세요.`);
  else if (snapshot.apiOrderPermission !== "enabled") reasons.push("ORDER_PERMISSION_UNVERIFIED · API Futures 권한을 읽기 전용 API Restrictions에서 확인하지 못했습니다. Binance API Management의 Futures 권한을 확인하세요. 실제 주문 검증은 수행하지 않았습니다.");
  if (marginCompatibility && !marginCompatibility.supported) reasons.push(marginCompatibility.reason);
  if (!symbolPreparationPermitted) reasons.push("저장한 심볼 레버리지·증거금 요청을 검증할 현재 Binance symbolConfig와 종목 한도가 필요합니다.");
  if (!snapshot.account) reasons.push("인증된 계좌 스냅샷을 사용할 수 없습니다.");
  if (snapshot.account?.openPositionCount) reasons.push("기존 실제 포지션이 있어 신규 진입은 차단됩니다.");
  if (snapshot.account?.openOrderCount) reasons.push("일반 주문 또는 보호 주문이 남아 있어 신규 세션 승인을 할 수 없습니다.");
  if (snapshot.account?.positions.some((position) => !isArenaTrackedPosition(position))) reasons.push("Arena가 이 계정 세션에서 추적하지 않는 포지션은 자동 채택하거나 Arena에서 종료하지 않습니다. 기존 포지션 관리 경로를 사용하세요.");
  if (snapshot.account?.openPositionCount && !hasClosePermission) reasons.push("실제 포지션은 있지만 현재 계정에 Live 안전 종료 권한이 없습니다.");
  if (!hasStartPermission) reasons.push("계정에 Live 세션 실행 권한이 없습니다.");
  if (!settingsValid) reasons.push("설정된 위험·거래 한도가 유효하지 않습니다.");
  if (!session) reasons.push("신규 노출 전에 Live 세션을 명시적으로 시작해야 합니다.");
  if (session?.status === "recovery_required") reasons.push(session.recoveryMessage ?? "서버 재시작 후 거래소 상태 대조가 필요합니다.");
  const newExposureBlockReasons = [...reasons];
  if (!accountFresh) newExposureBlockReasons.push("인증 계좌 스냅샷이 없거나 30초를 초과해 오래되었습니다. 계좌를 새로고침하세요.");
  newExposureBlockReasons.push(...symbolReadiness.reasons);
  const recoveryReauthorizationPermitted = Boolean(session?.status === "recovery_required" && session.recoveryStatus === "verified"
    && snapshot.account?.openPositionCount === 0 && snapshot.account.openOrderCount === 0 && session.executionState === "idle");
  const sessionStartPermitted = Boolean(snapshot.status === "connected" && snapshot.account?.canTrade && snapshot.apiOrderPermission === "enabled"
    && hasStartPermission && !config.binance.testnet && settingsValid
    && snapshot.account.openPositionCount === 0 && snapshot.account.openOrderCount === 0
    && (!session || recoveryReauthorizationPermitted)
    && symbolPreparationPermitted && (!liveSettings.tpSl.serverTpSlRequired || protectionReadiness.managerReady) && gate.passed);
  const newExposurePermitted = Boolean(accountFresh && snapshot.account?.canTrade && snapshot.apiOrderPermission === "enabled"
    && snapshot.account.openPositionCount === 0 && snapshot.account.openOrderCount === 0 && session?.status === "active" && session.authorizationScope === "new_exposure_and_close"
    && session.recoveryStatus === "ready" && session.executionState === "idle" && hasStartPermission
    && !config.binance.testnet && settingsValid
    && (!liveSettings.tpSl.serverTpSlRequired || protectionReadiness.managerReady)
    && gate.passed && symbolReadiness.permitted);
  const positionClosurePermitted = Boolean(snapshot.status === "connected" && snapshot.account?.positions.some(isArenaTrackedPosition)
    && hasClosePermission && !config.binance.testnet);
  return apiJsonResponse({
    ...snapshot,
    readOnly,
    ...(accountForUi ? { account: accountForUi } : {}),
    liveModeSelectable: true,
    accountConnected: snapshot.status === "connected",
    liveSessionAuthorized: Boolean(session?.status === "active" && session.authorizationScope === "new_exposure_and_close"),
    sessionRecoveryRequired: session?.status === "recovery_required",
    sessionRecoveryStatus: session?.recoveryStatus ?? null,
    sessionRecoveryMessage: session?.recoveryMessage ?? null,
    liveExecutionReady: newExposurePermitted,
    liveExecutionEnabled: newExposurePermitted,
    newExposurePermitted,
    newExposureBlockReasons: Array.from(new Set(newExposureBlockReasons)),
    positionClosurePermitted,
    sessionStartPermitted,
    sessionEndPermitted: Boolean(snapshot.status === "connected" && snapshot.account?.openPositionCount === 0
      && snapshot.account.openOrderCount === 0 && session && session.trackedPositions.length === 0 && session.executionState === "idle"
      && (session.status === "active" || session.recoveryStatus === "verified")),
    executionPendingOrUncertain: session?.executionState === "pending_or_uncertain",
    liveEnvironment: config.binance.testnet ? "testnet" as const : "mainnet" as const,
    session: publicArenaLiveSession(session),
    capabilityBlockReasons: Array.from(new Set(reasons)),
    protectionReady: protectionReadiness.managerReady,
    closePermission: hasClosePermission,
    riskSettings: {
      confirmed: liveSettings.risk.riskSettingsConfirmed,
      liveAllowed: liveSettings.trading.allowLiveTrading || liveSettings.trading.liveTradingEnabled,
      orderSizeMode: liveSettings.execution.positionSizeMode,
      orderSize: liveSettings.execution.positionSizeMode === "BALANCE_PERCENT" ? liveSettings.execution.positionSizePct : liveSettings.execution.fixedOrderUsdt,
      maxPositionNotionalUsdt: liveSettings.risk.maxPositionNotionalUsdt,
      maxPositionSizePct: liveSettings.risk.maxPositionSizePct,
      maxDailyLossPct: liveSettings.risk.maxDailyLossPct,
      maxTotalLossPct: liveSettings.risk.maxTotalLossPct,
      maxLeverage: settings.trading.maxLeverage,
      takeProfitPct: liveSettings.tpSl.takeProfitPct,
      stopLossPct: liveSettings.tpSl.stopLossPct,
      protectionRequired: liveSettings.tpSl.serverTpSlRequired,
    },
    configurationReadiness: {
      accountTradingCapability: snapshot.account ? {
        futuresAccountV2CanTrade: snapshot.account.futuresAccountV2CanTrade,
        accountConfigurationCanTrade: snapshot.account.accountConfigurationCanTrade,
        contradictory: snapshot.account.accountCapabilityContradictory,
        combinedCanTrade: snapshot.account.canTrade,
      } : null,
      apiOrderPermission: snapshot.apiOrderPermission ?? "unverified",
      multiAssetsMargin: snapshot.account?.multiAssetsMargin ?? null,
      positionMode: snapshot.account?.positionMode ?? null,
      requestedLeverage,
      requestedMarginType,
      marginModeCompatible: marginCompatibility?.supported ?? null,
      marginModeReason: marginCompatibility?.reason ?? "Arena 저장 증거금 방식 또는 인증 계정 자산 모드를 확인할 수 없습니다.",
      symbol,
      exchangeLeverage: symbolConfiguration?.leverage ?? null,
      globalLeverageMaximum: Number.isFinite(settings.trading.maxLeverage) ? settings.trading.maxLeverage : null,
      exchangeSymbolMaximum: symbolMaximum,
      exchangeMarginType,
      leverageMatches: symbolReadiness.leverageMatches,
      marginMatches: symbolReadiness.marginMatches,
      symbolConfigurationAvailable: Boolean(symbolConfiguration && symbolBracket),
      newExposurePermitted: accountFresh && symbolReadiness.permitted && newExposurePermitted,
      newExposureBlockReasons: Array.from(new Set(newExposureBlockReasons)),
      observedAt: symbolConfigurationResult.observedAt && leverageBracketResult.observedAt
        ? new Date(Math.min(symbolConfigurationResult.observedAt, leverageBracketResult.observedAt)).toISOString()
        : null,
      actualOrderExecutionVerified: false,
    },
    message: newExposurePermitted
      ? "실전 세션이 승인되어 신규 노출이 허용됩니다. 실제 계좌 데이터와 보호 상태를 계속 확인합니다."
      : newExposureBlockReasons[0] ?? (session ? "실전 세션은 실행 중이나 신규 진입 조건을 충족하지 않습니다." : "Live 모드는 선택 가능하며 읽기 전용 계좌를 확인할 수 있습니다. 주문에는 별도의 명시적 세션 승인이 필요합니다."),
  }, { source: "scalp-arena-live-account", cached: false, durationMs: Date.now() - started });
}
