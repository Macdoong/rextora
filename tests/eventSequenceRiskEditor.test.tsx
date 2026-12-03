/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultDefinition } from "@/src/lib/rextora/strategy/definition/validator";
import { buildOrderBlockLongSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";
import { EventSequenceRiskEditor } from "@/components/rextora/strategy/builder/EventSequenceRiskEditor";

afterEach(cleanup);

function fixture() {
  const definition = defaultDefinition({
    strategyId: "risk_editor_ui",
    strategyName: "Risk editor UI",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.eventSequence = buildOrderBlockLongSequence({
    direction: "long",
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
  });
  return definition;
}

describe("EventSequenceRiskEditor UI", () => {
  it("sends a validated risk edit while keeping the event sequence intact", async () => {
    const definition = fixture();
    const onSave = vi.fn(async () => true);
    render(<EventSequenceRiskEditor definition={definition} disabled={false} onSave={onSave} />);

    fireEvent.change(screen.getByLabelText("시퀀스 손절 ATR 배수"), { target: { value: "1.8" } });
    fireEvent.click(screen.getByTestId("event-sequence-risk-save"));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const savedDefinition = onSave.mock.calls[0]?.[0];
    expect(savedDefinition?.eventSequence?.steps.find((step) => step.kind === "stop_loss")?.params.atrMult).toBe(1.8);
    expect(savedDefinition?.eventSequence?.steps.find((step) => step.kind === "take_profit")?.params.atrMult).toBe(2.5);
    expect(savedDefinition?.risk.stopLossAtrMult).toBe(1.8);
  });

  it("disables all edits for locked or active Live strategies", () => {
    render(<EventSequenceRiskEditor definition={fixture()} disabled onSave={vi.fn(async () => true)} />);
    expect((screen.getByLabelText("시퀀스 손절 ATR 배수") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("시퀀스 익절 ATR 배수") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("시퀀스 최대 보유 봉") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("event-sequence-risk-save") as HTMLButtonElement).disabled).toBe(true);
  });
});
