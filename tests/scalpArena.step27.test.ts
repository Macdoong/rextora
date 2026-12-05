import { expect, it } from "vitest";
import { customSeriesDefaultOptions } from "lightweight-charts";
import { arenaCandlePixelWidth, ArenaCandlePane } from "../components/rextora/scalpArena/arenaChartMaterial";
import { arenaV2CloseBlock } from "../components/rextora/scalpArenaV2/arenaV2Presentation";
import { ARENA_STALE_MS } from "../src/lib/rextora/scalpArena/constants";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { closeArena, createArenaSession, enterArena, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";

it("keeps actual low, high and latest close on the native price scale", () => {
  const pane = new ArenaCandlePane(customSeriesDefaultOptions);
  const bar = { time:"2026-12-03", open:8.45021, high:9.7836, low:8.03512, close:9.12321 };
  expect(pane.priceValueBuilder(bar)).toEqual([9.7836,8.03512,9.12321]);
  expect(pane.isWhitespace(bar)).toBe(false);
  expect(pane.isWhitespace({time:"2026-12-04"})).toBe(true);
});

it.each([1, 2, 3])("retains a nonzero bitmap material at constrained zoom and DPR %s", (ratio) => {
  for (const spacing of [.5, 2.6, 4, 6, 12, 24]) {
    const pixels = arenaCandlePixelWidth(spacing, ratio);
    expect(pixels).toBeGreaterThan(0);
    expect(pixels % 2).toBe(ratio % 2);
    expect(pixels).toBeLessThanOrEqual(Math.max(ratio, Math.ceil(Math.max(spacing,3)*ratio)));
  }
});

it("projects the same current quote gate as close, keyed by the held symbol rather than the selected one", () => {
  const now = Date.UTC(2026,11,3);
  const symbols = ["BTCUSDT","ETHUSDT"];
  const session = createArenaSession({ ownerUserId:"step27", now, symbols, mode:"virtual", practice:newPracticeContext("virtual") });
  expect(arenaV2CloseBlock(viewArena(session,now),false).closeReason).toBe("열린 포지션 없음");
  tickArena(session,now,buildFixtureMarkets("long",symbols,now),null);
  expect(enterArena(session,{side:"long",actionId:"trade",now}).ok).toBe(true);
  session.selectedSymbol="ETHUSDT";
  const { position, closeReason } = arenaV2CloseBlock(viewArena(session,now),false);
  expect(position?.symbol).toBe("BTCUSDT");
  expect(closeReason).toBeNull();
  const later = now+ARENA_STALE_MS+1;
  expect(arenaV2CloseBlock(viewArena(session,later),false).closeReason).toContain("청산을 막았습니다");
  expect(closeArena(session,{actionId:"stale",positionId:position!.id,now:later}).ok).toBe(false);
  expect(session.closed).toHaveLength(0);
});
