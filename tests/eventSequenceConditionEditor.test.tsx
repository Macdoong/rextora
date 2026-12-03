/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventSequenceConditionEditor } from "@/components/rextora/strategy/builder/EventSequenceConditionEditor";
import { buildFvgSequence, buildOrderBlockLongSequence, buildSupplyDemandSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";
import { defaultDefinition } from "@/src/lib/rextora/strategy/definition/validator";

afterEach(cleanup);

function fixture() {
  const definition = defaultDefinition({
    strategyId: "sequence-condition-editor",
    strategyName: "Sequence condition editor",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const sequence = buildOrderBlockLongSequence({
    direction: "long",
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
  });
  sequence.steps[0]!.params.requireStructureBreak = true;
  sequence.steps[0]!.params.structureBreakLookback = 20;
  sequence.steps[0]!.params.futureDetectionMode = "conservative";
  sequence.steps[0]!.params.futureObject = { feature: "retain" } as never;
  sequence.combination = {
    version: 1,
    templateId: "multi-pattern-v1",
    operator: "and",
    failurePolicy: "any",
    invalidationMode: "any",
    blocks: [
      {
        id: "ob-entry",
        family: "order_block",
        role: "entry_zone",
        order: 0,
        required: true,
        weight: 1,
        priority: 0,
        params: { lookback: 40, futureBlockParam: "keep" },
      },
      {
        id: "fvg-confirm",
        family: "fvg",
        role: "confirmation",
        order: 1,
        required: false,
        weight: 0.5,
        priority: 1,
        params: { minGapPct: 0.2 },
      },
    ],
  };
  definition.eventSequence = sequence;
  return definition;
}

describe("EventSequenceConditionEditor", () => {
  it("edits the canonical Supply/Demand kind with a constrained customer-facing control", async () => {
    const definition = fixture();
    const supplyDemand = buildSupplyDemandSequence({
      penetrationPct: 0.5,
      stopAtrMult: 1.5,
      tpAtrMult: 2.5,
      maxHoldBars: 80,
      zoneLookback: 20,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 1,
      minDepartureAtrMult: 1,
      minDeparturePct: 0.5,
      zoneBodyOnly: false,
      firstTouchOnly: true,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: true,
      direction: "short",
    });
    definition.eventSequence = supplyDemand;
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    const kind = screen.getByLabelText("시퀀스 1단계 · 구간 유형") as HTMLSelectElement;
    expect(kind.value).toBe("supply");
    fireEvent.change(kind, { target: { value: "demand" } });
    fireEvent.click(screen.getByTestId("event-sequence-save"));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0].eventSequence?.steps[0]?.params.kind).toBe("demand");
  });

  it("preserves an unsupported persisted Supply/Demand kind visibly and blocks save", () => {
    const definition = fixture();
    definition.eventSequence = buildSupplyDemandSequence({
      penetrationPct: 0.5,
      stopAtrMult: 1.5,
      tpAtrMult: 2.5,
      maxHoldBars: 80,
      zoneLookback: 20,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 1,
      minDepartureAtrMult: 1,
      minDeparturePct: 0.5,
      zoneBodyOnly: false,
      firstTouchOnly: true,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: true,
    });
    definition.eventSequence.steps[0]!.params.kind = "future-kind";
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    const kind = screen.getByLabelText("시퀀스 1단계 · 구간 유형") as HTMLSelectElement;
    expect(kind.value).toBe("future-kind");
    expect(kind.textContent).toContain("지원되지 않는 기존 값");
    expect((screen.getByTestId("event-sequence-save") as HTMLButtonElement).disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("uses the constrained Supply/Demand kind control for combination blocks too", async () => {
    const definition = fixture();
    const block = definition.eventSequence!.combination!.blocks[0]!;
    block.family = "supply_demand";
    block.params = { kind: "demand" };
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    const kind = screen.getByLabelText("패턴 블록 1 · 구간 유형") as HTMLSelectElement;
    expect(kind.value).toBe("demand");
    fireEvent.change(kind, { target: { value: "supply" } });
    fireEvent.click(screen.getByTestId("event-sequence-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0].eventSequence?.combination?.blocks[0]?.params.kind).toBe("supply");
  });

  it("renders and persists the explicit FVG full-fill invalidation control", async () => {
    const definition = fixture();
    definition.eventSequence = buildFvgSequence({
      penetrationPct: 0.5,
      stopAtrMult: 1.5,
      tpAtrMult: 2.5,
      maxHoldBars: 80,
      zoneLookback: 20,
      atrRelativeMult: 0.25,
      minGapPct: 0.2,
      fullFillInvalidates: false,
    });
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    const fullFillInvalidates = screen.getByLabelText(
      "시퀀스 1단계 · 완전 채움 시 무효화",
    ) as HTMLInputElement;
    expect(fullFillInvalidates.type).toBe("checkbox");
    expect(fullFillInvalidates.checked).toBe(false);

    fireEvent.click(fullFillInvalidates);
    expect(fullFillInvalidates.checked).toBe(true);
    fireEvent.click(screen.getByTestId("event-sequence-save"));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0].eventSequence?.steps[0]).toMatchObject({
      patternFamily: "fvg",
      params: { fullFillInvalidates: true, minGapPct: 0.2 },
    });
  });

  it("edits direction, explicit step params, combination semantics and order without dropping unknown values", async () => {
    const definition = fixture();
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    fireEvent.change(screen.getByLabelText("이벤트 시퀀스 적용 방향"), { target: { value: "both" } });
    fireEvent.change(screen.getByLabelText("시퀀스 1단계 · 조회 기간(봉)"), { target: { value: "55" } });
    fireEvent.change(screen.getByLabelText("시퀀스 1단계 · 구조 조회 기간(봉)"), { target: { value: "8" } });
    fireEvent.change(screen.getByLabelText("패턴 조합 방식"), { target: { value: "sequence" } });
    fireEvent.change(screen.getByLabelText("패턴 블록 1 순서"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("패턴 블록 2 순서"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("패턴 조합 실패 정책"), { target: { value: "majority" } });
    fireEvent.click(screen.getByTestId("event-sequence-save"));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved?.eventSequence?.direction).toBe("both");
    expect(saved?.eventSequence?.steps[0]?.params).toMatchObject({
      lookback: 55,
      requireStructureBreak: true,
      structureBreakLookback: 8,
      futureDetectionMode: "conservative",
      futureObject: { feature: "retain" },
    });
    expect(saved?.eventSequence?.combination).toMatchObject({
      operator: "sequence",
      failurePolicy: "majority",
      invalidationMode: "majority",
      blocks: [
        { id: "ob-entry", family: "order_block", role: "entry_zone", order: 1, params: { futureBlockParam: "keep" } },
        { id: "fvg-confirm", family: "fvg", role: "confirmation", order: 0 },
      ],
    });
    expect(saved?.entryConditions).toEqual(definition.entryConditions);
    expect(saved?.risk).toEqual(definition.risk);
  });

  it("requires explicit synchronization when the compatibility failure-policy alias differs", () => {
    const definition = fixture();
    definition.eventSequence!.combination!.failurePolicy = "all";
    definition.eventSequence!.combination!.invalidationMode = "any";
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    expect(screen.getByTestId("event-sequence-save").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByTestId("event-sequence-sync-failure-policy"));
    expect(screen.getByTestId("event-sequence-save").hasAttribute("disabled")).toBe(false);
  });

  it("shows unsupported persisted sequence values instead of displaying a supported default", () => {
    const definition = fixture();
    definition.eventSequence!.direction = "unknown_direction" as never;
    definition.eventSequence!.combination!.operator = "future_operator" as never;
    definition.eventSequence!.combination!.failurePolicy = "future_policy" as never;
    definition.eventSequence!.combination!.invalidationMode = "future_policy" as never;
    const onSave = vi.fn(async () => true);
    render(<EventSequenceConditionEditor definition={definition} disabled={false} onSave={onSave} />);

    expect((screen.getByLabelText("이벤트 시퀀스 적용 방향") as HTMLSelectElement).value)
      .toBe("unknown_direction");
    expect((screen.getByLabelText("패턴 조합 방식") as HTMLSelectElement).value)
      .toBe("future_operator");
    expect((screen.getByLabelText("패턴 조합 실패 정책") as HTMLSelectElement).value)
      .toBe("future_policy");
    expect((screen.getByTestId("event-sequence-save") as HTMLButtonElement).disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("rejects invalid weighted thresholds and disables editing for protected strategies", () => {
    const weighted = fixture();
    weighted.eventSequence!.combination!.operator = "weighted_score";
    weighted.eventSequence!.combination!.weightedThreshold = 10;
    const onSave = vi.fn(async () => true);
    const view = render(<EventSequenceConditionEditor definition={weighted} disabled={false} onSave={onSave} />);
    expect(screen.getByTestId("event-sequence-validation-errors").textContent).toContain("weighted_score");
    expect((screen.getByTestId("event-sequence-save") as HTMLButtonElement).disabled).toBe(true);
    view.unmount();

    const ordered = fixture();
    ordered.eventSequence!.combination!.operator = "sequence";
    render(<EventSequenceConditionEditor definition={ordered} disabled={false} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("패턴 블록 1 순서"), { target: { value: "" } });
    expect((screen.getByLabelText("패턴 블록 1 순서") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("event-sequence-save") as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    render(<EventSequenceConditionEditor definition={fixture()} disabled onSave={onSave} />);
    expect((screen.getByLabelText("이벤트 시퀀스 적용 방향") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByTestId("event-sequence-save") as HTMLButtonElement).disabled).toBe(true);
  });
});
