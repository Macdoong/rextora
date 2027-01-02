/** @vitest-environment jsdom */
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyBuilderPanel } from "../components/rextora/strategy/builder/StrategyBuilderPanel";
import { StrategyManagerPanel } from "../components/rextora/strategy/StrategyManagerPanel";
import {
  copyStrategy,
  computeStrategyRevision,
  createStrategy,
  createStrategyIdempotently,
  ensureStrategyStore,
  getStrategyById,
  getStrategiesRoot,
  listStrategies,
  saveStrategy,
  setLiveActiveStrategy,
  validateStrategyById,
} from "../src/lib/rextora/strategy/strategyStore";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";
import { runConfiguredBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { buildOrderBlockLongSequence, type StrategyEventSequence } from "../src/lib/rextora/strategy/definition/eventSequence";
import type {
  CanonicalStrategyDefinition,
  ConditionGroup,
  ConditionNode,
  LeafCondition,
} from "../src/lib/rextora/strategy/definition/types";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

vi.mock("../components/rextora/charts", () => ({
  CandlestickChart: (props: {
    candles?: Array<{ time: number; close: number }>;
    onSelectPricePoint?: (index: number, candle: unknown, price: number) => void;
    segments?: unknown[];
  }) => <div data-testid="builder-preview-chart">
    {props.segments?.length ? <div data-testid="builder-preview-segment" /> : null}
    {props.onSelectPricePoint && props.candles?.length ? <>
      <button type="button" data-testid="mock-zone-anchor" onClick={() => props.onSelectPricePoint?.(0, props.candles![0], 95)}>anchor point</button>
      <button type="button" data-testid="mock-zone-signal" onClick={() => props.onSelectPricePoint?.(1, props.candles![1], 90)}>signal point</button>
      <button type="button" data-testid="mock-level-anchor" onClick={() => props.onSelectPricePoint?.(0, props.candles![0], 95)}>level anchor</button>
      <button type="button" data-testid="mock-level-signal" onClick={() => props.onSelectPricePoint?.(1, props.candles![1], 90)}>level signal</button>
      <button type="button" data-testid="mock-trendline-start" onClick={() => props.onSelectPricePoint?.(0, props.candles![0], 100)}>trendline start</button>
      <button type="button" data-testid="mock-trendline-end" onClick={() => props.onSelectPricePoint?.(1, props.candles![1], 98)}>trendline end</button>
      <button type="button" data-testid="mock-trendline-signal" onClick={() => props.onSelectPricePoint?.(2, props.candles![2], 96)}>trendline signal</button>
    </> : null}
  </div>,
  EquityCurveChart: () => <div />,
  ScatterChart: () => <div />,
}));

function group(id: string, operator: "AND" | "OR", children: ConditionNode[] = []): ConditionGroup {
  return {
    id,
    type: "group",
    category: "group",
    enabled: true,
    validationStatus: "ok",
    operator,
    children,
  };
}

function leaf(id: string, description: string, value: number): LeafCondition {
  return {
    id,
    type: "rsi",
    category: "indicator",
    enabled: true,
    description,
    parameters: { period: 14 },
    comparison: "below",
    value,
    validationStatus: "ok",
  };
}

function definitionFor(
  id: string,
  name: string,
  params: Record<string, number | boolean>,
  long: ConditionGroup,
  short: ConditionGroup,
  eventSequence?: StrategyEventSequence,
): CanonicalStrategyDefinition {
  return defaultDefinition({
    strategyId: id,
    strategyName: name,
    strategyType: "condition_builder",
    entryConditions: { long, short },
    eventSequence,
    safeParams: params,
  });
}

function seedConditionStrategy(input?: {
  id?: string | null;
  long?: ConditionGroup;
  short?: ConditionGroup;
  ownerUserId?: string;
  eventSequence?: StrategyEventSequence;
}) {
  const strategy = createStrategy({
    id: input?.id === null ? undefined : input?.id ?? "demo_strategy_condition_fixture",
    ownerUserId: input?.ownerUserId ?? "owner-fixture",
    name: "Condition fixture",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const definition = definitionFor(
    strategy.id,
    strategy.name,
    strategy.params as unknown as Record<string, number | boolean>,
    input?.long ?? group("long-root", "AND", [leaf("long-leaf", "Long entry RSI", 35)]),
    input?.short ?? group("short-root", "OR", [leaf("short-leaf", "Short entry RSI", 65)]),
    input?.eventSequence,
  );
  const saved = saveStrategy(strategy.id, { definition });
  return {
    strategy: saved,
    definition: JSON.parse(JSON.stringify(saved.definition)) as CanonicalStrategyDefinition,
  };
}

function mockBuilderApi(strategyId: string, previewSource: "binance" | "synthetic" = "binance") {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        action: string;
        id: string;
        expectedStrategyRevision?: string;
        name?: string;
        timeframe?: string;
        patch: { definition: CanonicalStrategyDefinition };
      };
      if (body.action === "create") {
        const createInput = {
          name: body.name ?? "새 전략",
          ownerUserId: "owner-fixture",
          strategyType: "condition_builder",
          timeframe: body.timeframe ?? "15m",
        } as const;
        const key = new Headers(init?.headers).get("Idempotency-Key");
        const created = key
          ? createStrategyIdempotently(createInput, key)
          : createStrategy(createInput);
        return { json: async () => ({ ok: true, data: { ...created, strategyRevision: computeStrategyRevision(created) } }) } as Response;
      }
      const saved = saveStrategy(body.id, body.patch, body.expectedStrategyRevision);
      return { json: async () => ({ ok: true, data: saved }) } as Response;
    }
    if (url.includes("catalog=safe_params")) {
      return { ok: true, json: async () => ({ ok: true, data: [] }) } as Response;
    }
    if (url.includes("/preview?")) {
      return {
        json: async () => ({
          ok: true,
          data: {
            empty: false,
            source: previewSource,
            candles: [
              { time: 1, open: 100, high: 110, low: 90, close: 100, volume: 10 },
              { time: 2, open: 100, high: 105, low: 94, close: 98, volume: 10 },
              { time: 3, open: 98, high: 103, low: 92, close: 96, volume: 10 },
            ],
            markers: [],
            levels: [],
          },
        }),
      } as Response;
    }
    const strategies = listStrategies().filter(
      (strategy) => strategy.id === strategyId || strategy.id.startsWith("demo_strategy_condition_"),
    ).map((strategy) => ({ ...strategy, strategyRevision: computeStrategyRevision(strategy) }));
    return { ok: true, json: async () => ({ ok: true, data: strategies }) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function renderBuilder(strategyId: string, previewSource: "binance" | "synthetic" = "binance") {
  const fetchMock = mockBuilderApi(strategyId, previewSource);
  render(<StrategyBuilderPanel />);
  await waitFor(() => expect(screen.queryByTestId(`strategy-row-${strategyId}`)).not.toBeNull());
  return fetchMock;
}

async function saveNoopFromCurrentStep(operator: "AND" | "OR") {
  fireEvent.click(screen.getAllByRole("button", { name: operator === "AND" ? "그리고(AND)" : "또는(OR)" })[0]!);
  fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
  await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
}

async function saveAfterRevertingName() {
  const name = screen.getByLabelText("전략 이름") as HTMLInputElement;
  const originalName = name.value;
  act(() => {
    fireEvent.change(name, { target: { value: `${originalName} temporary` } });
    fireEvent.change(name, { target: { value: originalName } });
  });
  const saveButton = screen.getByTestId("strategy-save");
  expect(saveButton.textContent).toBe("저장 후 다음");
  fireEvent.click(saveButton);
  await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
}

describe("Strategy Builder condition preservation", () => {
  let isolated: ReturnType<typeof installIsolatedStrategyStore>;

  beforeEach(() => {
    isolated = installIsolatedStrategyStore();
    ensureStrategyStore();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    isolated.cleanup();
  });

  it("hydrates existing long conditions and preserves them through save", async () => {
    const { strategy, definition } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.queryByText("Long entry RSI")).not.toBeNull();
    await saveNoopFromCurrentStep("AND");
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long).toEqual(
      definition.entryConditions.long,
    );
  });

  it("hydrates existing short conditions and preserves them through save", async () => {
    const { strategy, definition } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    expect(screen.queryByText("Short entry RSI")).not.toBeNull();
    await saveNoopFromCurrentStep("OR");
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.short).toEqual(
      definition.entryConditions.short,
    );
  });

  it("Strategy Manager saves against the selected full-record revision", async () => {
    const strategy = createStrategy({
      ownerUserId: "owner-fixture",
      name: "Manager revision fixture",
      strategyType: "safe_params",
    });
    const revision = computeStrategyRevision(strategy);
    const requests: Array<{ method?: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ method, body });
      if (method === "POST") {
        return { json: async () => ({ ok: true, data: { ...strategy, strategyRevision: revision } }) } as Response;
      }
      return {
        ok: true,
        json: async () => ({ ok: true, data: [{ ...strategy, strategyRevision: revision }] }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<StrategyManagerPanel />);
    await waitFor(() => expect(screen.getByTestId(`strategy-row-${strategy.id}`)).toBeTruthy());
    fireEvent.change(screen.getByDisplayValue(strategy.name), { target: { value: "Manager edited name" } });
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(requests.some((request) => request.method === "POST")).toBe(true));

    const saveRequest = requests.find((request) => request.method === "POST")!;
    expect(saveRequest.body).toMatchObject({ action: "save", id: strategy.id, expectedStrategyRevision: revision });
    expect(saveRequest.body?.expectedStrategyHash).toBeUndefined();
  });

  it("Strategy Manager hydrates the newly created strategy revision before its next save", async () => {
    const existing = createStrategy({ ownerUserId: "owner-fixture", name: "Existing manager strategy", strategyType: "safe_params" });
    const created = createStrategy({ ownerUserId: "owner-fixture", name: "New manager strategy", strategyType: "safe_params" });
    const createdRevision = computeStrategyRevision(created);
    const requests: Array<{ method?: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      requests.push({ method, body });
      if (method === "POST" && body?.action === "create") {
        return { json: async () => ({ ok: true, data: { ...created, strategyRevision: createdRevision } }) } as Response;
      }
      if (method === "POST") {
        return { json: async () => ({ ok: true, data: { ...created, strategyRevision: createdRevision } }) } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: [
            { ...existing, strategyRevision: computeStrategyRevision(existing) },
            { ...created, strategyRevision: createdRevision },
          ],
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<StrategyManagerPanel />);
    await waitFor(() => expect(screen.getByTestId(`strategy-row-${existing.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId("strategy-create"));
    await waitFor(() => expect(screen.getByDisplayValue(created.name)).toBeTruthy());
    const createdName = screen.getByDisplayValue(created.name);
    fireEvent.change(createdName, { target: { value: "New manager strategy edited" } });
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(requests.some((request) => request.method === "POST" && request.body?.action === "save")).toBe(true));

    const saveRequest = requests.find((request) => request.method === "POST" && request.body?.action === "save")!;
    expect(saveRequest.body).toMatchObject({ action: "save", id: created.id, expectedStrategyRevision: createdRevision });
  });

  it("matches canonical nonnegative bounds for support-zone inputs", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", []) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), {
      target: { value: "support_zone" },
    });

    expect((screen.getByLabelText("허용 오차(%)") as HTMLInputElement).min).toBe("0");
    expect((screen.getByLabelText("구간 폭(%)") as HTMLInputElement).min).toBe("0");
    expect((screen.getByLabelText("조회 구간(봉)") as HTMLInputElement).min).toBe("1");
  });

  it("matches canonical nonnegative bounds for FVG detector inputs", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", []) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), {
      target: { value: "bullish_fvg" },
    });

    expect((screen.getByLabelText("최소 갭(%)") as HTMLInputElement).min).toBe("0");
    expect((screen.getByLabelText("최소 ATR 배수") as HTMLInputElement).min).toBe("0");
    expect((screen.getByLabelText("최대 유효 봉") as HTMLInputElement).min).toBe("1");
  });

  it("requires at least two pivots in every trendline editor", async () => {
    const trendlineTypes = [
      "support_trend_line",
      "resistance_trend_line",
      "ascending_trend_line",
      "descending_trend_line",
    ] as const;

    for (const type of trendlineTypes) {
      cleanup();
      const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", []) });
      await renderBuilder(strategy.id);
      fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
      fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), { target: { value: type } });
      expect((screen.getByLabelText("최소 피벗 수") as HTMLInputElement).min).toBe("2");
      expect((screen.getByLabelText("최소 피벗 수") as HTMLInputElement).step).toBe("1");
      isolated.cleanup();
      isolated = installIsolatedStrategyStore();
      ensureStrategyStore();
    }
  });

  it("does not create duplicate strategies when the create control is clicked twice in flight", async () => {
    const { strategy, definition } = seedConditionStrategy();
    const fetchMock = await renderBuilder(strategy.id);
    const originalFetch = fetchMock.getMockImplementation();
    if (!originalFetch) throw new Error("strategy API fixture implementation is missing");

    let releaseFirstCreate!: () => void;
    const firstCreateGate = new Promise<void>((resolve) => {
      releaseFirstCreate = resolve;
    });
    let createRequestCount = 0;
    let createSettledCount = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      let isCreateRequest = false;
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { action?: string };
        if (body.action === "create") {
          isCreateRequest = true;
          createRequestCount += 1;
          if (createRequestCount === 1) await firstCreateGate;
        }
      }
      const response = await originalFetch(input, init);
      if (isCreateRequest) createSettledCount += 1;
      return response;
    });

    const createButton = screen.getByTestId("strategy-create");
    fireEvent.click(createButton);
    await waitFor(() => expect(createRequestCount).toBe(1));
    fireEvent.click(createButton);
    releaseFirstCreate();

    await waitFor(() => {
      expect(createSettledCount).toBe(createRequestCount);
    });
    expect(createRequestCount).toBe(1);
    expect(listStrategies().filter((item) => item.name.startsWith("내전략_")).length).toBe(1);
  });

  it("retries a create after a lost response with the same idempotency key and payload", async () => {
    const { strategy } = seedConditionStrategy();
    const fetchMock = await renderBuilder(strategy.id);
    const originalFetch = fetchMock.getMockImplementation();
    if (!originalFetch) throw new Error("strategy API fixture implementation is missing");

    const createKeys: string[] = [];
    let lostFirstResponse = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.method === "POST"
        ? JSON.parse(String(init.body)) as { action?: string; name?: string }
        : null;
      if (body?.action === "create") {
        createKeys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
        const committed = await originalFetch(input, init);
        if (!lostFirstResponse) {
          lostFirstResponse = true;
          throw new TypeError("simulated lost create response");
        }
        return committed;
      }
      return originalFetch(input, init);
    });

    fireEvent.click(screen.getByTestId("strategy-create"));
    await waitFor(() => expect(screen.getByText(/같은 전략 생성 요청을 확인합니다/)).not.toBeNull());
    expect(listStrategies().filter((item) => item.name.startsWith("내전략_")).length).toBe(1);

    fireEvent.click(screen.getByTestId("strategy-create"));
    await waitFor(() => expect(createKeys).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText("완료")).not.toBeNull());
    expect(createKeys[0]).toBeTruthy();
    expect(createKeys[1]).toBe(createKeys[0]);
    expect(listStrategies().filter((item) => item.name.startsWith("내전략_")).length).toBe(1);
  });

  it("prevents duplicate strategy creation from the Strategy Manager while its request is pending", async () => {
    const { strategy } = seedConditionStrategy();
    const fetchMock = mockBuilderApi(strategy.id);
    render(<StrategyManagerPanel />);
    const createButton = await screen.findByTestId("strategy-create");
    const originalFetch = fetchMock.getMockImplementation();
    if (!originalFetch) throw new Error("strategy API fixture implementation is missing");

    let releaseFirstCreate!: () => void;
    const firstCreateGate = new Promise<void>((resolve) => {
      releaseFirstCreate = resolve;
    });
    let createRequestCount = 0;
    let createSettledCount = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      let isCreateRequest = false;
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { action?: string };
        if (body.action === "create") {
          isCreateRequest = true;
          createRequestCount += 1;
          if (createRequestCount === 1) await firstCreateGate;
        }
      }
      const response = await originalFetch(input, init);
      if (isCreateRequest) createSettledCount += 1;
      return response;
    });

    fireEvent.click(createButton);
    await waitFor(() => expect(createRequestCount).toBe(1));
    fireEvent.click(createButton);
    releaseFirstCreate();

    await waitFor(() => {
      expect(createSettledCount).toBe(createRequestCount);
    });
    expect(createRequestCount).toBe(1);
    expect(listStrategies().filter((item) => item.name.startsWith("사용자전략_")).length).toBe(1);
  });

  it("keeps event-sequence strategies read-only until the executed definition is editable", async () => {
    const eventSequence = buildOrderBlockLongSequence({
      penetrationPct: 0.5,
      stopAtrMult: 0.5,
      tpAtrMult: 2,
      maxHoldBars: 48,
      zoneLookback: 40,
    });
    const { strategy, definition } = seedConditionStrategy({ eventSequence });
    const fetchMock = await renderBuilder(strategy.id);

    expect(screen.getByTestId("strategy-event-sequence-readonly").textContent).toContain(
      "실제 백테스트에서 사용됩니다",
    );
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByText("Long entry RSI")).toBeTruthy();
    expect((screen.getByLabelText("그룹 long-root에 조건 추가") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "그리고(AND)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("strategy-save")).toBeNull();

    fireEvent.click(screen.getByTestId("strategy-step-chip-3"));
    expect((screen.getByLabelText("손절 기준 (ATR 배수)") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    expect((screen.getByLabelText("전략 이름") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("strategy-create")).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition).toEqual(definition);
  });

  it("keeps a future canonical definition version read-only without replacing its data", async () => {
    const { strategy, definition } = seedConditionStrategy();
    const strategyPath = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const persisted = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as Record<string, unknown> & {
      definition: Record<string, unknown>;
    };
    const futureDefinition = {
      ...persisted.definition,
      schemaVersion: 99,
      futureExecutionPayload: { mode: "preserve-me", rules: ["future-rule"] },
    };
    fs.writeFileSync(
      strategyPath,
      JSON.stringify({ ...persisted, definition: futureDefinition }, null, 2),
    );

    expect(() => validateStrategyById(strategy.id)).toThrow("지원하지 않는 전략 정의 버전");
    expect(() => saveStrategy(strategy.id, { definition })).toThrow(
      "지원하지 않는 전략 정의 버전은 덮어쓸 수 없습니다",
    );
    expect(() => saveStrategy(strategy.id, { name: "replacement" })).toThrow(
      "지원하지 않는 전략 정의 버전은 덮어쓸 수 없습니다",
    );
    expect(() => copyStrategy(strategy.id)).toThrow("지원하지 않는 전략 정의 버전");
    const fromOpenTime = Date.UTC(2024, 0, 1);
    await expect(runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime: fromOpenTime + 249 * 15 * 60_000,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    })).rejects.toThrow("지원하지 않는 전략 정의 버전");

    const fetchMock = await renderBuilder(strategy.id);
    const savedRecord = () => JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      definition?: Record<string, unknown>;
    };

    expect(screen.getByTestId("strategy-definition-schema-readonly").textContent)
      .toContain("현재 앱이 지원하지 않는 정의 버전");
    expect((screen.getByLabelText("전략 이름") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("strategy-save")).toBeNull();
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const addCondition = screen.getAllByRole("combobox").find((element) =>
      element.getAttribute("aria-label")?.startsWith("그룹 "),
    );
    expect(addCondition).toBeDefined();
    expect((addCondition as HTMLSelectElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(savedRecord().definition).toEqual(futureDefinition);
    fireEvent.click(screen.getByTestId("strategy-step-chip-6"));
    expect(screen.getByTestId("strategy-backtest-link").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("strategy-step-chip-7"));
    expect((screen.getByTestId("strategy-apply-paper") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("strategy-step-chip-8"));
    expect((screen.getByTestId("strategy-apply-live") as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not let an older list response replace conditions edited in the current draft", async () => {
    seedConditionStrategy();
    const { strategy } = seedConditionStrategy({
      id: "demo_strategy_condition_delayed",
      long: group("long-root", "AND", []),
    });
    let resolveStaleList!: (response: Response) => void;
    const staleList = new Promise<Response>((resolve) => {
      resolveStaleList = resolve;
    });
    let strategyListCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("catalog=safe_params")) {
        return { ok: true, json: async () => ({ ok: true, data: [] }) } as Response;
      }
      // The editor independently preloads the selected strategy's chart.
      if (url.startsWith("/api/rextora/strategies/preview?")) {
        return Response.json({ ok: true, data: { empty: true, candles: [], markers: [], levels: [] } });
      }
      strategyListCalls += 1;
      if (strategyListCalls === 2) return staleList;
      const strategies = listStrategies().filter((item) => item.id.startsWith("demo_strategy_condition_"));
      return { ok: true, json: async () => ({ ok: true, data: strategies }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<StrategyBuilderPanel />);

    await waitFor(() => expect(screen.queryByTestId(`strategy-row-${strategy.id}`)).not.toBeNull());
    fireEvent.click(screen.getByTestId(`strategy-row-${strategy.id}`));
    await waitFor(() => expect(strategyListCalls).toBe(2));
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText(`그룹 long-root에 조건 추가`), {
      target: { value: "candle_body_ratio" },
    });
    expect(screen.getByLabelText("최대 윗꼬리 비율")).not.toBeNull();

    resolveStaleList({
      ok: true,
      json: async () => ({
        ok: true,
        data: listStrategies().filter((item) => item.id.startsWith("demo_strategy_condition_")),
      }),
    } as Response);

    await waitFor(() => {
      expect(
        screen
          .getByTestId("condition-group-long-root")
          .querySelectorAll("[data-testid^='condition-node-']"),
      ).toHaveLength(1);
    });
    expect(screen.getByLabelText("최대 윗꼬리 비율")).not.toBeNull();
  });

  it("hands the selected strategy identity through to the Backtest route", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    const search = screen.getByLabelText("저장 전략 검색");
    fireEvent.change(search, { target: { value: "missing-fixture-id" } });
    expect(screen.queryByTestId(`strategy-row-${strategy.id}`)).toBeNull();
    fireEvent.click(screen.getByText("전체 보기"));
    expect(screen.getByTestId(`strategy-row-${strategy.id}`).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("strategy-step-chip-6"));
    expect(screen.getByTestId("strategy-step-chip-6").getAttribute("aria-current")).toBe("step");

    expect(screen.getByTestId("strategy-backtest-link").getAttribute("href")).toBe(
      `/backtest?strategyId=${encodeURIComponent(strategy.id)}`,
    );
  });

  it("hands the reloaded canonical definition to the authoritative Backtest runner", async () => {
    const nested = group("long-root", "OR", [
      group("long-nested", "AND", [
        leaf("nested-a", "Nested RSI A", 30),
        leaf("nested-b", "Nested RSI B", 45),
      ]),
    ]);
    const { strategy, definition } = seedConditionStrategy({ long: nested });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    await saveNoopFromCurrentStep("OR");

    const reloaded = getStrategyById(strategy.id);
    expect(reloaded?.definition?.entryConditions.long).toEqual(definition.entryConditions.long);

    const fromOpenTime = Date.UTC(2024, 0, 1);
    const result = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime: fromOpenTime + 249 * 15 * 60_000,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    });

    expect(result.report.strategyId).toBe(strategy.id);
    expect(result.report.strategyHash).toBe(reloaded?.strategyHash);
    expect(result.report.dataSource).toBe("synthetic-test");
    expect(result.processedCandleCount).toBeGreaterThan(0);
    expect(result.report.validation.noRealOrders).toBe(true);
  });

  it("persists explicit candle sequence offsets, direction, body and wick rules", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const addCondition = screen.getByLabelText("그룹 long-root에 조건 추가");
    fireEvent.change(addCondition, { target: { value: "candle_body_ratio" } });

    const minRelativeSize = screen.getByLabelText("기준 봉 대비 최소 몸통 크기 비율") as HTMLInputElement;
    const maxRelativeSize = screen.getByLabelText("기준 봉 대비 최대 몸통 크기 비율") as HTMLInputElement;
    expect(minRelativeSize.disabled).toBe(true);
    expect(maxRelativeSize.disabled).toBe(true);
    expect(screen.getByText("기준 봉 오프셋을 1 이상으로 설정하면 상대 크기 비율이 적용됩니다.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("현재 봉 기준 과거 오프셋"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("봉 방향"), { target: { value: "bullish" } });
    fireEvent.change(screen.getByLabelText("최소 몸통 비율"), { target: { value: "0.65" } });
    fireEvent.change(screen.getByLabelText("최대 윗꼬리 비율"), { target: { value: "0.15" } });
    fireEvent.change(screen.getByLabelText("최대 아랫꼬리 비율"), { target: { value: "0.2" } });
    fireEvent.change(screen.getByLabelText("몸통 크기 비교 기준 봉 오프셋 (0=사용 안 함)"), { target: { value: "4" } });
    expect(minRelativeSize.disabled).toBe(false);
    expect(maxRelativeSize.disabled).toBe(false);
    expect(screen.queryByText("기준 봉 오프셋을 1 이상으로 설정하면 상대 크기 비율이 적용됩니다.")).toBeNull();
    expect(Number(minRelativeSize.min)).toBeGreaterThan(0);
    expect(Number(maxRelativeSize.min)).toBeGreaterThan(0);
    fireEvent.change(minRelativeSize, { target: { value: "1.5" } });
    fireEvent.change(maxRelativeSize, { target: { value: "2.3" } });

    await saveNoopFromCurrentStep("AND");
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    const candleRule = saved?.find((node) => node.type === "candle_body_ratio") as LeafCondition | undefined;
    expect(candleRule?.parameters).toMatchObject({
      offset_bars: 2,
      direction: "bullish",
      max_upper_wick_ratio: 0.15,
      max_lower_wick_ratio: 0.2,
      relative_size_reference_offset_bars: 4,
      relative_size_min_ratio: 1.5,
      relative_size_max_ratio: 2.3,
    });
    expect(candleRule?.comparison).toBe("above");
    expect(candleRule?.value).toBe(0.65);
  });

  it("exposes ROC with an explicit period and nontrivial threshold semantics", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const addCondition = screen.getByLabelText("그룹 long-root에 조건 추가") as HTMLSelectElement;
    expect([...addCondition.options].some((option) => option.value === "roc")).toBe(true);
    fireEvent.change(addCondition, { target: { value: "roc" } });
    expect((screen.getByLabelText("ROC 계산 기간") as HTMLInputElement).value).toBe("14");

    fireEvent.change(screen.getByLabelText("ROC 계산 기간"), { target: { value: "21" } });
    fireEvent.change(screen.getByLabelText("ROC 기준 변화율(%)"), { target: { value: "1.5" } });
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.type === "roc")).toMatchObject({
      parameters: { period: 21 },
      comparison: "above",
      value: 1.5,
    });
  });

  it.each([
    { type: "sma", label: "기간" },
    { type: "ema", label: "기간" },
    { type: "roc", label: "ROC 계산 기간" },
  ])("keeps the explicit new-condition $type period default", async ({ type, label }) => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), { target: { value: type } });

    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe("14");
  });

  it.each([
    {
      type: "sma" as const,
      label: "기간",
      closes: [...Array(14).fill(100), ...Array(7).fill(200)],
      threshold: 140,
      compareToPrice: false,
    },
    {
      type: "ema" as const,
      label: "기간",
      closes: [...Array(14).fill(100), ...Array(7).fill(200)],
      threshold: 158,
      compareToPrice: false,
    },
    {
      type: "roc" as const,
      label: "ROC 계산 기간",
      closes: [100, 130, 130, 130, 130, 130, 150, ...Array(13).fill(180), 200],
      threshold: 50,
      compareToPrice: undefined,
    },
  ])("shows the evaluator's legacy $type period without normalizing the stored definition", async ({ type, label, closes, threshold, compareToPrice }) => {
    const legacy = leaf(`legacy-${type}-period`, `Legacy ${type}`, threshold);
    legacy.type = type;
    legacy.parameters = compareToPrice === undefined ? {} : { compare_to_price: compareToPrice };
    legacy.comparison = "above";
    legacy.value = threshold;
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [legacy]) });
    const candles = closes.map((close, time) => ({
      time,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1,
    }));
    const context = { candles, bar: candles.length - 1 };
    expect(evaluateConditionNode(legacy, context)).toBe(evaluateConditionNode({
      ...legacy,
      parameters: { ...legacy.parameters, period: 20 },
    }, context));
    expect(evaluateConditionNode(legacy, context)).not.toBe(evaluateConditionNode({
      ...legacy,
      parameters: { ...legacy.parameters, period: 14 },
    }, context));

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const settings = within(screen.getByTestId(`condition-settings-${legacy.id}`));
    expect((settings.getByLabelText(label) as HTMLInputElement).value).toBe("20");

    await saveNoopFromCurrentStep("AND");
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toEqual(legacy);
  });

  it.each([
    { type: "atr", label: "ATR" },
    { type: "volume", label: "거래량" },
  ] as const)("creates $label conditions with a selectable numeric comparison", async ({ type, label }) => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const addCondition = screen.getByLabelText("그룹 long-root에 조건 추가") as HTMLSelectElement;
    fireEvent.change(addCondition, { target: { value: type } });

    const comparison = screen.getByLabelText(`${label} 비교 방식`) as HTMLSelectElement;
    expect(comparison.value).toBe("above");
    fireEvent.change(screen.getByLabelText("기준값"), { target: { value: "10" } });
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.type === type)).toMatchObject({
      comparison: "above",
      value: 10,
    });
  });

  it.each([
    { type: "rsi", label: "RSI", valueLabel: "기준 RSI" },
    { type: "atr", label: "ATR", valueLabel: "기준값" },
    { type: "roc", label: "ROC", valueLabel: "ROC 기준 변화율(%)" },
    { type: "volume", label: "거래량", valueLabel: "기준값" },
    { type: "candle_body_ratio", label: "몸통 비율", valueLabel: "최소 몸통 비율" },
    { type: "sma", label: "SMA", valueLabel: "기준값", priceLine: true },
    { type: "ema", label: "EMA", valueLabel: "기준값", priceLine: true },
    { type: "vwap", label: "VWAP", valueLabel: "기준값", priceLine: true },
  ] as const)("does not expose an unused threshold for $label trend comparisons", async ({ type, label, valueLabel, priceLine }) => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    const numericValue = type === "candle_body_ratio" ? 0.65 : 12.5;
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), { target: { value: type } });

    if (priceLine) {
      fireEvent.click(screen.getByLabelText("종가를 지표선과 비교"));
    }

    const comparison = screen.getByLabelText(/비교 방식/) as HTMLSelectElement;
    const threshold = screen.getByLabelText(valueLabel) as HTMLInputElement;
    fireEvent.change(threshold, { target: { value: String(numericValue) } });

    for (const operator of ["increasing", "decreasing"] as const) {
      fireEvent.change(comparison, { target: { value: operator } });
      expect(screen.queryByLabelText(valueLabel)).toBeNull();
    }

    fireEvent.change(comparison, { target: { value: "above" } });
    expect((screen.getByLabelText(valueLabel) as HTMLInputElement).value).toBe(String(numericValue));
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children
      .find((node) => node.type === type) as LeafCondition | undefined;
    expect(saved?.comparison).toBe("above");
    expect(saved?.value).toBe(numericValue);
    if (priceLine) expect(saved?.parameters.compare_to_price).toBe(false);
  });

  it.each([
    { value: true, checked: true },
    { value: false, checked: false },
    { value: null, checked: true },
  ] as const)("faithfully represents legacy boolean indicator comparison value $value", async ({ value, checked }) => {
    const legacyRsi = leaf("legacy-rsi-boolean", "RSI", 70);
    legacyRsi.comparison = "true";
    legacyRsi.value = value;
    const { strategy, definition } = seedConditionStrategy({ long: group("long-root", "AND", [legacyRsi]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId("condition-settings-legacy-rsi-boolean"));
    expect((settings.getByLabelText(/비교 방식/) as HTMLSelectElement).value).toBe("true");
    expect((settings.getByLabelText("조건이 참") as HTMLInputElement).checked).toBe(checked);
    expect(settings.queryByLabelText("기준 RSI")).toBeNull();

    await saveNoopFromCurrentStep("AND");
    const saved = getStrategyById(strategy.id)?.definition;
    expect(saved?.entryConditions.long.children[0]).toEqual(definition.entryConditions.long.children[0]);
  });

  it("disables the close-vs-line toggle for indicator slope comparisons without changing its saved value", async () => {
    const existing = leaf("sma-slope-close-toggle", "SMA slope", null);
    existing.type = "sma";
    existing.comparison = "increasing";
    existing.parameters = { period: 3, compare_to_price: false };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [existing]) });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId(`condition-settings-${existing.id}`));
    const closeVsLine = settings.getByLabelText("종가를 지표선과 비교") as HTMLInputElement;
    expect(closeVsLine.checked).toBe(false);
    expect(closeVsLine.disabled).toBe(true);
    expect(settings.getByText(/지표선 자체의 변화 방향만 평가/)).not.toBeNull();

    await saveNoopFromCurrentStep("AND");
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0];
    expect(saved).toEqual(existing);
  });

  it("allows intentional edits to a legacy boolean indicator condition", async () => {
    const legacyRsi = leaf("editable-legacy-rsi-boolean", "RSI", 70);
    legacyRsi.comparison = "true";
    legacyRsi.value = true;
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [legacyRsi]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.click(screen.getByLabelText("조건이 참"));
    expect((screen.getByLabelText("조건이 참") as HTMLInputElement).checked).toBe(false);
    await saveNoopFromCurrentStep("AND");

    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      comparison: "true",
      value: false,
    });
  });

  it("exposes and persists close and wick semantics for non-BOS structure conditions", async () => {
    const higherHigh: LeafCondition = {
      id: "editable-higher-high-close-wick",
      type: "higher_high",
      category: "structure",
      enabled: true,
      parameters: {
        pivot_lookback: 3,
        atr_period: 14,
        atr_threshold_mult: 0.5,
        confirmation_candles: 0,
        min_swing_distance_pct: 0.1,
        close_confirmation: true,
        wick_inclusion: false,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [higherHigh]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId("condition-settings-editable-higher-high-close-wick"));
    const closeControl = settings.getByLabelText("종가 돌파 확인") as HTMLInputElement;
    const wickControl = settings.getByLabelText("꼬리 돌파 포함") as HTMLInputElement;
    expect(closeControl.checked).toBe(true);
    expect(wickControl.disabled).toBe(true);
    fireEvent.click(closeControl);
    expect(wickControl.disabled).toBe(false);
    fireEvent.click(wickControl);
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      type: "higher_high",
      parameters: { close_confirmation: false, wick_inclusion: true },
    });
  });

  it("exposes and persists every evaluator-consumed BOS threshold parameter", async () => {
    const bos: LeafCondition = {
      id: "editable-bos-parameters",
      type: "break_of_structure",
      category: "structure",
      enabled: true,
      parameters: {
        pivot_lookback: 4,
        atr_period: 20,
        atr_threshold_mult: 0.8,
        confirmation_candles: 1,
        min_swing_distance_pct: 0.3,
        close_confirmation: true,
        wick_inclusion: false,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [bos]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId("condition-settings-editable-bos-parameters"));
    expect((settings.getByLabelText("ATR 계산 기간") as HTMLInputElement).value).toBe("20");
    expect((settings.getByLabelText("ATR 임계 배수") as HTMLInputElement).value).toBe("0.8");
    expect((settings.getByLabelText("최소 스윙 거리(%)") as HTMLInputElement).value).toBe("0.3");
    fireEvent.change(settings.getByLabelText("ATR 계산 기간"), { target: { value: "21" } });
    fireEvent.change(settings.getByLabelText("ATR 임계 배수"), { target: { value: "0.9" } });
    fireEvent.change(settings.getByLabelText("최소 스윙 거리(%)"), { target: { value: "0.4" } });
    await saveNoopFromCurrentStep("AND");

    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      parameters: { atr_period: 21, atr_threshold_mult: 0.9, min_swing_distance_pct: 0.4 },
    });
  });

  it("makes the BOS wick option unavailable while close confirmation is active, then preserves its value", async () => {
    const bos: LeafCondition = {
      id: "bos-close-wick-dependency",
      type: "break_of_structure",
      category: "structure",
      enabled: true,
      parameters: {
        pivot_lookback: 3,
        min_swing_distance_pct: 0.1,
        confirmation_candles: 0,
        close_confirmation: true,
        wick_inclusion: true,
        atr_threshold_mult: 0.5,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [bos]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId("condition-settings-bos-close-wick-dependency"));
    const wickControl = settings.getByLabelText("꼬리 돌파 포함") as HTMLInputElement;
    const closeControl = settings.getByLabelText("종가 돌파 확인") as HTMLInputElement;
    expect(wickControl.disabled).toBe(true);
    expect(wickControl.checked).toBe(true);
    expect(settings.getByText("종가 확인이 켜져 있어 종가 기준으로 판정합니다. 꼬리 돌파를 쓰려면 종가 돌파 확인을 끄세요.")).toBeTruthy();

    fireEvent.click(closeControl);
    expect(wickControl.disabled).toBe(false);
    expect(wickControl.checked).toBe(true);
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      parameters: { close_confirmation: false, wick_inclusion: true },
    });
  });

  it("applies the evaluator's default close-confirmation setting to legacy BOS controls", async () => {
    const bos: LeafCondition = {
      id: "bos-legacy-close-default",
      type: "break_of_structure",
      category: "structure",
      enabled: true,
      parameters: {
        pivot_lookback: 3,
        min_swing_distance_pct: 0.1,
        confirmation_candles: 0,
        wick_inclusion: false,
        atr_threshold_mult: 0.5,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [bos]) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = within(screen.getByTestId("condition-settings-bos-legacy-close-default"));
    const closeControl = settings.getByLabelText("종가 돌파 확인") as HTMLInputElement;
    const wickControl = settings.getByLabelText("꼬리 돌파 포함") as HTMLInputElement;
    expect(closeControl.checked).toBe(true);
    expect(wickControl.disabled).toBe(true);

    fireEvent.click(closeControl);
    expect(wickControl.disabled).toBe(false);
    fireEvent.click(wickControl);
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      parameters: { close_confirmation: false, wick_inclusion: true },
    });
  });

  it("offers VWAP as an explicit price-versus-indicator line condition", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const addCondition = screen.getByLabelText("그룹 long-root에 조건 추가") as HTMLSelectElement;
    expect([...addCondition.options].some((option) => option.value === "vwap")).toBe(true);
    fireEvent.change(addCondition, { target: { value: "vwap" } });
    expect(screen.getByText("현재 분석 구간 시작부터 계산한 누적 거래량 가중 평균가격과 비교합니다.")).not.toBeNull();
    const compareToLine = screen.getByLabelText("종가를 지표선과 비교") as HTMLInputElement;
    expect(compareToLine.checked).toBe(true);
    expect(screen.queryByLabelText("기준값")).toBeNull();
    fireEvent.click(compareToLine);
    expect(screen.getByLabelText("기준값")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("종가를 지표선과 비교"));
    expect(screen.queryByLabelText("기준값")).toBeNull();

    await saveNoopFromCurrentStep("AND");
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.type === "vwap")).toMatchObject({
      parameters: { compare_to_price: true },
      comparison: "below",
    });
  });

  it("draws a relative price zone, saves it canonically, and exposes its rule settings", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-price-zone-toggle");
    fireEvent.click(screen.getByTestId("drawn-price-zone-toggle"));
    fireEvent.click(screen.getByTestId("mock-zone-anchor"));
    fireEvent.click(screen.getByTestId("mock-zone-signal"));
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("2/2개 지점");
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.");
    fireEvent.click(screen.getByTestId("drawn-price-zone-add-condition"));

    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.queryByText("차트 지정 가격 구간")).not.toBeNull();
    expect((screen.getByLabelText("과거 기준 봉 오프셋") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치") as HTMLInputElement).value).toBe("0");
    fireEvent.change(screen.getByLabelText("구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치"), { target: { value: "0.5" } });
    expect((screen.getByLabelText("구간 신호 기준") as HTMLSelectElement).value).toBe("touch");
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children
      .find((node) => node.type === "drawn_price_zone") as LeafCondition | undefined;
    expect(saved?.parameters).toMatchObject({
      anchor_offset_bars: 1,
      low_close_ratio: 0.9,
      high_close_ratio: 0.95,
      side: "long",
      trigger: "touch",
      invalidate_on_close_beyond: true,
      first_touch_only: false,
      match_tolerance_pct: 0.5,
    });
    const reloaded = getStrategyById(strategy.id)!;
    expect(reloaded.definition?.entryConditions.long.children).toContainEqual(saved);
    expect(reloaded.strategyHash).toBe(computeStrategyHash(reloaded.definition!));
  });

  it("draws and persists a horizontal price level with configurable touch tolerance", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-price-level-toggle");
    fireEvent.click(screen.getByTestId("drawn-price-level-toggle"));
    fireEvent.click(screen.getByTestId("mock-level-anchor"));
    fireEvent.click(screen.getByTestId("mock-level-signal"));
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.");
    expect(screen.getByTestId("builder-preview-segment")).not.toBeNull();
    fireEvent.click(screen.getByTestId("drawn-price-level-add-condition"));
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByText("차트 지정 수평 가격선", { exact: true })).not.toBeNull();
    expect((screen.getByLabelText("수평선 신호 방식") as HTMLSelectElement).value).toBe("touch");
    fireEvent.change(screen.getByLabelText("선 접촉 허용 오차(기준 종가 대비 %) — ‘닿음’ 신호에만 적용"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const reloaded = getStrategyById(strategy.id)!;
    const condition = reloaded.definition?.entryConditions.long.children
      .find((node) => node.type === "drawn_price_level") as LeafCondition | undefined;
    expect(condition?.parameters).toMatchObject({
      anchor_offset_bars: 1,
      level_close_ratio: 0.95,
      trigger: "touch",
      touch_tolerance_pct: 0.25,
    });
    expect(reloaded.strategyHash).toBe(computeStrategyHash(reloaded.definition!));
  });

  it("draws, saves, and reloads a relative trendline with explicit signal semantics", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-trendline-toggle");
    fireEvent.click(screen.getByTestId("drawn-trendline-toggle"));
    fireEvent.click(screen.getByTestId("mock-trendline-start"));
    fireEvent.click(screen.getByTestId("mock-trendline-end"));
    fireEvent.click(screen.getByTestId("mock-trendline-signal"));
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("3/3개 지점");
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.");
    expect(screen.getByTestId("builder-preview-segment")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("직접 그린 추세선 허용 오차(%)"), { target: { value: "0.25" } });
    fireEvent.change(screen.getByLabelText("직접 그린 선 유형"), { target: { value: "resistance" } });
    fireEvent.change(screen.getByLabelText("직접 그린 추세선 신호 방식"), { target: { value: "cross_below" } });
    fireEvent.click(screen.getByTestId("drawn-trendline-add-condition"));
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByText("차트 지정 추세선", { exact: true })).not.toBeNull();
    expect((screen.getByLabelText("추세선 신호 방식") as HTMLSelectElement).value).toBe("cross_below");
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const reloaded = getStrategyById(strategy.id)!;
    const condition = reloaded.definition?.entryConditions.long.children
      .find((node) => node.type === "drawn_price_trendline") as LeafCondition | undefined;
    expect(condition?.parameters).toMatchObject({
      start_offset_bars: 2,
      end_offset_bars: 1,
      start_close_ratio: 1,
      end_close_ratio: 0.98,
      side: "resistance",
      tolerance_pct: 0.25,
      trigger: "cross_below",
    });
    expect(reloaded.definition?.entryConditions.long.children).toContainEqual(condition);
    expect(reloaded.strategyHash).toBe(computeStrategyHash(reloaded.definition!));
  });

  it("keeps chart geometry drawing modes mutually exclusive", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-trendline-toggle");
    const trendline = screen.getByTestId("drawn-trendline-toggle");
    const level = screen.getByTestId("drawn-price-level-toggle");
    fireEvent.click(trendline);
    expect(trendline.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(level);
    expect(level.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("drawn-trendline-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  it("clears the prior preview and unfinished chart drawing when switching strategies", async () => {
    const first = seedConditionStrategy();
    const second = seedConditionStrategy({
      id: "demo_strategy_condition_chart_switch",
      long: group("switch-long", "AND", [leaf("switch-long-leaf", "Switch target long", 42)]),
      short: group("switch-short", "OR", [leaf("switch-short-leaf", "Switch target short", 58)]),
    });
    const firstBefore = structuredClone(getStrategyById(first.strategy.id)?.definition);
    const secondBefore = structuredClone(getStrategyById(second.strategy.id)?.definition);
    const fetchMock = await renderBuilder(first.strategy.id);

    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-price-zone-toggle");
    fireEvent.click(screen.getByTestId("drawn-price-zone-toggle"));
    fireEvent.click(screen.getByTestId("mock-zone-anchor"));
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("1/2개 지점");

    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    fireEvent.click(screen.getByTestId(`strategy-row-${second.strategy.id}`));
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    expect(screen.queryByTestId("builder-preview-chart")).toBeNull();
    expect(screen.queryByTestId("drawn-price-zone-add-condition")).toBeNull();
    expect(screen.getByText("미리보기를 실행하세요.")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await screen.findByTestId("drawn-price-zone-toggle");
    fireEvent.click(screen.getByTestId("drawn-price-zone-toggle"));
    expect(screen.getByTestId("candle-sequence-selection-count").textContent).toContain("0/2개 지점");
    expect(getStrategyById(first.strategy.id)?.definition).toEqual(firstBefore);
    expect(getStrategyById(second.strategy.id)?.definition).toEqual(secondBefore);

    let resolveStalePreview: ((response: Response) => void) | null = null;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveStalePreview = resolve;
    }));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await waitFor(() => expect(resolveStalePreview).not.toBeNull());
    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    fireEvent.click(screen.getByTestId(`strategy-row-${first.strategy.id}`));
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    if (!resolveStalePreview) throw new Error("deferred preview request was not captured");
    resolveStalePreview({
      json: async () => ({
        ok: true,
        data: {
          empty: false,
          source: "binance",
          candles: [{ time: 99, open: 100, high: 101, low: 99, close: 100, volume: 1 }],
          markers: [],
          levels: [],
        },
      }),
    } as Response);
    await waitFor(() => expect(screen.queryByTestId("builder-preview-chart")).toBeNull());
  });

  it("rehydrates both trees when switching to another existing strategy", async () => {
    const first = seedConditionStrategy();
    const second = seedConditionStrategy({
      id: "demo_strategy_condition_second",
      long: group("second-long", "OR", [leaf("second-long-leaf", "Second long RSI", 25)]),
      short: group("second-short", "AND", [leaf("second-short-leaf", "Second short RSI", 75)]),
    });
    await renderBuilder(first.strategy.id);
    fireEvent.click(screen.getByTestId(`strategy-row-${second.strategy.id}`));
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.queryByText("Second long RSI")).not.toBeNull();
    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    expect(screen.queryByText("Second short RSI")).not.toBeNull();
    expect(getStrategyById(second.strategy.id)?.ownerUserId).toBe("owner-fixture");
  });

  it("preserves nested group operators and children through a no-op save", async () => {
    const nested = group("long-root", "OR", [
      group("long-nested", "AND", [
        leaf("nested-a", "Nested RSI A", 30),
        leaf("nested-b", "Nested RSI B", 45),
      ]),
    ]);
    const { strategy, definition } = seedConditionStrategy({ long: nested });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    await saveNoopFromCurrentStep("OR");
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long).toEqual(
      definition.entryConditions.long,
    );
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.operator).toBe("OR");
  });

  it("blocks saving an emptied nested condition group without mutating the stored definition", async () => {
    const nested = group("long-root", "OR", [
      group("long-nested", "AND", [leaf("nested-only", "Nested RSI", 30)]),
    ]);
    const { strategy, definition } = seedConditionStrategy({ long: nested });
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    fireEvent.click(within(screen.getByTestId("condition-node-nested-only")).getByRole("button", { name: "삭제" }));
    expect(screen.getByText("조건이 없습니다. 조건을 추가하세요.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("strategy-save"));

    await waitFor(() => expect(screen.getByText("매수 진입: 중첩 조건 그룹에는 하나 이상의 조건이 필요합니다.")).toBeTruthy());
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(getStrategyById(strategy.id)?.definition).toEqual(definition);
  });

  it("exposes supported candle-only conditions with explicit default parameters", async () => {
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", []),
      short: group("short-root", "OR", []),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const conditions = [
      { type: "bullish_structure", label: "상승 구조", category: "structure" },
      { type: "bearish_structure", label: "하락 구조", category: "structure" },
      { type: "break_of_structure", label: "구조 돌파", category: "structure" },
      { type: "change_of_character", label: "성격 전환(ChoCH)", category: "structure" },
      { type: "higher_high", label: "고점 갱신", category: "structure" },
      { type: "higher_low", label: "저점 상승", category: "structure" },
      { type: "lower_high", label: "고점 하락", category: "structure" },
      { type: "lower_low", label: "저점 갱신 하락", category: "structure" },
      { type: "bullish_order_block", label: "상승 오더블럭", category: "order_block" },
      { type: "bearish_order_block", label: "하락 오더블럭", category: "order_block" },
      { type: "bullish_fvg", label: "상승 FVG", category: "fvg" },
      { type: "bearish_fvg", label: "하락 FVG", category: "fvg" },
      { type: "support_trend_line", label: "지지 추세선", category: "trend_line" },
      { type: "resistance_trend_line", label: "저항 추세선", category: "trend_line" },
      { type: "ascending_trend_line", label: "상승 추세선", category: "trend_line" },
      { type: "descending_trend_line", label: "하락 추세선", category: "trend_line" },
      { type: "support_zone", label: "지지 구간", category: "support_resistance" },
      { type: "resistance_zone", label: "저항 구간", category: "support_resistance" },
      { type: "previous_high", label: "직전 고점", category: "support_resistance" },
      { type: "previous_low", label: "직전 저점", category: "support_resistance" },
      { type: "repeated_touch_zone", label: "반복 접촉 구간", category: "support_resistance" },
      { type: "sr_flip", label: "지지·저항 전환", category: "support_resistance" },
      { type: "demand_zone", label: "수요 구간", category: "supply_demand" },
      { type: "ema", label: "EMA", category: "indicator" },
      { type: "sma", label: "SMA", category: "indicator" },
      { type: "vwap", label: "VWAP", category: "indicator" },
      { type: "rsi", label: "RSI", category: "indicator" },
      { type: "atr", label: "ATR", category: "indicator" },
      { type: "volume", label: "거래량", category: "indicator" },
      { type: "roc", label: "ROC(변화율)", category: "indicator" },
      { type: "min_quote_volume", label: "최소 거래대금", category: "filter" },
      { type: "min_volatility", label: "최소 변동성", category: "filter" },
      { type: "max_volatility", label: "최대 변동성", category: "filter" },
      { type: "cost_guard", label: "거래 비용 제한", category: "filter" },
      { type: "breakout_volume_multiplier", label: "돌파 거래량 배수", category: "filter" },
      { type: "candle_body_ratio", label: "캔들 몸통·꼬리 형태", category: "indicator" },
      { type: "supply_zone", label: "공급 구간", category: "supply_demand" },
    ];
    expect(conditions).toHaveLength(37);
    const longConditions = conditions.slice(0, 32);
    const shortConditions = conditions.slice(32);
    const longPicker = screen.getByLabelText("그룹 long-root에 조건 추가");
    for (const condition of longConditions) {
      fireEvent.change(longPicker, { target: { value: condition.type } });
      expect(screen.getAllByText(condition.label).length).toBeGreaterThan(1);
    }
    fireEvent.change(screen.getByLabelText("최소 거래대금"), { target: { value: "1000000" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const shortPicker = screen.getByLabelText("그룹 short-root에 조건 추가");
    for (const condition of shortConditions) {
      fireEvent.change(shortPicker, { target: { value: condition.type } });
      expect(screen.getAllByText(condition.label).length).toBeGreaterThan(1);
    }
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const savedStrategy = getStrategyById(strategy.id)!;
    const longSaved = savedStrategy.definition?.entryConditions.long.children as LeafCondition[];
    const shortSaved = savedStrategy.definition?.entryConditions.short.children as LeafCondition[];
    const saved = [...longSaved, ...shortSaved];
    expect(saved.map((node) => node.type)).toEqual(conditions.map((condition) => condition.type));
    expect(saved.map(({ type, category }) => ({ type, category }))).toEqual(
      conditions.map(({ type, category }) => ({ type, category })),
    );
    expect(saved.find((node) => node.type === "bullish_structure")?.parameters)
      .toMatchObject({ pivot_lookback: 3, min_swing_distance_pct: 0.1 });
    expect(saved.find((node) => node.type === "ascending_trend_line")?.parameters)
      .toMatchObject({ min_pivot_count: 2, tolerance_pct: 0.3 });
    expect(saved.find((node) => node.type === "previous_high")?.parameters)
      .toMatchObject({ lookback: 40, tolerance_pct: 0.25 });
    expect(saved.find((node) => node.type === "demand_zone")?.parameters)
      .toMatchObject({ base_candle_count: 2, max_age_bars: 40 });
    expect(saved.find((node) => node.type === "min_volatility")?.value).toBe(0);
    expect(saved.find((node) => node.type === "min_quote_volume")?.value).toBe(1_000_000);
    expect(saved.find((node) => node.type === "supply_zone")?.parameters)
      .toMatchObject({ base_candle_count: 2, max_age_bars: 40 });
  }, 20_000);

  it("edits represented chart-authored rules without flattening groups or changing unrelated canonical fields", async () => {
    const authoredConditions: LeafCondition[] = [
      {
        id: "authored-zone",
        type: "drawn_price_zone",
        category: "visual_pattern",
        enabled: true,
        description: "Authored price zone",
        parameters: {
          anchor_offset_bars: 2,
          low_close_ratio: 0.9,
          high_close_ratio: 0.95,
          authored_zone_kind: "authored_fair_value_gap",
          side: "long",
          trigger: "touch",
          invalidate_on_close_beyond: true,
          first_touch_only: false,
        },
        comparison: "true",
        value: null,
        validationStatus: "ok",
      } as LeafCondition,
      {
        id: "authored-level",
        type: "drawn_price_level",
        category: "visual_pattern",
        enabled: true,
        description: "Authored horizontal level",
        parameters: { anchor_offset_bars: 2, level_close_ratio: 0.95, trigger: "touch" },
        comparison: "true",
        value: null,
        validationStatus: "ok",
      } as LeafCondition,
      {
        id: "authored-trendline",
        type: "drawn_price_trendline",
        category: "visual_pattern",
        enabled: true,
        description: "Authored trendline",
        parameters: {
          start_offset_bars: 4,
          end_offset_bars: 2,
          start_close_ratio: 1,
          end_close_ratio: 0.98,
          tolerance_pct: 0.25,
          side: "resistance",
          trigger: "touch",
        },
        comparison: "true",
        value: null,
        validationStatus: "ok",
      } as LeafCondition,
    ];
    const originalLong = group("long-root", "AND", [
      group("authored-parent", "OR", authoredConditions),
      leaf("root-sibling", "Unchanged sibling RSI", 35),
    ]);
    const { strategy, definition } = seedConditionStrategy({ long: originalLong });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const parent = within(screen.getByTestId("condition-node-authored-parent"));
    expect(parent.queryByRole("note")).toBeNull();
    expect((parent.getByRole("button", { name: "또는(OR)" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("구간 신호 기준"), { target: { value: "close_inside" } });
    fireEvent.change(screen.getByLabelText("수평선 신호 방식"), { target: { value: "close_above" } });
    fireEvent.change(screen.getByLabelText("추세선 신호 방식"), { target: { value: "cross_below" } });
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const saved = getStrategyById(strategy.id)!;
    expect(saved.ownerUserId).toBe(strategy.ownerUserId);
    expect(saved.definition?.strategyId).toBe(definition.strategyId);
    const expectedLong = structuredClone(definition.entryConditions.long);
    const expectedAuthoredGroup = expectedLong.children[0];
    if (expectedAuthoredGroup.type !== "group") throw new Error("authored condition group fixture is invalid");
    (expectedAuthoredGroup.children[0] as LeafCondition).parameters.trigger = "close_inside";
    (expectedAuthoredGroup.children[1] as LeafCondition).parameters.trigger = "close_above";
    (expectedAuthoredGroup.children[2] as LeafCondition).parameters.trigger = "cross_below";
    expect(saved.definition).toEqual({
      ...definition,
      updatedAt: saved.definition!.updatedAt,
      entryConditions: {
        ...definition.entryConditions,
        long: expectedLong,
      },
    });
    expect(saved.strategyHash).toBe(computeStrategyHash(saved.definition!));

    const editedDefinition = structuredClone(saved.definition!);
    editedDefinition.entryConditions.long = group("backtest-long-root", "AND", [
      structuredClone(expectedAuthoredGroup.children[0]!),
    ]);
    editedDefinition.shortEnabled = false;
    editedDefinition.execution.shortEnabled = false;
    editedDefinition.risk.maxHoldBars = 1;
    const candles = Array.from({ length: 40 }, (_, index) => ({
      openTime: index * 60_000,
      closeTime: index * 60_000 + 59_999,
      open: 100,
      high: 100.2,
      low: 99.8,
      close: 100,
      volume: 1,
    }));
    candles[30] = {
      ...candles[30]!,
      low: 94,
      close: 99.5,
    };
    const execute = (backtestDefinition: CanonicalStrategyDefinition) =>
      runConditionBuilderBacktest({
        def: backtestDefinition,
        symbol: "BTCUSDT",
        candles,
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
      });
    const editedRun = execute(editedDefinition);
    const repeatedEditedRun = execute(editedDefinition);
    const priorTriggerDefinition = structuredClone(editedDefinition);
    const priorZone = priorTriggerDefinition.entryConditions.long.children[0];
    if (priorZone.type !== "drawn_price_zone") throw new Error("persisted price-zone fixture is invalid");
    priorZone.parameters.trigger = "touch";
    const priorTriggerRun = execute(priorTriggerDefinition);
    expect(editedRun.trades).toEqual([]);
    expect(repeatedEditedRun).toEqual(editedRun);
    expect(priorTriggerRun.trades.length).toBeGreaterThan(0);
  });

  it("keeps an unknown future condition visible and read-only, and fails saves without rewriting it", async () => {
    const { strategy } = seedConditionStrategy();
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const raw = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: CanonicalStrategyDefinition;
    };
    const futureCondition = {
      ...raw.definition.entryConditions.long.children[0],
      type: "future_volatility_rule",
      description: "Future volatility rule",
      parameters: { window: 21, threshold: 0.08 },
    } as unknown as LeafCondition;
    raw.definition.entryConditions.long.children = [futureCondition];
    fs.writeFileSync(strategyFile, JSON.stringify(raw, null, 2));
    const diskBeforeSave = fs.readFileSync(strategyFile, "utf8");

    await renderBuilder(strategy.id);
    expect(screen.getByTestId("strategy-condition-definition-readonly").textContent)
      .toContain("전체 편집과 저장을 비활성화");
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByText("Future volatility rule")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("원본 조건과 실행 의미를 보존하기 위해");
    const node = within(screen.getByTestId(`condition-node-${futureCondition.id}`));
    expect((node.getByRole("checkbox", { name: "사용" }) as HTMLInputElement).disabled).toBe(true);
    expect((node.getByRole("button", { name: "삭제" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText(`그룹 long-root에 조건 추가`) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByTestId("strategy-save")).toBeNull();

    expect(() => saveStrategy(strategy.id, {
      definition: raw.definition,
    })).toThrow("지원하지 않는 조건입니다");
    expect(fs.readFileSync(strategyFile, "utf8")).toBe(diskBeforeSave);
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0])
      .toMatchObject({ type: "future_volatility_rule", parameters: { window: 21, threshold: 0.08 } });
  });

  it("keeps a supported condition with a non-executed operator read-only without rewriting it", async () => {
    const condition: LeafCondition = {
      id: "minimum-volume-unsupported-operator",
      type: "min_quote_volume",
      category: "filter",
      enabled: true,
      parameters: {},
      comparison: "true",
      value: 100,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [condition]),
    });
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const raw = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: CanonicalStrategyDefinition;
    };
    const storedCondition = raw.definition.entryConditions.long.children[0];
    if (storedCondition.type === "group") throw new Error("isolated operator fixture has an unexpected group");
    storedCondition.comparison = "above";
    fs.writeFileSync(strategyFile, JSON.stringify(raw, null, 2));
    const diskBefore = fs.readFileSync(strategyFile, "utf8");

    await renderBuilder(strategy.id);
    expect(screen.getByTestId("strategy-condition-definition-readonly").textContent)
      .toContain("전체 편집과 저장을 비활성화");
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByRole("note").textContent).toContain("원본 조건과 실행 의미를 보존하기 위해");
    const node = within(screen.getByTestId(`condition-node-${condition.id}`));
    expect((node.getByRole("checkbox", { name: "사용" }) as HTMLInputElement).disabled).toBe(true);
    expect((node.getByRole("button", { name: "삭제" }) as HTMLButtonElement).disabled).toBe(true);
    expect(node.getByLabelText(/최소 거래대금/) as HTMLInputElement).toHaveProperty("disabled", true);
    expect(screen.queryByTestId("strategy-save")).toBeNull();

    expect(() => saveStrategy(strategy.id, { definition: raw.definition })).toThrow();
    expect(fs.readFileSync(strategyFile, "utf8")).toBe(diskBefore);
  });

  it("keeps unsupported persisted enum values explicit and disables canonical edits", async () => {
    const zone = {
      ...leaf("zone-enum-leaf", "Future price-zone rule", 0),
      type: "drawn_price_zone",
      category: "visual_pattern",
      comparison: "true",
      value: true,
      parameters: {
        anchor_offset_bars: 1,
        low_close_ratio: 0.99,
        high_close_ratio: 1.01,
        match_tolerance_pct: 0,
        authored_zone_kind: "custom_zone",
        side: "long",
        trigger: "touch",
        invalidate_on_close_beyond: true,
        first_touch_only: false,
      },
    } as unknown as LeafCondition;
    const comparison = { ...leaf("future-comparison-leaf", "Future RSI comparison", 35) };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [zone, comparison]) });
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const raw = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: CanonicalStrategyDefinition;
    };
    raw.definition.entryConditions.long.operator = "XOR" as never;
    const storedZone = raw.definition.entryConditions.long.children[0];
    const storedComparison = raw.definition.entryConditions.long.children[1];
    if (storedZone.type !== "drawn_price_zone" || storedComparison.type === "group") {
      throw new Error("isolated future-enum fixture was not stored in the expected shape");
    }
    storedZone.parameters.authored_zone_kind = "future_zone_kind";
    storedZone.parameters.trigger = "future_zone_trigger";
    storedComparison.comparison = "future_comparison" as never;
    fs.writeFileSync(strategyFile, JSON.stringify(raw, null, 2));
    const diskBefore = fs.readFileSync(strategyFile, "utf8");

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.getByTestId("strategy-condition-definition-readonly").textContent)
      .toContain("전체 편집과 저장을 비활성화");
    const zoneNode = within(screen.getByTestId(`condition-node-${zone.id}`));
    const kind = zoneNode.getByLabelText(/직접 지정 구간 분류/) as HTMLSelectElement;
    const trigger = zoneNode.getByLabelText("구간 신호 기준") as HTMLSelectElement;
    const compare = screen.getByLabelText("Future RSI comparison 비교 방식") as HTMLSelectElement;
    expect(kind.value).toBe("future_zone_kind");
    expect(trigger.value).toBe("future_zone_trigger");
    expect(compare.value).toBe("future_comparison");
    expect(kind.disabled).toBe(true);
    expect(trigger.disabled).toBe(true);
    expect(compare.disabled).toBe(true);
    expect(kind.selectedOptions[0]?.textContent).toContain("지원되지 않는 저장값");
    expect(trigger.selectedOptions[0]?.textContent).toContain("지원되지 않는 저장값");
    expect(compare.selectedOptions[0]?.textContent).toContain("지원되지 않는 비교 방식");
    const rootNode = within(screen.getByTestId("condition-group-long-root"));
    expect(rootNode.getByTestId("condition-group-unsupported-operator-long-root").textContent)
      .toContain("XOR");
    expect((rootNode.getByRole("button", { name: "그리고(AND)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("strategy-save")).toBeNull();
    expect(() => saveStrategy(strategy.id, { definition: raw.definition })).toThrow();
    expect(fs.readFileSync(strategyFile, "utf8")).toBe(diskBefore);
  });

  it("preserves unsupported group and incompatible leaf timeframes when canonical save and evaluation reject them", async () => {
    const { strategy } = seedConditionStrategy();
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const raw = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: CanonicalStrategyDefinition;
    };
    raw.definition.entryConditions.long.timeframeOverride = "2h";
    const leafNode = raw.definition.entryConditions.long.children[0];
    if (!leafNode || leafNode.type === "group") {
      throw new Error("isolated timeframe fixture is missing its leaf condition");
    }
    leafNode.timeframeOverride = "5m";
    fs.writeFileSync(strategyFile, JSON.stringify(raw, null, 2));
    const diskBeforeSave = fs.readFileSync(strategyFile);

    const validation = validateCanonicalDefinition(raw.definition);
    expect(validation.ok).toBe(false);
    if (validation.ok) throw new Error("invalid timeframe fixture unexpectedly validated");
    expect(validation.errors).toContain(
      "조건 long-root 시간봉: 지원되지 않는 시간봉입니다: 2h",
    );
    expect(validation.errors).toContain(
      "조건 long-leaf 시간봉: 5m은 기본 15m 봉에서 정확히 집계할 수 없습니다.",
    );
    expect(() => runConditionBuilderBacktest({
      def: raw.definition,
      symbol: "BTCUSDT",
      candles: [],
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    })).toThrow(/^CONDITION_TIMEFRAME_INVALID:/);

    const fetchMock = await renderBuilder(strategy.id);
    const originalFetch = fetchMock.getMockImplementation();
    if (!originalFetch) throw new Error("strategy API fixture implementation is missing");
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          action: string;
          id: string;
          expectedStrategyRevision?: string;
          patch?: { definition: CanonicalStrategyDefinition };
        };
        if (body.action === "save" && body.patch?.definition) {
          try {
            const saved = saveStrategy(body.id, body.patch, body.expectedStrategyRevision);
            return { json: async () => ({ ok: true, data: saved }) } as Response;
          } catch (error) {
            return {
              json: async () => ({
                ok: false,
                error: error instanceof Error ? error.message : "저장할 수 없습니다.",
              }),
            } as Response;
          }
        }
      }
      return originalFetch(input, init);
    });

    const nameInput = screen.getByLabelText("전략 이름") as HTMLInputElement;
    expect(nameInput.disabled).toBe(false);
    fireEvent.change(nameInput, { target: { value: `${nameInput.value} edit` } });
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const groupTimeframe = screen.getByLabelText("그룹 long-root 시간봉") as HTMLSelectElement;
    const leafTimeframe = screen.getByLabelText("조건 Long entry RSI 시간봉") as HTMLSelectElement;
    expect(groupTimeframe.value).toBe("2h");
    expect(groupTimeframe.selectedOptions[0]?.textContent)
      .toContain("현재 기본 시간봉에서 지원되지 않음");
    expect(leafTimeframe.value).toBe("5m");
    expect(leafTimeframe.selectedOptions[0]?.textContent)
      .toContain("현재 기본 시간봉에서 지원되지 않음");
    expect(groupTimeframe.disabled).toBe(false);
    expect(leafTimeframe.disabled).toBe(false);

    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.getByText(/지원되지 않는 시간봉입니다: 2h/)).toBeTruthy());
    expect(fs.readFileSync(strategyFile)).toEqual(diskBeforeSave);
  });

  it("explains and disables Paper execution only for condition-builder strategies without an executable sequence", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-7"));

    const limitation = screen.getByTestId("strategy-paper-execution-unsupported");
    const action = screen.getByTestId("strategy-apply-paper") as HTMLButtonElement;
    expect(limitation.textContent).toContain("동일 전략의 완료 Backtest와 비용 근거가 필요합니다");
    expect(limitation.textContent).toContain("Backtest에서 이 전략을 검증한 뒤 해당 결과에서 Paper를 준비하세요");
    expect(screen.getByTestId("strategy-paper-backtest-link").getAttribute("href"))
      .toBe(`/backtest?strategyId=${encodeURIComponent(strategy.id)}`);
    expect(action.disabled).toBe(true);
    expect(action.getAttribute("aria-describedby")).toBe("strategy-paper-execution-limit");
  });

  it("keeps an unknown or mismatched stored strategy family read-only and explains execution limits", async () => {
    const { strategy } = seedConditionStrategy();
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const raw = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      strategyType?: string;
    };
    raw.strategyType = "future_strategy_family";
    fs.writeFileSync(strategyFile, JSON.stringify(raw, null, 2));
    const bytesBefore = fs.readFileSync(strategyFile);

    await renderBuilder(strategy.id);
    expect(screen.getByTestId("strategy-unsupported-type-readonly").textContent)
      .toContain("편집과 저장을 비활성화했습니다");
    expect(screen.queryByTestId("strategy-save")).toBeNull();

    fireEvent.click(screen.getByTestId("strategy-step-chip-7"));
    expect(screen.getByTestId("strategy-paper-execution-unsupported").textContent)
      .toContain("전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 실행을 차단했습니다");
    expect((screen.getByTestId("strategy-apply-paper") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("strategy-step-chip-8"));
    expect(screen.getByTestId("strategy-live-execution-unsupported").textContent)
      .toContain("전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Live 실행 경로를 확인할 수 없습니다");
    expect(fs.readFileSync(strategyFile)).toEqual(bytesBefore);
  });

  it("disables Paper preparation and explains an invalid persisted event sequence", async () => {
    const { strategy } = seedConditionStrategy({
      eventSequence: buildOrderBlockLongSequence({
        penetrationPct: 0.2,
        stopAtrMult: 1,
        tpAtrMult: 2,
        maxHoldBars: 24,
        zoneLookback: 5,
      }),
    });
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: { eventSequence: { version: number } };
    };
    stored.definition.eventSequence.version += 1;
    fs.writeFileSync(strategyFile, JSON.stringify(stored, null, 2), "utf8");

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-7"));

    const limitation = screen.getByTestId("strategy-paper-execution-unsupported");
    expect(limitation.textContent).toContain("이벤트 시퀀스 정의가 유효하지 않아 Paper를 준비할 수 없습니다");
    expect((screen.getByTestId("strategy-apply-paper") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("strategy-paper-backtest-link")).toBeNull();
  });

  it("explains that unsupported strategies can be registered as candidates but have no Live execution path", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-8"));

    expect(screen.getByTestId("strategy-live-execution-unsupported").textContent)
      .toContain("유효한 이벤트 시퀀스");
    expect(screen.getByTestId("strategy-live-execution-unsupported").textContent)
      .toContain("실전 활성화나 주문을 시작하지 않습니다");
    expect((screen.getByTestId("strategy-apply-live") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not show the unsupported Live limitation for a valid event-sequence strategy", async () => {
    const eventSequence = buildOrderBlockLongSequence({
      penetrationPct: 0.2,
      stopAtrMult: 1,
      tpAtrMult: 2,
      maxHoldBars: 24,
      zoneLookback: 5,
    });
    const { strategy } = seedConditionStrategy({ eventSequence });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-8"));

    expect(screen.queryByTestId("strategy-live-execution-unsupported")).toBeNull();
  });

  it("edits and persists the canonical OB/FVG execution controls", async () => {
    const ob: LeafCondition = {
      id: "editable-ob",
      type: "bullish_order_block",
      category: "order_block",
      enabled: true,
      parameters: { min_volume_mult: 1, invalidate_on_close_beyond: true },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const fvg: LeafCondition = {
      id: "editable-fvg",
      type: "bullish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { min_gap_abs: 0, partial_fill_pct: 1, full_fill_invalidates: true, invalidate_on_close_through: true },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [ob, fvg]),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const settings = screen.getByTestId("condition-group-long-root");
    fireEvent.change(within(settings).getByLabelText("최소 거래량 배수"), { target: { value: "1.8" } });
    fireEvent.click(within(settings).getByLabelText("구간 종가 이탈 시 무효화"));
    fireEvent.change(within(settings).getByLabelText("최소 갭 절대값 (가격 단위)"), { target: { value: "0.75" } });
    fireEvent.change(within(settings).getByLabelText("필요한 갭 채움 비율(%)"), { target: { value: "35" } });
    fireEvent.click(within(settings).getByLabelText("갭이 완전히 채워지면 무효화"));
    fireEvent.click(within(settings).getByLabelText("갭 반대편 종가 관통 시 무효화"));
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.id === ob.id)).toMatchObject({
      parameters: { min_volume_mult: 1.8, invalidate_on_close_beyond: false },
    });
    expect(saved?.find((node) => node.id === fvg.id)).toMatchObject({
      parameters: {
        min_gap_abs: 0.75,
        partial_fill_pct: 35,
        full_fill_invalidates: false,
        invalidate_on_close_through: false,
      },
    });
  });

  it("preserves and edits bullish/bearish FVG invalidation flags independently", async () => {
    const bullish: LeafCondition = {
      id: "independent-bullish-fvg-invalidation",
      type: "bullish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { full_fill_invalidates: true, invalidate_on_close_through: false },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const bearish: LeafCondition = {
      id: "independent-bearish-fvg-invalidation",
      type: "bearish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { full_fill_invalidates: false, invalidate_on_close_through: true },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [bullish]),
      short: group("short-root", "AND", [bearish]),
    });
    const originalDefinition = structuredClone(getStrategyById(strategy.id)?.definition);
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const getFvgFlag = (id: string, flag: "full_fill_invalidates" | "invalidate_on_close_through") =>
      screen.getByTestId(`condition-settings-${id}`).querySelector<HTMLInputElement>(`input[id$="-${flag}"]`)!;
    const bullishFullFill = getFvgFlag(bullish.id, "full_fill_invalidates");
    const bullishCloseThrough = getFvgFlag(bullish.id, "invalidate_on_close_through");
    expect(bullishFullFill.checked).toBe(true);
    expect(bullishCloseThrough.checked).toBe(false);

    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    const bearishFullFill = getFvgFlag(bearish.id, "full_fill_invalidates");
    const bearishCloseThrough = getFvgFlag(bearish.id, "invalidate_on_close_through");
    expect(bearishFullFill.checked).toBe(false);
    expect(bearishCloseThrough.checked).toBe(true);

    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    await saveAfterRevertingName();
    const afterNoOpDefinition = getStrategyById(strategy.id)?.definition;
    const { updatedAt: _originalUpdatedAt, ...originalCanonicalDefinition } = originalDefinition!;
    const { updatedAt: _savedUpdatedAt, ...savedCanonicalDefinition } = afterNoOpDefinition!;
    expect(savedCanonicalDefinition).toEqual(originalCanonicalDefinition);

    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.click(getFvgFlag(bullish.id, "full_fill_invalidates"));
    expect(getFvgFlag(bullish.id, "full_fill_invalidates").checked).toBe(false);
    expect(getFvgFlag(bullish.id, "invalidate_on_close_through").checked).toBe(false);

    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    fireEvent.click(getFvgFlag(bearish.id, "invalidate_on_close_through"));
    expect(getFvgFlag(bearish.id, "full_fill_invalidates").checked).toBe(false);
    expect(getFvgFlag(bearish.id, "invalidate_on_close_through").checked).toBe(false);

    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    await saveAfterRevertingName();
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions;
    expect(saved?.long.children[0]).toMatchObject({
      parameters: { full_fill_invalidates: false, invalidate_on_close_through: false },
    });
    expect(saved?.short.children[0]).toMatchObject({
      parameters: { full_fill_invalidates: false, invalidate_on_close_through: false },
    });
  });

  it("uses the canonical positive-integer max-age constraints for bullish and bearish FVG", async () => {
    const bullish: LeafCondition = {
      id: "bullish-fvg-max-age-contract",
      type: "bullish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { max_age_bars: 50 },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const bearish: LeafCondition = {
      id: "bearish-fvg-max-age-contract",
      type: "bearish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { max_age_bars: 50 },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [bullish]),
      short: group("short-root", "AND", [bearish]),
    });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const bullishMaxAge = within(screen.getByTestId(`condition-settings-${bullish.id}`))
      .getByLabelText("최대 유효 봉") as HTMLInputElement;
    expect(bullishMaxAge.min).toBe("1");
    expect(bullishMaxAge.step).toBe("1");

    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    const bearishMaxAge = within(screen.getByTestId(`condition-settings-${bearish.id}`))
      .getByLabelText("최대 유효 봉") as HTMLInputElement;
    expect(bearishMaxAge.min).toBe("1");
    expect(bearishMaxAge.step).toBe("1");
  });

  it("exposes and persists the authoritative order-block mitigation threshold in both directions", async () => {
    const bullish: LeafCondition = {
      id: "editable-bullish-ob-mitigation",
      type: "bullish_order_block",
      category: "order_block",
      enabled: true,
      parameters: { mitigation_pct: 50 },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const bearish: LeafCondition = {
      id: "editable-bearish-ob-mitigation",
      type: "bearish_order_block",
      category: "order_block",
      enabled: true,
      parameters: { mitigation_pct: 50 },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [bullish]),
      short: group("short-root", "AND", [bearish]),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    fireEvent.change(
      within(screen.getByTestId(`condition-settings-${bullish.id}`)).getByLabelText("구간 채움 비율(%)"),
      { target: { value: "35" } },
    );
    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    fireEvent.change(
      within(screen.getByTestId(`condition-settings-${bearish.id}`)).getByLabelText("구간 채움 비율(%)"),
      { target: { value: "65" } },
    );
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions;
    expect(saved?.long.children[0]).toMatchObject({ parameters: { mitigation_pct: 35 } });
    expect(saved?.short.children[0]).toMatchObject({ parameters: { mitigation_pct: 65 } });
  });

  it("labels complete-fill and close-through FVG invalidation separately in both directions", async () => {
    const bullish: LeafCondition = {
      id: "label-bullish-fvg",
      type: "bullish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { full_fill_invalidates: true, invalidate_on_close_through: true },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const bearish: LeafCondition = {
      id: "label-bearish-fvg",
      type: "bearish_fvg",
      category: "fvg",
      enabled: true,
      parameters: { full_fill_invalidates: true, invalidate_on_close_through: true },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [bullish]),
      short: group("short-root", "OR", [bearish]),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    expect(screen.getByLabelText("갭이 완전히 채워지면 무효화")).toBeTruthy();
    expect(screen.getByLabelText("갭 반대편 종가 관통 시 무효화")).toBeTruthy();
    expect(screen.queryByLabelText("갭 바깥 종가 시 무효화")).toBeNull();
    fireEvent.click(screen.getByTestId("strategy-step-chip-2"));
    expect(screen.getByLabelText("갭이 완전히 채워지면 무효화")).toBeTruthy();
    expect(screen.getByLabelText("갭 반대편 종가 관통 시 무효화")).toBeTruthy();
    expect(screen.queryByLabelText("갭 바깥 종가 시 무효화")).toBeNull();
  });

  it("edits and persists structure, trendline, and zone detector controls", async () => {
    const makeCondition = (
      id: string,
      type: LeafCondition["type"],
      category: LeafCondition["category"],
    ): LeafCondition => ({
      id,
      type,
      category,
      enabled: true,
      parameters: {},
      comparison: "true",
      value: true,
      validationStatus: "ok",
    });
    const conditions = [
      makeCondition("editable-structure", "bullish_structure", "structure"),
      makeCondition("editable-bos", "break_of_structure", "structure"),
      makeCondition("editable-support-line", "support_trend_line", "trend_line"),
      makeCondition("editable-support-zone", "support_zone", "support_resistance"),
      makeCondition("editable-resistance-zone", "resistance_zone", "support_resistance"),
      makeCondition("editable-demand-zone", "demand_zone", "supply_demand"),
    ];
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", conditions) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const structureSettings = within(screen.getByTestId("condition-settings-editable-structure"));
    fireEvent.change(structureSettings.getByLabelText("ATR 임계 배수"), { target: { value: "0.8" } });
    fireEvent.change(structureSettings.getByLabelText("ATR 계산 기간"), { target: { value: "20" } });
    const bosSettings = within(screen.getByTestId("condition-settings-editable-bos"));
    fireEvent.click(bosSettings.getByLabelText("꼬리 돌파 포함"));
    const trendlineSettings = within(screen.getByTestId("condition-settings-editable-support-line"));
    fireEvent.click(trendlineSettings.getByLabelText("꼬리 돌파 포함"));
    fireEvent.change(trendlineSettings.getByLabelText("최소 기울기"), { target: { value: "0.02" } });
    fireEvent.change(trendlineSettings.getByLabelText("최대 기울기"), { target: { value: "0.8" } });
    fireEvent.change(trendlineSettings.getByLabelText("최소 피벗 수"), { target: { value: "3" } });
    const supportSettings = within(screen.getByTestId("condition-settings-editable-support-zone"));
    expect(supportSettings.getByTestId("condition-semantics-editable-support-zone").textContent)
      .toContain("허용 오차 범위에 다시 닿을 때");
    fireEvent.click(supportSettings.getByLabelText("거래량 확인"));
    fireEvent.click(supportSettings.getByLabelText("돌파 확인"));
    expect(supportSettings.getByTestId("condition-semantics-editable-support-zone").textContent)
      .toContain("지지 구간 하단 아래에서 종가가 마감해야");
    const resistanceSettings = within(screen.getByTestId("condition-settings-editable-resistance-zone"));
    fireEvent.click(resistanceSettings.getByLabelText("돌파 확인"));
    expect(resistanceSettings.getByTestId("condition-semantics-editable-resistance-zone").textContent)
      .toContain("저항 구간 상단 위에서 종가가 마감해야");
    fireEvent.change(supportSettings.getByLabelText("최대 유효 봉"), { target: { value: "80" } });
    const demandSettings = within(screen.getByTestId("condition-settings-editable-demand-zone"));
    fireEvent.change(demandSettings.getByLabelText("ATR 계산 기간"), { target: { value: "21" } });

    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.id === "editable-structure")).toMatchObject({
      parameters: { atr_threshold_mult: 0.8, atr_period: 20 },
    });
    expect(saved?.find((node) => node.id === "editable-bos")).toMatchObject({
      parameters: { wick_inclusion: true },
    });
    expect(saved?.find((node) => node.id === "editable-support-line")).toMatchObject({
      parameters: { breakout_by_wick: true, slope_min: 0.02, slope_max: 0.8, min_pivot_count: 3 },
    });
    expect(saved?.find((node) => node.id === "editable-support-zone")).toMatchObject({
      parameters: { volume_confirmation: true, breakout_confirmation: true, max_age_bars: 80 },
    });
    expect(saved?.find((node) => node.id === "editable-resistance-zone")).toMatchObject({
      parameters: { breakout_confirmation: true },
    });
    expect(saved?.find((node) => node.id === "editable-demand-zone")).toMatchObject({
      parameters: { atr_period: 21 },
    });
  });

  it("persists and reloads support-line retest semantics into the canonical signal", async () => {
    const supportLine: LeafCondition = {
      id: "retest-support-line",
      type: "support_trend_line",
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: 2,
        min_touch_count: 2,
        slope_min: 0.5,
        slope_max: 1,
        tolerance_pct: 0.3,
        breakout_by_close: false,
        breakout_by_wick: true,
        confirmation_candles: 0,
        retest_required: false,
        max_age_bars: 100,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", [supportLine]) });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const settings = within(screen.getByTestId("condition-settings-retest-support-line"));
    const retestControl = settings.getByLabelText("재시험 필요") as HTMLInputElement;
    expect(retestControl.checked).toBe(false);
    fireEvent.click(retestControl);
    fireEvent.click(screen.getByTestId("strategy-save"));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const savedDefinition = getStrategyById(strategy.id)?.definition;
    const savedLine = savedDefinition?.entryConditions.long.children[0] as LeafCondition;
    expect(savedLine.parameters.retest_required).toBe(true);

    cleanup();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect((within(screen.getByTestId("condition-settings-retest-support-line")).getByLabelText("재시험 필요") as HTMLInputElement).checked).toBe(true);

    const candles = Array.from({ length: 24 }, (_, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: 102,
      high: 105,
      low: 100,
      close: 103,
      volume: 1_000,
    }));
    candles[5] = { ...candles[5]!, low: 90 };
    candles[12] = { ...candles[12]!, low: 95 };
    candles[18] = { ...candles[18]!, low: 99.8 };
    candles[19] = { ...candles[19]!, low: 100 };
    expect(evaluateBuilderSignal(savedDefinition!, { candles, bar: 19 })).toBe("FLAT");
    expect(evaluateBuilderSignal({
      ...savedDefinition!,
      entryConditions: {
        ...savedDefinition!.entryConditions,
        long: {
          ...savedDefinition!.entryConditions.long,
          children: [{ ...savedLine, parameters: { ...savedLine.parameters, retest_required: false } }],
        },
      },
    }, { candles, bar: 19 })).toBe("LONG");
  });

  it("labels a below body-ratio threshold as a maximum, without changing its canonical operator", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND") });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), {
      target: { value: "candle_body_ratio" },
    });

    const comparison = screen.getByLabelText("캔들 몸통·꼬리 형태 비교 방식") as HTMLSelectElement;
    expect(within(comparison).getByRole("option", { name: "초과 (같음 제외)" })).toBeTruthy();
    expect(within(comparison).getByRole("option", { name: "미만 (같음 제외)" })).toBeTruthy();
    const threshold = screen.getByLabelText("최소 몸통 비율") as HTMLInputElement;
    fireEvent.change(threshold, { target: { value: "0.4" } });
    fireEvent.change(comparison, { target: { value: "below" } });

    expect(screen.queryByLabelText("최소 몸통 비율")).toBeNull();
    expect((screen.getByLabelText("최대 몸통 비율") as HTMLInputElement).value).toBe("0.4");
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children
      .find((node) => node.type === "candle_body_ratio") as LeafCondition | undefined;
    expect(saved).toMatchObject({ comparison: "below", value: 0.4 });
  });

  it("does not present previous-high/low metadata width as a signal control and preserves legacy values", async () => {
    const makePreviousLevel = (id: string, type: "previous_high" | "previous_low"): LeafCondition => ({
      id,
      type,
      category: "support_resistance",
      enabled: true,
      parameters: { lookback: 40, tolerance_pct: 0.25, zone_width_pct: 0.3 },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    });
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [
        makePreviousLevel("previous-high", "previous_high"),
        makePreviousLevel("previous-low", "previous_low"),
      ]),
    });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    for (const id of ["previous-high", "previous-low"]) {
      const settings = within(screen.getByTestId(`condition-settings-${id}`));
      expect(settings.queryByLabelText("구간 폭(%)")).toBeNull();
      expect(settings.getByLabelText("허용 오차(%)")).not.toBeNull();
    }

    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.id === "previous-high")).toMatchObject({
      parameters: { lookback: 40, tolerance_pct: 0.25, zone_width_pct: 0.3 },
    });
    expect(saved?.find((node) => node.id === "previous-low")).toMatchObject({
      parameters: { lookback: 40, tolerance_pct: 0.25, zone_width_pct: 0.3 },
    });
  });

  it("restores and saves max-age controls for previous-high and previous-low conditions", async () => {
    const makePreviousLevel = (
      id: string,
      type: "previous_high" | "previous_low",
      maxAgeBars: number,
    ): LeafCondition => ({
      id,
      type,
      category: "support_resistance",
      enabled: true,
      parameters: { lookback: 40, tolerance_pct: 0.25, max_age_bars: maxAgeBars },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    });
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [
        makePreviousLevel("previous-high-max-age", "previous_high", 45),
        makePreviousLevel("previous-low-max-age", "previous_low", 60),
      ]),
    });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const highAge = within(screen.getByTestId("condition-settings-previous-high-max-age"))
      .getByLabelText("최대 유효 봉") as HTMLInputElement;
    const lowAge = within(screen.getByTestId("condition-settings-previous-low-max-age"))
      .getByLabelText("최대 유효 봉") as HTMLInputElement;
    expect(highAge.value).toBe("45");
    expect(lowAge.value).toBe("60");
    expect(highAge.min).toBe("1");
    expect(highAge.step).toBe("1");

    fireEvent.change(highAge, { target: { value: "30" } });
    fireEvent.change(lowAge, { target: { value: "75" } });
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.id === "previous-high-max-age")?.parameters.max_age_bars).toBe(30);
    expect(saved?.find((node) => node.id === "previous-low-max-age")?.parameters.max_age_bars).toBe(75);
  });

  it("restores, validates, and saves ATR periods for min/max volatility conditions", async () => {
    const makeVolatility = (id: string, type: "min_volatility" | "max_volatility", threshold: number, atrPeriod: number): LeafCondition => ({
      id,
      type,
      category: "filter",
      enabled: true,
      parameters: { atr_period: atrPeriod },
      comparison: "true",
      value: threshold,
      validationStatus: "ok",
    });
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [
        makeVolatility("min-volatility-period", "min_volatility", 1.5, 21),
        makeVolatility("max-volatility-period", "max_volatility", 35, 34),
      ]),
    });

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const minPeriod = within(screen.getByTestId("condition-settings-min-volatility-period"))
      .getByLabelText("ATR 계산 기간") as HTMLInputElement;
    const maxPeriod = within(screen.getByTestId("condition-settings-max-volatility-period"))
      .getByLabelText("ATR 계산 기간") as HTMLInputElement;
    expect(minPeriod.value).toBe("21");
    expect(maxPeriod.value).toBe("34");
    expect(minPeriod.min).toBe("1");
    expect(minPeriod.step).toBe("1");
    fireEvent.change(minPeriod, { target: { value: "14" } });
    fireEvent.change(maxPeriod, { target: { value: "50" } });
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(saved?.find((node) => node.id === "min-volatility-period")).toMatchObject({
      value: 1.5,
      parameters: { atr_period: 14 },
    });
    expect(saved?.find((node) => node.id === "max-volatility-period")).toMatchObject({
      value: 35,
      parameters: { atr_period: 50 },
    });
  });

  it("preserves the evaluator's parameter fallback for a legacy minimum-volume threshold", async () => {
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [
        { ...leaf("minimum-volume-fallback", "Minimum quote volume", 1_000_000), type: "min_quote_volume", category: "filter", parameters: { min: 1_000_000 }, comparison: "true", value: 1_000_000 },
      ]),
    });
    const strategyPath = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const record = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      definition: CanonicalStrategyDefinition;
      strategyHash?: string;
    };
    const persistedLeaf = record.definition.entryConditions.long.children[0] as LeafCondition;
    persistedLeaf.value = null;
    record.strategyHash = computeStrategyHash(record.definition);
    fs.writeFileSync(strategyPath, JSON.stringify(record, null, 2));

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const threshold = within(screen.getByTestId("condition-settings-minimum-volume-fallback"))
      .getByLabelText("최소 거래대금") as HTMLInputElement;
    expect(threshold.value).toBe("1000000");
    fireEvent.change(threshold, { target: { value: "2000000" } });
    await saveNoopFromCurrentStep("AND");

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0] as LeafCondition;
    expect(saved).toMatchObject({
      type: "min_quote_volume",
      value: 2_000_000,
      parameters: { min: 1_000_000 },
    });
  });

  it("explains why a new minimum-volume condition cannot be saved at its zero placeholder", async () => {
    const { strategy } = seedConditionStrategy({ long: group("long-root", "AND", []) });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("그룹 long-root에 조건 추가"), { target: { value: "min_quote_volume" } });

    expect(screen.getByText("최소 거래대금은 0보다 큰 값을 입력해야 합니다.")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("최소 거래대금"), { target: { value: "1000000" } });
    expect(screen.queryByText("최소 거래대금은 0보다 큰 값을 입력해야 합니다.")).toBeNull();
    await saveNoopFromCurrentStep("AND");
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0]).toMatchObject({
      type: "min_quote_volume",
      value: 1_000_000,
    });
  });

  it("keeps the existing Paper action available for a supported safe-parameter strategy", async () => {
    const strategy = createStrategy({
      id: "demo_strategy_safe_paper_action",
      ownerUserId: "owner-fixture",
      name: "Supported Safe Paper fixture",
      strategyType: "safe_params",
      timeframe: "15m",
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-7"));

    expect((screen.getByTestId("strategy-apply-paper") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("strategy-paper-execution-unsupported")).toBeNull();
  });

  it("edits a nested group without flattening its parent or sibling conditions", async () => {
    const nested = group("long-root", "OR", [
      group("long-nested", "AND", [
        leaf("nested-a", "Nested RSI A", 30),
        leaf("nested-b", "Nested RSI B", 45),
      ]),
      leaf("root-sibling", "Root sibling RSI", 55),
    ]);
    const { strategy } = seedConditionStrategy({ long: nested });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const nestedGroup = within(screen.getByTestId("condition-group-long-nested"));
    fireEvent.click(nestedGroup.getByRole("button", { name: "또는(OR)" }));
    fireEvent.change(
      nestedGroup.getByLabelText("그룹 long-nested에 조건 추가"),
      { target: { value: "ema" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long;
    expect(saved?.operator).toBe("OR");
    expect(saved?.children.map((child) => child.id)).toEqual([
      "long-nested",
      "root-sibling",
    ]);
    const savedNested = saved?.children[0];
    expect(savedNested?.type).toBe("group");
    if (savedNested?.type !== "group") throw new Error("nested group was flattened");
    expect(savedNested.operator).toBe("OR");
    expect(savedNested.children.map((child) => child.id)).toEqual([
      "nested-a",
      "nested-b",
      expect.any(String),
    ]);
    expect(savedNested.children[2]).toMatchObject({ type: "ema", category: "indicator" });
  });

  it("preserves canonical behavior on a no-op save apart from the update timestamp", async () => {
    const { strategy, definition } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    const name = screen.getByLabelText("전략 이름");
    fireEvent.change(name, { target: { value: "Temporary name" } });
    fireEvent.change(name, { target: { value: strategy.name } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    const saved = getStrategyById(strategy.id)?.definition;
    expect(saved).toBeDefined();
    const { updatedAt: _savedAt, ...savedBehavior } = saved!;
    const { updatedAt: _originalAt, ...originalBehavior } = definition;
    expect(savedBehavior).toEqual(originalBehavior);
  });

  it("persists an intentional condition edit without dropping the remaining tree", async () => {
    const { strategy, definition } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    expect(screen.queryByText("Long entry RSI")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("사용"));
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long;
    expect(saved?.children[0]?.enabled).toBe(false);
    expect(saved?.operator).toBe(definition.entryConditions.long.operator);
  });

  it("edits detector comparison and threshold values without changing unrelated condition fields", async () => {
    const { strategy, definition } = seedConditionStrategy();
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("기준 RSI"), { target: { value: "42" } });
    fireEvent.change(screen.getByLabelText("Long entry RSI 비교 방식"), {
      target: { value: "above" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const saved = getStrategyById(strategy.id)?.definition?.entryConditions.long;
    expect(saved?.children[0]).toMatchObject({
      ...definition.entryConditions.long.children[0],
      comparison: "above",
      value: 42,
    });
    expect(saved?.operator).toBe(definition.entryConditions.long.operator);
    expect(saved?.id).toBe(definition.entryConditions.long.id);
  });

  it("exposes validator-aligned minimum and integer bounds for filter thresholds", async () => {
    const costGuard: LeafCondition = {
      id: "cost-guard-bound",
      type: "cost_guard",
      category: "filter",
      enabled: true,
      parameters: {},
      comparison: "true",
      value: 3,
      validationStatus: "ok",
    };
    const rank: LeafCondition = {
      id: "rank-bound",
      type: "quote_volume_rank",
      category: "filter",
      enabled: true,
      parameters: {},
      comparison: "true",
      value: 10,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [costGuard, rank]),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    expect((screen.getByLabelText("비용 대비 기대수익 배수") as HTMLInputElement).min).toBe("1");
    const rankInput = screen.getByLabelText("최대 거래대금 순위") as HTMLInputElement;
    expect(rankInput.min).toBe("1");
    expect(rankInput.step).toBe("1");
  });

  it("resolves supported legacy filter thresholds, keeps no-op saves intact, and persists one intentional edit", async () => {
    const filters: LeafCondition[] = [
      { id: "cost-guard-fallback", type: "cost_guard", category: "filter", enabled: true, parameters: { cost_guard_k: 2.5 }, comparison: "true", value: null, validationStatus: "ok" },
      { id: "rank-parameter-fallback", type: "quote_volume_rank", category: "filter", enabled: true, parameters: { max_rank: 12 }, comparison: "true", value: null, validationStatus: "ok" },
      { id: "breakout-multiplier-fallback", type: "breakout_volume_multiplier", category: "filter", enabled: true, parameters: { mult: 2.25 }, comparison: "true", value: null, validationStatus: "ok" },
      { id: "min-volatility-fallback", type: "min_volatility", category: "filter", enabled: true, parameters: { min: 1.5 }, comparison: "true", value: null, validationStatus: "ok" },
      { id: "max-volatility-fallback", type: "max_volatility", category: "filter", enabled: true, parameters: { max: 35 }, comparison: "true", value: null, validationStatus: "ok" },
      { id: "spread-parameter-fallback", type: "spread_limit", category: "filter", enabled: true, parameters: { max: 0.25 }, comparison: "true", value: null, validationStatus: "ok" },
    ];
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", filters),
    });
    const before = JSON.parse(JSON.stringify(getStrategyById(strategy.id)?.definition)) as CanonicalStrategyDefinition;

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    const expectedValues: Array<[string, string]> = [
      ["비용 대비 기대수익 배수", "2.5"],
      ["최대 거래대금 순위", "12"],
      ["평균 대비 거래량 배수", "2.25"],
      ["최소 변동성(%)", "1.5"],
      ["최대 변동성(%)", "35"],
      ["최대 스프레드(%)", "0.25"],
    ];
    for (const [label, expected] of expectedValues) {
      const input = screen.getByLabelText(label) as HTMLInputElement;
      expect(input.value, label).toBe(expected);
      expect(input.disabled, label).toBe(false);
    }

    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    await saveAfterRevertingName();
    const afterNoOp = getStrategyById(strategy.id)?.definition;
    const { updatedAt: _beforeUpdatedAt, ...beforeBehavior } = before;
    const { updatedAt: _noOpUpdatedAt, ...afterNoOpBehavior } = afterNoOp!;
    expect(afterNoOpBehavior).toEqual(beforeBehavior);

    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("최대 거래대금 순위"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    const afterEdit = getStrategyById(strategy.id)?.definition;
    const originalRank = before.entryConditions.long.children.find((child) => child.id === "rank-parameter-fallback");
    const savedRank = afterEdit?.entryConditions.long.children.find((child) => child.id === "rank-parameter-fallback");
    expect(savedRank).toMatchObject({ ...originalRank, value: 9 });
    expect(savedRank?.parameters).toEqual(originalRank?.parameters);
    expect(afterEdit?.entryConditions.long.children.filter((child) => child.id !== "rank-parameter-fallback"))
      .toEqual(before.entryConditions.long.children.filter((child) => child.id !== "rank-parameter-fallback"));
  });

  it("blocks saving a zero breakout volume multiplier before issuing a persistence request", async () => {
    const breakout: LeafCondition = {
      id: "breakout-positive-multiplier",
      type: "breakout_volume_multiplier",
      category: "filter",
      enabled: true,
      parameters: { mult: 1.5, lookback_bars: 20 },
      comparison: "true",
      value: 1.5,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [breakout]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const valueInput = screen.getByLabelText("평균 대비 거래량 배수") as HTMLInputElement;
    expect(valueInput.min).toBe("0");

    fireEvent.change(valueInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));

    expect((await screen.findByRole("alert")).textContent)
      .toContain("돌파 거래량 배수는 0보다 큰 값을 입력해야 합니다.");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0])
      .toMatchObject({ id: breakout.id, value: 1.5, parameters: breakout.parameters });
  });

  it("blocks saving zero minimum quote volume before issuing a persistence request", async () => {
    const minimumQuoteVolume: LeafCondition = {
      id: "positive-minimum-quote-volume",
      type: "min_quote_volume",
      category: "filter",
      enabled: true,
      parameters: { min: 1_000_000 },
      comparison: "true",
      value: 1_000_000,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [minimumQuoteVolume]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("최소 거래대금"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));

    expect((await screen.findByRole("alert")).textContent)
      .toContain("최소 거래대금은 0보다 큰 값을 입력해야 합니다.");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0])
      .toMatchObject({ id: minimumQuoteVolume.id, value: 1_000_000, parameters: minimumQuoteVolume.parameters });
  });

  it("validates a cost-guard threshold with the canonical validator before persistence", async () => {
    const costGuard: LeafCondition = {
      id: "positive-cost-guard",
      type: "cost_guard",
      category: "filter",
      enabled: true,
      parameters: { cost_guard_k: 2 },
      comparison: "true",
      value: 2,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [costGuard]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(screen.getByLabelText("비용 대비 기대수익 배수"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));

    expect(await screen.findByText(/비용 대비 기대수익 배수 값이 올바르지 않습니다/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition?.entryConditions.long.children[0])
      .toMatchObject({ id: costGuard.id, value: 2, parameters: costGuard.parameters });
  });

  it("constrains candle-body ratio scalar and range inputs to canonical zero-to-one bounds", async () => {
    const rangeRule: LeafCondition = {
      id: "body-ratio-range",
      type: "candle_body_ratio",
      category: "indicator",
      enabled: true,
      parameters: { offset_bars: 0, direction: "any" },
      comparison: "between",
      value: [0.25, 0.75],
      validationStatus: "ok",
    };
    const scalarRule: LeafCondition = {
      id: "body-ratio-scalar",
      type: "candle_body_ratio",
      category: "indicator",
      enabled: true,
      parameters: { offset_bars: 0, direction: "any" },
      comparison: "above",
      value: 0.5,
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [rangeRule, scalarRule]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const rangeMin = document.getElementById("condition-body-ratio-range-value-0") as HTMLInputElement;
    const rangeMax = document.getElementById("condition-body-ratio-range-value-1") as HTMLInputElement;
    const scalar = document.getElementById("condition-body-ratio-scalar-value") as HTMLInputElement;
    for (const input of [rangeMin, rangeMax, scalar]) {
      expect(input.min).toBe("0");
      expect(input.max).toBe("1");
    }

    fireEvent.change(rangeMin, { target: { value: "0" } });
    fireEvent.change(rangeMax, { target: { value: "1" } });
    fireEvent.change(scalar, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());
    const persisted = getStrategyById(strategy.id)?.definition?.entryConditions.long.children;
    expect(persisted?.find((node) => node.id === rangeRule.id)).toMatchObject({ value: [0, 1] });
    expect(persisted?.find((node) => node.id === scalarRule.id)).toMatchObject({ value: 1 });

    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const savedDefinition = structuredClone(getStrategyById(strategy.id)?.definition);
    const postsBeforeInvalidEdit = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").length;
    const updatedScalar = document.getElementById("condition-body-ratio-scalar-value") as HTMLInputElement;
    fireEvent.change(updatedScalar, { target: { value: "1.01" } });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));
    expect(await screen.findByText(/몸통 비율 기준은 0과 1 사이의 유한한 숫자여야 합니다/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(postsBeforeInvalidEdit);
    expect(getStrategyById(strategy.id)?.definition).toEqual(savedDefinition);

  });

  it("rejects an inverted candle-body ratio range before persistence", async () => {
    const rangeRule: LeafCondition = {
      id: "inverted-body-ratio-range",
      type: "candle_body_ratio",
      category: "indicator",
      enabled: true,
      parameters: { offset_bars: 0, direction: "any" },
      comparison: "between",
      value: [0.25, 0.75],
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [rangeRule]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    const before = structuredClone(getStrategyById(strategy.id)?.definition);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const rangeMin = document.getElementById("condition-inverted-body-ratio-range-value-0") as HTMLInputElement;
    const rangeMax = document.getElementById("condition-inverted-body-ratio-range-value-1") as HTMLInputElement;
    fireEvent.change(rangeMin, { target: { value: "0.9" } });
    fireEvent.change(rangeMax, { target: { value: "0.1" } });
    expect(rangeMin.value).toBe("0.9");
    expect(rangeMax.value).toBe("0.1");
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));

    expect(await screen.findByText(/몸통 비율 범위는 0과 1 사이의 오름차순 값이어야 합니다/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition).toEqual(before);
  });

  it("blocks an invalid ordinary indicator range before persistence", async () => {
    const rsiRange: LeafCondition = {
      id: "invalid-rsi-range",
      type: "rsi",
      category: "indicator",
      enabled: true,
      parameters: { period: 14 },
      comparison: "between",
      value: [20, 80],
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [rsiRange]),
    });
    const fetchMock = await renderBuilder(strategy.id);
    const before = structuredClone(getStrategyById(strategy.id)?.definition);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    fireEvent.change(document.getElementById("condition-invalid-rsi-range-value-0") as HTMLInputElement, {
      target: { value: "90" },
    });
    fireEvent.change(document.getElementById("condition-invalid-rsi-range-value-1") as HTMLInputElement, {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장 후 다음" }));

    expect(await screen.findByText(/비교 범위/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition).toEqual(before);
  });

  it("explains the actual close-price semantics for an indicator between range", async () => {
    const smaRange: LeafCondition = {
      id: "sma-close-price-range",
      type: "sma",
      category: "indicator",
      enabled: true,
      parameters: { period: 14, compare_to_price: true },
      comparison: "between",
      value: [100, 120],
      validationStatus: "ok",
    };
    const { strategy } = seedConditionStrategy({
      long: group("long-root", "AND", [smaRange]),
    });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    expect(screen.getByText("현재 종가가 입력한 범위 안에 있는지 확인합니다. 지표선 값의 범위 비교는 아닙니다.")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("종가를 지표선과 비교"));
    expect(screen.queryByText("현재 종가가 입력한 범위 안에 있는지 확인합니다. 지표선 값의 범위 비교는 아닙니다.")).toBeNull();
  });

  it("keeps locked strategies read-only in both the UI and persistence service", async () => {
    const { strategy } = seedConditionStrategy();
    const strategyFile = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const lockedRecord = { ...JSON.parse(fs.readFileSync(strategyFile, "utf8")), locked: true };
    fs.writeFileSync(strategyFile, JSON.stringify(lockedRecord, null, 2));
    await renderBuilder(strategy.id);
    expect((screen.getByLabelText("전략 이름") as HTMLInputElement).disabled).toBe(true);
    expect(() => saveStrategy(strategy.id, { name: "forbidden" })).toThrow("잠긴 전략");
  });

  it("keeps the active Live strategy read-only while allowing a safe copy workflow", async () => {
    const { strategy } = seedConditionStrategy({ id: null });
    setLiveActiveStrategy(strategy.id);
    await renderBuilder(strategy.id);

    expect(screen.queryByTestId("strategy-active-live-readonly")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "저장 후 다음" })).toBeNull();
    expect((screen.getByLabelText("전략 이름") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("strategy-copy")).toBeTruthy();

    const persisted = getStrategyById(strategy.id)!;
    expect(persisted.liveActive).toBe(true);
    expect(persisted.definition?.entryConditions.long.children[0]?.id).toBe("long-leaf");
  });

  it("preserves strategy identity and ownership when conditions are saved", async () => {
    const { strategy } = seedConditionStrategy({ ownerUserId: "owner-stable" });
    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    await saveNoopFromCurrentStep("AND");
    const saved = getStrategyById(strategy.id)!;
    expect(saved.id).toBe(strategy.id);
    expect(saved.ownerUserId).toBe("owner-stable");
  });

  it("never renders a synthetic candle response as a real strategy preview", async () => {
    const { strategy } = seedConditionStrategy();
    await renderBuilder(strategy.id, "synthetic");
    fireEvent.click(screen.getByTestId("strategy-step-chip-5"));
    fireEvent.click(screen.getByRole("button", { name: "차트 미리보기" }));
    await waitFor(() =>
      expect(screen.queryByTestId("strategy-preview-data-unavailable")).not.toBeNull(),
    );
    expect(screen.queryByTestId("builder-preview-chart")).toBeNull();
  });

  it("rejects invalid definitions without changing the persisted definition", () => {
    const { strategy, definition } = seedConditionStrategy();
    const invalid = structuredClone(definition);
    (invalid.entryConditions.long.children[0] as LeafCondition).type = "not-a-condition" as never;
    expect(() => saveStrategy(strategy.id, { definition: invalid })).toThrow();
    expect(getStrategyById(strategy.id)?.definition?.entryConditions).toEqual(
      definition.entryConditions,
    );
  });

  it("rejects an invalid explicit indicator period without changing the persisted definition", () => {
    const { strategy, definition } = seedConditionStrategy();
    const invalid = structuredClone(definition);
    invalid.entryConditions.long.children = [{
      id: "invalid-ema-period",
      type: "ema",
      category: "indicator",
      enabled: true,
      parameters: { period: 0 },
      comparison: "above",
      value: 0,
      validationStatus: "ok",
    }];

    expect(() => saveStrategy(strategy.id, { definition: invalid })).toThrow();
    expect(getStrategyById(strategy.id)?.definition?.entryConditions).toEqual(
      definition.entryConditions,
    );
  });

  it("leaves unrelated safe-parameter strategies unchanged", () => {
    const safe = createStrategy({
      ownerUserId: "owner-safe",
      name: "Unrelated safe parameters",
      strategyType: "safe_params",
    });
    const before = structuredClone(getStrategyById(safe.id));
    seedConditionStrategy();
    expect(getStrategyById(safe.id)).toEqual(before);
  });

  it("round-trips and edits one canonical control for every Builder-editable condition type", async () => {
    // This is an isolated persistence/editor-coverage matrix: one independently
    // enumerated control per editable type, with complete seeded parameters
    // preserved on no-op saves. It is not an evaluator-semantic test suite.
    type MatrixRow = {
      type: LeafCondition["type"];
      category: LeafCondition["category"];
      parameters: LeafCondition["parameters"];
      comparison: LeafCondition["comparison"];
      value: LeafCondition["value"];
      label: string;
      edit: number | boolean | string;
      key: string;
      valueField?: boolean;
      keys?: string[];
      additionalControls?: Array<{
        label: string;
        key: string;
        edit: number | boolean;
        expectedDisabled?: boolean;
      }>;
    };
    const matrix: MatrixRow[] = [
      ...(["higher_high", "higher_low", "lower_high", "lower_low", "bullish_structure", "bearish_structure", "break_of_structure", "change_of_character"] as const).map((type) => ({
        type, category: "structure" as const,
        parameters: { pivot_lookback: 3, atr_period: 14, atr_threshold_mult: 0.5, confirmation_candles: 0, min_swing_distance_pct: 0.1, close_confirmation: true, wick_inclusion: false },
        comparison: "true" as const, value: true, label: "피벗 조회 봉", edit: 4, key: "pivot_lookback",
        additionalControls: [
          { label: "종가 돌파 확인", key: "close_confirmation", edit: false },
          { label: "꼬리 돌파 포함", key: "wick_inclusion", edit: true, expectedDisabled: true },
        ],
      })),
      ...(["bullish_order_block", "bearish_order_block"] as const).map((type) => ({
        type, category: "order_block" as const,
        parameters: { body_only: false, mitigation_pct: 50, atr_period: 14, min_impulse_atr_mult: 1, min_impulse_pct: 0.2, min_volume_mult: 1, max_age_bars: 50, invalidate_on_close_beyond: true, first_touch_only: true, retest_allowed: false, entry_inside_block: true },
        comparison: "true" as const, value: true, label: "구간 채움 비율(%)", edit: 55, key: "mitigation_pct",
      })),
      ...(["bullish_fvg", "bearish_fvg"] as const).map((type) => ({
        type, category: "fvg" as const,
        parameters: { atr_period: 14, min_gap_abs: 0, min_gap_pct: 0.05, atr_relative_mult: 0.25, partial_fill_pct: 1, max_age_bars: 50, first_touch_only: false, entry_inside_gap: true, full_fill_invalidates: true, invalidate_on_close_through: true },
        comparison: "true" as const, value: true, label: "최소 갭 절대값 (가격 단위)", edit: 0.1, key: "min_gap_abs",
      })),
      ...(["support_trend_line", "resistance_trend_line", "ascending_trend_line", "descending_trend_line"] as const).map((type) => ({
        type, category: "trend_line" as const,
        parameters: { min_pivot_count: 2, min_touch_count: 2, slope_min: 0, slope_max: 1, tolerance_pct: 0.3, breakout_by_close: true, breakout_by_wick: false, confirmation_candles: 0, retest_required: false, max_age_bars: 100 },
        comparison: "true" as const, value: true, label: "최소 접촉 수", edit: 3, key: "min_touch_count",
      })),
      ...(["support_zone", "resistance_zone"] as const).map((type) => ({
        type, category: "support_resistance" as const,
        parameters: { lookback: 40, min_touches: 2, tolerance_pct: 0.25, zone_width_pct: 0.3, volume_confirmation: false, breakout_confirmation: false, max_age_bars: 120 },
        comparison: "true" as const, value: true, label: "조회 구간(봉)", edit: 41, key: "lookback",
      })),
      ...(["previous_high", "previous_low"] as const).map((type) => ({
        type, category: "support_resistance" as const,
        parameters: { lookback: 40, tolerance_pct: 0.25, max_age_bars: 120 },
        comparison: "true" as const, value: true, label: "허용 오차(%)", edit: 0.35, key: "tolerance_pct",
        additionalControls: [{ label: "최대 유효 봉", key: "max_age_bars", edit: 121 }],
      })),
      { type: "repeated_touch_zone", category: "support_resistance", parameters: { lookback: 40, min_touches: 2, tolerance_pct: 0.25, zone_width_pct: 0.3, max_age_bars: 120, volume_confirmation: false, breakout_confirmation: false }, comparison: "true", value: true, label: "최소 접촉 수", edit: 3, key: "min_touches" },
      { type: "sr_flip", category: "support_resistance", parameters: { lookback: 40, tolerance_pct: 0.25, zone_width_pct: 0.3, max_age_bars: 120, volume_confirmation: false }, comparison: "true", value: true, label: "허용 오차(%)", edit: 0.35, key: "tolerance_pct" },
      ...(["demand_zone", "supply_zone"] as const).map((type) => ({
        type, category: "supply_demand" as const,
        parameters: { atr_period: 14, lookback: 40, base_candle_count: 2, max_base_range_atr_mult: 1, min_departure_atr_mult: 1, min_departure_pct: 0.3, zone_body_only: false, max_age_bars: 40, first_touch_only: true, require_rejection_close: false, invalidate_on_close_beyond: true },
        comparison: "true" as const, value: true, label: "기준 캔들 수", edit: 3, key: "base_candle_count",
      })),
      { type: "drawn_price_zone", category: "visual_pattern", parameters: { anchor_offset_bars: 1, low_close_ratio: 0.99, high_close_ratio: 1.01, match_tolerance_pct: 0, authored_zone_kind: "custom_zone", side: "long", trigger: "touch", invalidate_on_close_beyond: true, first_touch_only: false }, comparison: "true", value: true, label: "구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치", edit: 0.1, key: "match_tolerance_pct" },
      { type: "drawn_price_level", category: "visual_pattern", parameters: { anchor_offset_bars: 1, level_close_ratio: 1, touch_tolerance_pct: 0, trigger: "touch" }, comparison: "true", value: true, label: "선 접촉 허용 오차(기준 종가 대비 %) — ‘닿음’ 신호에만 적용", edit: 0.1, key: "touch_tolerance_pct" },
      { type: "drawn_price_trendline", category: "visual_pattern", parameters: { start_offset_bars: 3, end_offset_bars: 1, start_close_ratio: 1, end_close_ratio: 1, tolerance_pct: 0.3, side: "support", trigger: "touch" }, comparison: "true", value: true, label: "선 접촉 허용 오차(%)", edit: 0.4, key: "tolerance_pct" },
      { type: "sma", category: "indicator", parameters: { period: 14, compare_to_price: true }, comparison: "below", value: 0, label: "기간", edit: 15, key: "period" },
      { type: "ema", category: "indicator", parameters: { period: 14, compare_to_price: true }, comparison: "below", value: 0, label: "기간", edit: 15, key: "period" },
      { type: "vwap", category: "indicator", parameters: { compare_to_price: true }, comparison: "below", value: 0, label: "종가를 지표선과 비교", edit: false, key: "compare_to_price" },
      { type: "rsi", category: "indicator", parameters: { period: 14 }, comparison: "below", value: 70, label: "기간", edit: 15, key: "period" },
      { type: "atr", category: "indicator", parameters: { period: 14 }, comparison: "below", value: 0, label: "기간", edit: 15, key: "period" },
      { type: "volume", category: "indicator", parameters: { period: 20 }, comparison: "below", value: 0, label: "기준값", edit: 21, key: "value", valueField: true },
      { type: "roc", category: "indicator", parameters: { period: 14 }, comparison: "above", value: 0, label: "ROC 계산 기간", edit: 15, key: "period" },
      { type: "min_quote_volume", category: "filter", parameters: {}, comparison: "true", value: 100, label: "최소 거래대금", edit: 101, key: "value", valueField: true },
      { type: "quote_volume_rank", category: "filter", parameters: { max_rank: 12 }, comparison: "true", value: null, label: "최대 거래대금 순위", edit: 9, key: "value", valueField: true },
      { type: "min_volatility", category: "filter", parameters: { min: 1.5, atr_period: 14 }, comparison: "true", value: null, label: "최소 변동성(%)", edit: 1.6, key: "value", valueField: true,
        additionalControls: [{ label: "ATR 계산 기간", key: "atr_period", edit: 15 }] },
      { type: "max_volatility", category: "filter", parameters: { max: 35, atr_period: 14 }, comparison: "true", value: null, label: "최대 변동성(%)", edit: 36, key: "value", valueField: true,
        additionalControls: [{ label: "ATR 계산 기간", key: "atr_period", edit: 15 }] },
      { type: "spread_limit", category: "filter", parameters: { max: 0.25 }, comparison: "true", value: null, label: "최대 스프레드(%)", edit: 0.3, key: "value", valueField: true },
      { type: "cost_guard", category: "filter", parameters: { cost_guard_k: 2.5 }, comparison: "true", value: null, label: "비용 대비 기대수익 배수", edit: 3, key: "value", valueField: true },
      { type: "candle_body_ratio", category: "indicator", parameters: { offset_bars: 0, direction: "any", max_upper_wick_ratio: 1, max_lower_wick_ratio: 1, relative_size_reference_offset_bars: 0 }, comparison: "above", value: 0.5, label: "최대 윗꼬리 비율", edit: 0.9, key: "max_upper_wick_ratio" },
      { type: "breakout_volume_multiplier", category: "filter", parameters: { mult: 2.25, lookback_bars: 20 }, comparison: "true", value: null, label: "평균 대비 거래량 배수", edit: 2.5, key: "value", valueField: true,
        additionalControls: [{ label: "평균 계산 봉 수", key: "lookback_bars", edit: 21 }] },
    ].map((row, index) => ({
      ...row,
      parameters: { ...row.parameters, legacy_extension: `preserve-${index}` },
      id: `semantic-matrix-${row.type}`,
      description: `semantic-${row.type}`,
    }));

    const expectedTypes = new Set(matrix.map((row) => row.type));
    expect(expectedTypes.size).toBe(42);
    const long = group("matrix-long-root", "AND", [
      group("matrix-long-a", "AND", matrix.slice(0, 21) as unknown as ConditionNode[]),
      group("matrix-long-b", "OR", matrix.slice(21) as unknown as ConditionNode[]),
    ]);
    const { strategy } = seedConditionStrategy({ long });
    const before = structuredClone(getStrategyById(strategy.id)?.definition) as CanonicalStrategyDefinition;

    await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const initialSettingsById = new Map(
      Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="condition-settings-"]'))
        .map((settings) => [settings.dataset.testid?.slice("condition-settings-".length) ?? "", settings]),
    );
    for (const row of matrix) {
      const settings = initialSettingsById.get(row.id);
      expect(settings, `settings for ${row.type}`).toBeTruthy();
      const rowSettings = settings!;
      if (row.type === "volume") {
        expect(within(rowSettings).queryByLabelText("기간")).toBeNull();
      }
      const control = within(rowSettings).getByLabelText(row.label) as HTMLInputElement | HTMLSelectElement;
      expect(control.disabled, `${row.type} ${row.label}`).toBe(false);
      if (["sma", "ema", "rsi", "atr"].includes(row.type) && row.key === "period") {
        expect(control.getAttribute("min")).toBe("1");
        expect(control.getAttribute("step")).toBe("1");
      }
      if (!row.valueField) {
        const value = row.parameters[row.key];
        if (control instanceof HTMLInputElement && control.type === "checkbox") {
          expect(control.checked, `${row.type} ${row.key}`).toBe(value);
        } else {
          expect(control.value, `${row.type} ${row.key}`).toBe(String(value));
        }
      }
      for (const additional of row.additionalControls ?? []) {
        const control = within(rowSettings).getByLabelText(additional.label) as HTMLInputElement;
        expect(control.disabled, `${row.type} ${additional.key}`).toBe(additional.expectedDisabled ?? false);
        if (control.type === "checkbox") {
          expect(control.checked, `${row.type} ${additional.key}`).toBe(row.parameters[additional.key]);
        } else {
          expect(control.value, `${row.type} ${additional.key}`).toBe(String(row.parameters[additional.key]));
        }
      }
    }

    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    await saveAfterRevertingName();
    const afterNoOp = getStrategyById(strategy.id)?.definition;
    const { updatedAt: _beforeUpdatedAt, ...beforeBehavior } = before;
    const { updatedAt: _noOpUpdatedAt, ...afterNoOpBehavior } = afterNoOp!;
    expect(afterNoOpBehavior).toEqual(beforeBehavior);

    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));
    const editSettingsById = new Map(
      Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="condition-settings-"]'))
        .map((settings) => [settings.dataset.testid?.slice("condition-settings-".length) ?? "", settings]),
    );
    act(() => {
      for (const row of matrix) {
        const settings = editSettingsById.get(row.id)!;
        const control = settings.querySelector<HTMLInputElement | HTMLSelectElement>(
          `#condition-${row.id}-${row.valueField ? "value" : row.key}`,
        )!;
        if (typeof row.edit === "boolean") {
          fireEvent.click(control);
        } else {
          fireEvent.change(control, { target: { value: String(row.edit) } });
        }
        for (const additional of row.additionalControls ?? []) {
          if (additional.key === "wick_inclusion") continue;
          const control = settings.querySelector<HTMLInputElement | HTMLSelectElement>(
            `#condition-${row.id}-${additional.key}`,
          )!;
          if (typeof additional.edit === "boolean") {
            fireEvent.click(control);
          } else {
            fireEvent.change(control, { target: { value: String(additional.edit) } });
          }
        }
      }
    });
    act(() => {
      for (const row of matrix) {
        const additional = row.additionalControls?.find((control) => control.key === "wick_inclusion");
        if (!additional) continue;
        const settings = editSettingsById.get(row.id)!;
        const control = settings.querySelector<HTMLInputElement | HTMLSelectElement>(
          `#condition-${row.id}-${additional.key}`,
        )!;
        if (typeof additional.edit === "boolean") {
          fireEvent.click(control);
        } else {
          fireEvent.change(control, { target: { value: String(additional.edit) } });
        }
      }
    });
    const saveButton = screen.getByTestId("strategy-save");
    expect(saveButton.textContent).toBe("저장 후 다음");
    fireEvent.click(saveButton);
    await waitFor(() => expect(screen.queryByText("저장되었습니다.")).not.toBeNull());

    const savedDefinition = getStrategyById(strategy.id)?.definition;
    expect(savedDefinition).toBeTruthy();
    expect(validateCanonicalDefinition(savedDefinition!).ok).toBe(true);
    const savedRows = savedDefinition!.entryConditions.long.children
      .flatMap((node) => node.type === "group" ? node.children : [node]) as LeafCondition[];
    for (const [index, row] of matrix.entries()) {
      const saved = savedRows.find((condition) => condition.id === row.id);
      expect(saved, row.type).toBeTruthy();
      if (row.valueField) {
        expect(saved?.value, `${row.type} effective value`).toBe(row.edit);
        expect(saved?.parameters).toEqual({
          ...row.parameters,
          ...Object.fromEntries((row.additionalControls ?? []).map((control) => [control.key, control.edit])),
        });
      } else {
        expect(saved?.parameters[row.key], `${row.type} ${row.key}`).toBe(row.edit);
        expect(saved?.parameters.legacy_extension).toBe(`preserve-${index}`);
      }
      for (const additional of row.additionalControls ?? []) {
        expect(saved?.parameters[additional.key], `${row.type} ${additional.key}`).toBe(additional.edit);
      }
    }
    expect(savedRows).toHaveLength(42);
  }, 30_000);

  it("keeps an unsupported nested legacy condition tree read-only and unchanged", async () => {
    const unsupported = {
      id: "legacy-future-condition",
      type: "future_detector_v3",
      category: "visual_pattern",
      enabled: true,
      parameters: { opaque: "must-survive", threshold: 7 },
      comparison: "true",
      value: true,
      validationStatus: "unknown",
    } as unknown as LeafCondition;
    const { strategy } = seedConditionStrategy();
    const strategyPath = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      definition: CanonicalStrategyDefinition;
    };
    stored.definition.entryConditions.long = group("legacy-readonly-root", "AND", [
      group("legacy-readonly-child", "OR", [unsupported]),
    ]);
    fs.writeFileSync(strategyPath, JSON.stringify(stored, null, 2), "utf8");
    const before = structuredClone(getStrategyById(strategy.id)?.definition);
    const fetchMock = await renderBuilder(strategy.id);
    fireEvent.click(screen.getByTestId("strategy-step-chip-1"));

    expect(screen.getByTestId("strategy-condition-definition-readonly").textContent).toMatch(
      /현재 편집기에서 완전히 표현할 수 없는 조건.*원본 조건과 실행 의미를 보존하기 위해/,
    );
    expect(screen.queryByTestId("strategy-save")).toBeNull();
    fireEvent.click(screen.getByTestId("strategy-step-chip-0"));
    fireEvent.change(screen.getByLabelText("전략 이름"), { target: { value: "Must not save" } });
    expect(screen.queryByRole("button", { name: "저장 후 다음" })).toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(getStrategyById(strategy.id)?.definition).toEqual(before);
  });
});
