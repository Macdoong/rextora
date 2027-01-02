import { NextResponse } from "next/server";
import { getStrategyById, listStrategies } from "@/src/lib/rextora/strategy/strategyStore";
import { listSavedBacktests } from "@/src/lib/rextora/backtest/backtestStore";
import { compareStoredStrategies } from "@/src/lib/rextora/strategy/strategyComparison";
import { requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { canReadOwnedResource, canReadStoredStrategy } from "@/src/lib/rextora/auth/searchResourceAccess";

/** Compare strategies using only actual saved backtest results. */
export async function POST(request: Request) {
  const auth = requirePermission(request, "strategy:write");
  if (!auth.ok) return auth.response;
  const body = (await request.json()) as { ids?: string[] };
  if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 5 ||
      body.ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(body.ids).size !== body.ids.length) {
    return NextResponse.json({ ok: false, error: "비교할 전략을 선택하세요." }, { status: 400 });
  }
  const ids = body.ids;
  const strategies = [];
  for (const id of ids) {
    const strategy = getStrategyById(id);
    if (!strategy || !canReadStoredStrategy(auth.user, strategy)) {
      return NextResponse.json({ ok: false, error: "전략을 찾을 수 없습니다." }, { status: 404 });
    }
    strategies.push(strategy);
  }

  let saved;
  try {
    saved = listSavedBacktests(50, { strict: true }).filter((b) => canReadOwnedResource(auth.user, b));
  } catch {
    return NextResponse.json({ ok: false, error: "저장 결과를 확인하지 못했습니다." }, { status: 503 });
  }
  const comparison = compareStoredStrategies(strategies, saved);

  return NextResponse.json({
    ok: true,
    data: {
      ...comparison,
      available: listStrategies()
        .filter((s) => canReadStoredStrategy(auth.user, s))
        .map((s) => ({ id: s.id, name: s.name, locked: s.locked })),
    }
  });
}
