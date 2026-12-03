import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { explainArena } from "@/src/lib/rextora/scalpArena/arenaExplain";
import { gradeArena } from "@/src/lib/rextora/scalpArena/grade";
import {
  closeArena,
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
import { syncArenaSession } from "@/src/lib/rextora/scalpArena/sync";
import { startArenaSupervisor } from "@/src/lib/rextora/scalpArena/supervisor";
import {
  archiveArenaSession,
  readArenaHistory,
  readArenaSession,
  withArenaUserLock,
  writeArenaSession,
} from "@/src/lib/rextora/scalpArena/store";
import type { ActionResult, ArenaFixture, ArenaMode, Side } from "@/src/lib/rextora/scalpArena/types";

export const dynamic = "force-dynamic";

startArenaSupervisor();

function fixturesEnabled(): boolean {
  return process.env.REXTORA_ARENA_FIXTURES === "1";
}

function modeOf(value: unknown): ArenaMode {
  return value === "live_paper" ? "live_paper" : "virtual";
}

function ownerFor(userId: string, mode: ArenaMode, isolation: unknown): string {
  if (mode !== "virtual" || typeof isolation !== "string") return userId;
  const cleaned = isolation.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  return cleaned ? `${userId}__${cleaned}` : userId;
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const url = new URL(request.url);
  const mode = modeOf(url.searchParams.get("mode"));
  const ownerUserId = ownerFor(auth.user.userId, mode, url.searchParams.get("isolation"));
  const history = url.searchParams.get("history");
  const isolation = url.searchParams.get("isolation");
  if (history === "1" || history === "all") {
    const modes: ArenaMode[] = history === "all" ? ["virtual", "live_paper"] : [mode];
    return apiJsonResponse(
      { history: modes.flatMap((source) => readArenaHistory(ownerFor(auth.user.userId, source, isolation), source))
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
      fixturesEnabled: fixturesEnabled(),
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
  } | null;
  if (!body?.action) return apiErrorResponse("요청이 없습니다.", Date.now() - started, 400);
  const mode = modeOf(body.mode);
  const gameplay = body.gameplayMode;
  const scenario = body.syntheticScenario;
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
  if (["enter", "skip", "close"].includes(body.action) &&
    (typeof body.actionId !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(body.actionId) || body.actionId === "__proto__")) {
    return apiErrorResponse("모의 조작 요청 식별자가 필요합니다.", Date.now() - started, 400);
  }
  const ownerUserId = ownerFor(auth.user.userId, mode, body.isolation);
  try {
    const payload = await withArenaUserLock(ownerUserId, async () => {
      const now = Date.now();
      let session = readArenaSession(ownerUserId, mode);
      let feed: ReturnType<typeof arenaMarketHubDebug> | undefined;
      let result: ActionResult | undefined;
      let message: string | undefined;
      if (body.action === "start") {
        if (session && (session.status === "running" || session.positions.length > 0)) {
          return { view: viewArena(session, now), grade: gradeArena(session, now), message: "진행 중인 세션을 유지했습니다." };
        }
        session = createArenaSession({ ownerUserId, mode, now, symbols: body.symbols, practice: newPracticeContext(mode, gameplay, scenario) });
        await syncArenaSession(session, now);
      }
      if (!session) return { missing: true as const };
      if (body.action !== "start" && body.sessionId !== undefined && body.sessionId !== session.id) {
        return { view: viewArena(session, now), grade: gradeArena(session, now), result: { ok: false, message: "세션이 변경되었습니다. 현재 세션에서 다시 확인하세요." } };
      }
      if (body.action === "tick" || body.action === "start") {
        if (body.action === "tick") await syncArenaSession(session, now);
      } else if (body.action === "enter") {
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
        updateProtection(session, { ...body, positionId: body.positionId });
      } else if (body.action === "configure") {
        configureArena(session, body);
      } else if (body.action === "end") {
        if (session.status === "running") {
          await syncArenaSession(session, now);
          const ended = endArena(session, Date.now());
          if (ended.status === "ended") archiveArenaSession(ended);
          else result = { ok: false, message: "열린 포지션의 최신 호가가 없어 세션을 종료하지 않았습니다." };
        } else {
          message = "이미 종료된 세션입니다.";
        }
      } else if (body.action !== "start" && body.action !== "tick") {
        throw new Error("지원하지 않는 요청입니다.");
      }
      session.revision += 1;
      writeArenaSession(session);
      const responseTime = Date.now();
      return { view: viewArena(session, responseTime), grade: gradeArena(session, responseTime), feed, result, message };
    });
    if ("missing" in payload) return apiErrorResponse("세션이 없습니다.", Date.now() - started, 404);
    return apiJsonResponse(payload, { source: "scalp-arena", cached: false, durationMs: Date.now() - started });
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "스캘핑 아레나 요청에 실패했습니다.", Date.now() - started);
  }
}
