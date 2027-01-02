import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { getFuturesAccountBalanceReadOnly, getFuturesCommissionRateReadOnly, getFuturesFeeBurnStatusReadOnly, getFuturesLeverageBracketsReadOnly, getSpotTickerPriceReadOnly } from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { explainArena } from "@/src/lib/rextora/scalpArena/arenaExplain";
import { gradeArena } from "@/src/lib/rextora/scalpArena/grade";
import {
  closeArena,
  cancelPendingArenaPaperOrder,
  configureArena,
  createArenaSession,
  endArena,
  enterArena,
  skipArena,
  updateProtection,
  viewArena,
} from "@/src/lib/rextora/scalpArena/sessionEngine";
import { arenaMarketHubDebug, dropArenaMarketSocketsForLab } from "@/src/lib/rextora/scalpArena/marketHub";
import { newPracticeContext, validGameplay, validScenario } from "@/src/lib/rextora/scalpArena/practice";
import { buildPaperFeeAssumption } from "@/src/lib/rextora/scalpArena/paperFeeAssumption";
import { arenaRequestOwner, canStartArenaSyntheticSession } from "@/src/lib/rextora/scalpArena/requestScope";
import { releaseArenaSessionFeed, syncArenaSession } from "@/src/lib/rextora/scalpArena/sync";
import { startArenaSupervisor } from "@/src/lib/rextora/scalpArena/supervisor";
import { admitAndTrackExecution, trackMaintenanceSafeWork } from "@/src/lib/rextora/runtimeMaintenanceGate";
import { arenaSessionEndBlockReason } from "@/src/lib/rextora/scalpArena/sessionEndGuard";
import { arenaConfigurationFromSession, mergeArenaTradeConfiguration, validateArenaTradeConfiguration } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { arenaSavedParameterDetails, arenaSavedStrategyEligibility, bindArenaSavedStrategy, bindProductionVirtualStrategy, productionVirtualStrategyEligibility, savedArenaStrategyEnabled } from "@/src/lib/rextora/scalpArena/savedStrategy";
import { getStrategyById, getStrategyByIdReadOnly, isEmptyStrategyStoreReadOnly, listStrategies, listStrategiesReadOnlyPage } from "@/src/lib/rextora/strategy/strategyStore";
import type { StoredStrategyV1 } from "@/src/lib/rextora/strategy/definition/bridge";
import { descriptionHasLibraryArchive } from "@/src/lib/rextora/strategy/libraryArchive";
import {
  archiveArenaSession,
  readArenaHistory,
  readArenaSettings,
  readArenaSession,
  saveArenaSettingsDefaults,
  withArenaUserLock,
  writeArenaSession,
} from "@/src/lib/rextora/scalpArena/store";
import type { ActionResult, ArenaFixture, ArenaMode, Side } from "@/src/lib/rextora/scalpArena/types";

export const dynamic = "force-dynamic";

async function refreshPaperLiquidationTiers(session: ReturnType<typeof readArenaSession>, symbols: string[], now: number): Promise<void> {
  if (!session || session.mode !== "live_paper" || session.paperLiquidationVersion !== 1) return;
  session.paperLeverageBrackets ??= {};
  for (const symbol of [...new Set(symbols.map((item) => item.toUpperCase()))]) {
    const prior = session.paperLeverageBrackets[symbol];
    if (prior && now >= prior.observedAt && now - prior.observedAt < 5 * 60_000) continue;
    const result = await getFuturesLeverageBracketsReadOnly(symbol);
    if (result.ok && result.data) {
      session.paperLeverageBrackets[symbol] = {
        observedAt: result.observedAt ?? now,
        ...(result.data.notionalCoef == null ? {} : { notionalCoefficient: result.data.notionalCoef }),
        brackets: result.data.brackets.map((bracket) => ({
          bracket: bracket.bracket,
          notionalFloor: bracket.notionalFloor,
          notionalCap: bracket.notionalCap,
          maintMarginRatio: bracket.maintMarginRatio,
          cum: bracket.cum,
        })),
      };
    }
  }
}

startArenaSupervisor();

function fixturesEnabled(): boolean {
  return process.env.REXTORA_ARENA_FIXTURES === "1";
}

function modeOf(value: unknown): ArenaMode {
  return value === "virtual" ? "virtual" : "live_paper";
}

async function readPaperFeeAssumption(symbol: string, now: number) {
  const [commission, feeBurn] = await Promise.all([
    getFuturesCommissionRateReadOnly(symbol),
    getFuturesFeeBurnStatusReadOnly(now),
  ]);
  if (!commission.ok || !commission.data || !feeBurn.ok || !feeBurn.data) return null;
  const takerRate = Number(commission.data.takerCommissionRate);
  if (!feeBurn.data.feeBurn) return buildPaperFeeAssumption({ symbol, takerRate, feeBurnEnabled: false, observedAt: feeBurn.observedAt ?? now });

  const [balances, price] = await Promise.all([
    getFuturesAccountBalanceReadOnly(),
    getSpotTickerPriceReadOnly("BNBUSDT"),
  ]);
  if (!balances.ok || !balances.data || !price.ok || !price.data) return null;
  const bnb = balances.data.find((item) => item.asset === "BNB");
  const bnbAvailableBalance = bnb ? Number(bnb.availableBalance) : 0;
  if (!Number.isFinite(bnbAvailableBalance)) return null;
  return buildPaperFeeAssumption({
    symbol,
    takerRate,
    feeBurnEnabled: true,
    bnbAvailableBalance,
    bnbUsdtPrice: price.data.price,
    observedAt: Math.min(commission.observedAt ?? now, feeBurn.observedAt ?? now, balances.observedAt ?? now, price.observedAt ?? now),
  });
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const url = new URL(request.url);
  const mode = modeOf(url.searchParams.get("mode"));
  const ownerUserId = arenaRequestOwner(auth.user.userId, url.searchParams.get("isolation"));
  const isolation = url.searchParams.get("isolation");
  const productionVirtualAvailable = !isolation && roleHasPermission(auth.user.role, "paper:operate");
  const savedStrategyAvailable = mode === "virtual" && (productionVirtualAvailable || savedArenaStrategyEnabled()
    && canStartArenaSyntheticSession(fixturesEnabled(), isolation));
  if (url.searchParams.get("savedStrategyOptions") === "1") {
    if (!savedStrategyAvailable) return apiErrorResponse("격리 가상 실행에서만 저장 전략을 조회할 수 있습니다.", Date.now() - started, 403);
    let records: StoredStrategyV1[];
    let nextCursor: string | null = null;
    try {
      if (productionVirtualAvailable && !url.searchParams.get("cursor") && isEmptyStrategyStoreReadOnly()) {
        records = [];
      } else if (productionVirtualAvailable) {
        const page = listStrategiesReadOnlyPage({ maxIndexRows: 20, cursor: url.searchParams.get("cursor") });
        records = page.items;
        nextCursor = page.nextCursor;
      } else records = listStrategies() as StoredStrategyV1[];
    } catch { return apiErrorResponse("저장 전략 목록을 읽기 전용으로 확인할 수 없습니다.", Date.now() - started, 503); }
    const options = records.filter((s) => s.ownerUserId === auth.user.userId && !descriptionHasLibraryArchive(s.description)).map((s) => {
      const eligibility = productionVirtualAvailable ? productionVirtualStrategyEligibility(s, auth.user.userId) : arenaSavedStrategyEligibility(s, auth.user.userId);
      return { id: s.id, name: s.displayName || s.displayAlias || s.name, paramsHash: s.paramsHash,
        version: s.version ?? null, strategyHash: s.strategyHash ?? null, timeframe: s.timeframe, compatible: eligibility.ok,
        symbols: eligibility.ok ? eligibility.symbols : [], reason: eligibility.ok ? null : eligibility.reason,
        ...(eligibility.ok ? { parameters: arenaSavedParameterDetails(s.params) } : {}) };
    });
    return apiJsonResponse({ options, nextCursor }, { source: "scalp-arena", cached: false, durationMs: Date.now() - started });
  }
  const history = url.searchParams.get("history");
  if (history === "1" || history === "all") {
    const modes: ArenaMode[] = history === "all" ? ["virtual", "live_paper"] : [mode];
    return apiJsonResponse(
      { history: modes.flatMap((source) => readArenaHistory(ownerUserId, source))
        .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
        .map((session) => ({ ...viewArena(session, session.endedAt ?? Date.now()), grade: gradeArena(session, session.endedAt ?? Date.now()) })) },
      { source: "scalp-arena", cached: false, durationMs: Date.now() - started },
    );
  }
  const session = readArenaSession(ownerUserId, mode);
  return apiJsonResponse(
    {
      view: session ? viewArena(session, Date.now()) : null,
      grade: session ? gradeArena(session, Date.now()) : null,
      settings: readArenaSettings(ownerUserId),
      fixturesEnabled: fixturesEnabled(),
      savedStrategyAvailable,
      productionVirtualAvailable,
    },
    { source: "scalp-arena", cached: false, durationMs: Date.now() - started },
  );
}

export async function POST(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const body = await request.json().catch(() => null) as {
    action?: string;
    mode?: ArenaMode;
    side?: Side;
    actionId?: string;
    symbol?: string;
    opportunityId?: string;
    positionId?: string;
    orderId?: string;
    symbols?: string[];
    orderMargin?: number;
    leverage?: number;
    tpReturnPct?: number;
    slReturnPct?: number;
    breakevenTriggerPct?: number;
    trailGapPct?: number | null;
    trailActivationPct?: number;
    usePaidAi?: boolean;
    maxHoldMs?: number | null;
    startingBalance?: number;
    expectedSettingsRevision?: number;
    paperExecutionLatencyMs?: number;
    tpPrice?: number;
    slPrice?: number;
    risk?: {
      maxLossPerTradeUsdt?: number;
      maxMarginUsdt?: number;
      maxLeverage?: number;
      maxPositions?: number;
      maxExposureUsdt?: number;
      dailyLossLimitUsdt?: number;
      maxDrawdownPct?: number;
      entriesPaused?: boolean;
    };
    tpBasis?: "margin" | "price";
    slBasis?: "margin" | "price";
    fixture?: ArenaFixture | null;
    kind?: string;
    isolation?: string;
    gameplayMode?: unknown;
    syntheticScenario?: unknown;
    sessionId?: string;
    savedStrategy?: { id: string; paramsHash: string; symbol: string; strategyHash?: string; version?: string };
  } | null;
  if (!body?.action) return apiErrorResponse("요청이 없습니다.", Date.now() - started, 400);
  const mode = modeOf(body.mode);
  const gameplay = body.gameplayMode;
  const productionVirtual = mode === "virtual" && !body.isolation;
  if (productionVirtual) {
    const permission = requirePermission(request, "paper:operate");
    if (!permission.ok) return permission.response;
  }
  let savedStrategy: ReturnType<typeof bindArenaSavedStrategy> | undefined;
  if (body.savedStrategy !== undefined) {
    if (body.action !== "start" || mode !== "virtual" || (!productionVirtual && (!savedArenaStrategyEnabled()
      || !canStartArenaSyntheticSession(fixturesEnabled(), body.isolation)))) {
      return apiErrorResponse("저장 전략은 허가된 가상 새 세션에서만 사용할 수 있습니다.", Date.now() - started, 403);
    }
    const selection = body.savedStrategy;
    if (!selection || typeof selection.id !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(selection.id)
      || typeof selection.paramsHash !== "string" || typeof selection.symbol !== "string"
      || gameplay !== undefined && gameplay !== "condition_based") {
      return apiErrorResponse("저장 전략 선택이 올바르지 않습니다.", Date.now() - started, 400);
    }
    try {
      savedStrategy = productionVirtual
        ? bindProductionVirtualStrategy(getStrategyByIdReadOnly(selection.id), auth.user.userId, selection)
        : bindArenaSavedStrategy(getStrategyById(selection.id), auth.user.userId, selection);
    }
    catch { return apiErrorResponse("저장 전략을 사용할 수 없거나 선택 버전이 변경되었습니다.", Date.now() - started, 400); }
  }
  const scenario = body.syntheticScenario;
  if (productionVirtual && (scenario !== undefined || body.fixture !== undefined || body.action === "fixture")) {
    return apiErrorResponse("운영 가상 세션에는 시험 시세를 사용할 수 없습니다.", Date.now() - started, 403);
  }
  if (gameplay !== undefined && !validGameplay(gameplay) ||
    scenario !== undefined && (!validScenario(scenario) || mode !== "virtual")) {
    return apiErrorResponse("지원하지 않는 모의매매 설정입니다.", Date.now() - started, 400);
  }
  if (body.action !== "start" && (gameplay !== undefined || scenario !== undefined)) {
    return apiErrorResponse("매매 방식과 시장 시나리오는 새 세션을 시작할 때만 선택할 수 있습니다.", Date.now() - started, 400);
  }
  if (body.fixture !== undefined && body.action !== "fixture") {
    return apiErrorResponse("시험 시세는 별도 시험 조작에서만 사용할 수 있습니다.", Date.now() - started, 400);
  }
  if (body.action === "enter" && body.side !== "long" && body.side !== "short") {
    return apiErrorResponse("모의 진입 방향을 선택하세요.", Date.now() - started, 400);
  }
  if (["enter", "skip", "close", "cancel-paper-order"].includes(body.action) &&
    (typeof body.actionId !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(body.actionId) || body.actionId === "__proto__")) {
    return apiErrorResponse("모의 조작 요청 식별자가 필요합니다.", Date.now() - started, 400);
  }
  let finishArenaWork: () => void;
  if (["start", "enter", "fixture", "apply-paper-fee-assumption"].includes(body.action)) {
    const admitted = admitAndTrackExecution(`arena-paper-${body.action}`, body.actionId ?? body.sessionId ?? "op");
    if (!admitted.allowed) return apiErrorResponse(admitted.message, Date.now() - started, 503);
    finishArenaWork = admitted.finish;
  } else {
    finishArenaWork = trackMaintenanceSafeWork(`arena-paper-${body.action}`, body.actionId ?? body.sessionId ?? "op").finish;
  }
  const ownerUserId = arenaRequestOwner(auth.user.userId, body.isolation);
  try {
    const payload = await withArenaUserLock(ownerUserId, async () => {
      const now = Date.now();
      if (body.action === "save-defaults") {
        if (typeof body.expectedSettingsRevision !== "number" || !Number.isInteger(body.expectedSettingsRevision)) {
          return { settingsInvalid: ["저장 기준 버전이 올바르지 않습니다. 최신 값을 불러온 뒤 다시 시도하세요."] };
        }
        const saved = saveArenaSettingsDefaults({ ownerUserId, mode, patch: body, expectedRevision: body.expectedSettingsRevision, now });
        if (saved.status === "conflict") return { settingsConflict: true as const, settings: saved.settings };
        if (saved.status === "invalid") return { settingsInvalid: saved.issues };
        return { settings: saved.settings, settingsResult: { ok: true as const, message: "다음 세션 기본값을 저장했습니다." } };
      }
      let session = readArenaSession(ownerUserId, mode);
      let feed: ReturnType<typeof arenaMarketHubDebug> | undefined;
      let result: ActionResult | undefined;
      let message: string | undefined;
      if (body.action === "start") {
        if (session && (session.status === "running" || session.positions.length > 0)) {
          if ((session.savedStrategy?.id ?? null) !== (savedStrategy?.id ?? null)
            || (session.savedStrategy?.paramsHash ?? null) !== (savedStrategy?.paramsHash ?? null)
            || (session.savedStrategy?.symbol ?? null) !== (savedStrategy?.symbol ?? null)) {
            return { settingsInvalid: ["진행 중인 세션의 실행 전략은 변경할 수 없습니다. 먼저 세션을 종료하세요."] };
          }
          return { view: viewArena(session, now), grade: gradeArena(session, now), message: "진행 중인 세션을 유지했습니다." };
        }
        if (session?.status === "ended" && session.positions.length === 0) {
          archiveArenaSession(session);
        }
        const otherMode: ArenaMode = mode === "virtual" ? "live_paper" : "virtual";
        const incompatible = readArenaSession(ownerUserId, otherMode);
        if (incompatible?.positions.length) {
          return {
            sourceSwitchBlocked: {
              legacyMode: otherMode,
              legacySessionId: incompatible.id,
              legacyStatus: incompatible.status,
              openPositionCount: incompatible.positions.length,
            } as const,
          };
        }
        if (incompatible?.status === "running") {
          // A flat legacy synthetic session has no executable exposure to mark.
          // End it under its original source without fetching Binance prices,
          // then retain both the current record and its history before Paper starts.
          if (mode === "live_paper" && otherMode === "virtual") {
            const endedLegacy = endArena(incompatible, now);
            if (endedLegacy.status !== "ended" || endedLegacy.positions.length > 0) {
              return {
                sourceSwitchBlocked: {
                  legacyMode: otherMode,
                  legacySessionId: incompatible.id,
                  legacyStatus: incompatible.status,
                  openPositionCount: incompatible.positions.length,
                } as const,
              };
            }
            endedLegacy.revision += 1;
            archiveArenaSession(endedLegacy);
            writeArenaSession(endedLegacy);
          } else {
            return {
              sourceSwitchBlocked: {
                legacyMode: otherMode,
                legacySessionId: incompatible.id,
                legacyStatus: incompatible.status,
                openPositionCount: 0,
              } as const,
            };
          }
        }
        if (mode === "virtual" && !(productionVirtual && savedStrategy) && !canStartArenaSyntheticSession(fixturesEnabled(), body.isolation)) {
          return { syntheticStartBlocked: true as const };
        }
        const savedConfiguration = readArenaSettings(ownerUserId).defaults[mode];
        const symbols = savedStrategy ? [savedStrategy.symbol] : body.symbols;
        const practice = newPracticeContext(mode, savedStrategy ? "condition_based" : gameplay, scenario);
        if (productionVirtual && savedStrategy) practice.syntheticScenario = null;
        session = createArenaSession({ ownerUserId, mode, now, symbols, savedStrategy,
          productionVirtual: productionVirtual && !!savedStrategy, practice, configuration: savedConfiguration });
        if (mode === "live_paper") {
          const paperFeeAssumption = await readPaperFeeAssumption(session.selectedSymbol, now);
          if (paperFeeAssumption) session.fee = paperFeeAssumption;
        }
        await refreshPaperLiquidationTiers(session, [session.selectedSymbol], now);
        await syncArenaSession(session, now);
      }
      if (!session) return { missing: true as const };
      if (body.action !== "start" && body.sessionId !== undefined && body.sessionId !== session.id) {
        return { view: viewArena(session, now), grade: gradeArena(session, now), result: { ok: false, message: "세션이 변경되었습니다. 현재 세션에서 다시 확인하세요." } };
      }
      if (body.action === "tick" || body.action === "start") {
        if (body.action === "tick") {
          await refreshPaperLiquidationTiers(session, [session.selectedSymbol, ...session.positions.map((position) => position.symbol)], now);
          await syncArenaSession(session, now);
        }
      } else if (body.action === "enter") {
        await refreshPaperLiquidationTiers(session, [typeof body.symbol === "string" ? body.symbol : session.selectedSymbol, ...session.positions.map((position) => position.symbol)], now);
        await syncArenaSession(session, now);
        result = enterArena(session, {
          side: body.side === "short" ? "short" : "long",
          actionId: body.actionId ?? "",
          now: Date.now(),
          symbol: body.symbol,
        });
      } else if (body.action === "skip") {
        result = skipArena(session, { opportunityId: body.opportunityId ?? "", actionId: body.actionId ?? "", now });
      } else if (body.action === "close") {
        await syncArenaSession(session, now);
        result = closeArena(session, { positionId: body.positionId, actionId: body.actionId ?? "", now: Date.now(), all: body.positionId == null });
      } else if (body.action === "cancel-paper-order") {
        if (typeof body.orderId !== "string" || !body.orderId || body.orderId.length > 200) {
          return { view: viewArena(session, now), grade: gradeArena(session, now), result: { ok: false, message: "Paper 대기 주문 식별자가 올바르지 않습니다." } };
        }
        result = cancelPendingArenaPaperOrder(session, { orderId: body.orderId, actionId: body.actionId ?? "", now });
      } else if (body.action === "fixture") {
        if (!fixturesEnabled() || mode !== "virtual") throw new Error("이 세션에서 시험 시세를 사용할 수 없습니다.");
        configureArena(session, { fixture: body.fixture ?? null });
        await syncArenaSession(session, now);
      } else if (body.action === "drop-feed" || body.action === "feed-status") {
        if (!fixturesEnabled()) throw new Error("시세 연결 시험은 이 서버에서 꺼져 있습니다.");
        if (body.action === "drop-feed") dropArenaMarketSocketsForLab();
        feed = arenaMarketHubDebug();
      } else if (body.action === "explain") {
        const explanation = await explainArena(session, body.kind ?? "시장");
        session.lastExplanation = explanation.text;
      } else if (body.action === "protect" && body.positionId) {
        result = updateProtection(session, { ...body, positionId: body.positionId });
      } else if (body.action === "configure") {
        if (body.startingBalance !== undefined) {
          result = { ok: false, message: "시작 가상 잔액은 새 세션 기본값에서만 변경할 수 있습니다. 기존 세션 기록은 수정하지 않습니다." };
        } else {
          const configuration = mergeArenaTradeConfiguration(arenaConfigurationFromSession(session), body);
          const issues = validateArenaTradeConfiguration(configuration, session.mode);
          const allowedRiskKeys = new Set([
            "maxLossPerTradeUsdt", "maxMarginUsdt", "maxLeverage", "maxPositions",
            "maxExposureUsdt", "dailyLossLimitUsdt", "maxDrawdownPct", "entriesPaused",
          ]);
          if (body.risk && (typeof body.risk !== "object" || Object.keys(body.risk).some((key) => !allowedRiskKeys.has(key)))) {
            issues.push("지원하지 않는 위험 설정 항목이 포함되어 있습니다.");
          }
          result = issues.length ? { ok: false, message: issues.join(" ") } : configureArena(session, body);
        }
      } else if (body.action === "apply-paper-fee-assumption") {
        if (session.mode !== "live_paper") {
          result = { ok: false, message: "계정 수수료율은 Binance 공개시장 Paper 시뮬레이션에서만 가정으로 적용할 수 있습니다." };
        } else if (session.status !== "running" || session.positions.length > 0 || (session.pendingPaperOrders?.length ?? 0) > 0) {
          result = { ok: false, message: "현재 세션에 포지션 또는 대기 주문이 있습니다. 기존 기록 의미를 보존하기 위해 비어 있는 Paper 세션에서만 수수료 가정을 적용할 수 있습니다." };
        } else {
          const fee = await readPaperFeeAssumption(session.selectedSymbol, now);
          if (!fee) {
            result = { ok: false, message: "계정 수수료율·BNB 할인 상태·필요한 가용 잔액 정보를 모두 검증하지 못했습니다. 기존 Paper 수수료 가정을 유지했습니다." };
          } else {
            session.fee = fee;
            result = { ok: true, message: "읽기 전용 계정 상태를 새 Paper 수수료 가정으로 저장했습니다. BNB는 가상 예산으로만 계산하며 실제 거래 수수료·BNB 차감은 발생하지 않습니다." };
          }
        }
      } else if (body.action === "end") {
        if (session.status === "running") {
          const blocked = arenaSessionEndBlockReason(session);
          if (blocked) {
            result = { ok: false, message: blocked };
          } else {
            const ended = endArena(session, Date.now());
            if (ended.status === "ended") archiveArenaSession(ended);
            else result = { ok: false, message: "세션 종료를 확인하지 못했습니다. 세션 상태와 포지션을 유지했습니다." };
          }
        } else {
          message = "이미 종료된 세션입니다.";
        }
      } else if (body.action !== "start" && body.action !== "tick") {
        throw new Error("지원하지 않는 요청입니다.");
      }
      session.revision += 1;
      writeArenaSession(session);
      if (session.status === "ended") releaseArenaSessionFeed(session);
      const responseTime = Date.now();
      return { view: viewArena(session, responseTime), grade: gradeArena(session, responseTime), feed, result, message };
    });
    if ("sourceSwitchBlocked" in payload && payload.sourceSwitchBlocked) {
      const legacy = payload.sourceSwitchBlocked;
      const message = legacy.openPositionCount > 0
        ? "기존 가상 세션에 열린 포지션이 있습니다. 원래 synthetic 시세 경로에서 먼저 안전하게 정리하세요."
        : "다른 시세 출처의 세션이 실행 중입니다. 해당 세션을 종료한 뒤 다시 시도하세요.";
      return apiJsonResponse({
        code: "arena_legacy_session_requires_resolution",
        message,
        legacyMode: legacy.legacyMode,
        legacySessionId: legacy.legacySessionId,
        legacyStatus: legacy.legacyStatus,
        openPositionCount: legacy.openPositionCount,
      }, { source: "scalp-arena", cached: false, durationMs: Date.now() - started, ok: false }, { status: 409 });
    }
    if ("settingsConflict" in payload && payload.settingsConflict) {
      return apiJsonResponse({ settings: payload.settings, settingsResult: { ok: false, message: "다른 화면에서 설정이 먼저 변경되었습니다. 최신 저장값을 불러온 뒤 다시 시도하세요." } }, { source: "scalp-arena-settings", cached: false, durationMs: Date.now() - started, ok: false }, { status: 409 });
    }
    if ("settingsInvalid" in payload && payload.settingsInvalid) {
      return apiJsonResponse({ settingsResult: { ok: false, message: payload.settingsInvalid.join(" ") } }, { source: "scalp-arena-settings", cached: false, durationMs: Date.now() - started, ok: false }, { status: 400 });
    }
    if ("syntheticStartBlocked" in payload) return apiErrorResponse("새 합성 세션은 격리된 내부 시험 환경에서만 시작할 수 있습니다.", Date.now() - started, 403);
    if ("missing" in payload) return apiErrorResponse("세션이 없습니다.", Date.now() - started, 404);
    return apiJsonResponse(payload, { source: "scalp-arena", cached: false, durationMs: Date.now() - started });
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "스캘핑 아레나 요청에 실패했습니다.", Date.now() - started);
  } finally {
    finishArenaWork();
  }
}
