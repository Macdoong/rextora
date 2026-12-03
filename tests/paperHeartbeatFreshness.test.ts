import { describe, expect, it } from "vitest";
import { classifyPaperHeartbeatFreshness } from "../src/lib/rextora/paper/paperHeartbeatFreshness";
import { paperMonitoringFactsFromTool } from "../src/lib/rextora/agent/paperMonitoringFacts";

describe("Paper executor heartbeat freshness", () => {
  const nowMs = Date.parse("2026-10-15T00:00:00.000Z");

  it("allows three configured scan periods before reporting an advisory delay", () => {
    expect(classifyPaperHeartbeatFreshness({
      heartbeatAt: new Date(nowMs - 45_000).toISOString(),
      expectedIntervalMs: 15_000,
      nowMs,
    })).toMatchObject({ state: "fresh", ageMs: 45_000, delayedAfterMs: 45_000 });
    expect(classifyPaperHeartbeatFreshness({
      heartbeatAt: new Date(nowMs - 45_001).toISOString(),
      expectedIntervalMs: 15_000,
      nowMs,
    })).toMatchObject({ state: "delayed", ageMs: 45_001 });
  });

  it("does not invent an executor state when heartbeat evidence is absent or invalid", () => {
    expect(classifyPaperHeartbeatFreshness({
      heartbeatAt: null,
      expectedIntervalMs: 15_000,
      nowMs,
    }).state).toBe("missing");
    expect(classifyPaperHeartbeatFreshness({
      heartbeatAt: "not-a-date",
      expectedIntervalMs: 15_000,
      nowMs,
    }).state).toBe("invalid");
    expect(classifyPaperHeartbeatFreshness({
      heartbeatAt: new Date(nowMs + 1).toISOString(),
      expectedIntervalMs: 15_000,
      nowMs,
    }).state).toBe("invalid");
  });

  it("surfaces delayed confirmation as a warning without claiming the executor stopped", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          unrealizedPnlAvailable: false,
          realizedDrawdown: { available: false },
          heartbeatAt: "2026-10-14T23:59:00.000Z",
          heartbeatFreshness: {
            state: "delayed",
            ageMs: 60_000,
            expectedIntervalMs: 15_000,
            delayedAfterMs: 45_000,
          },
        },
      },
    });
    const status = facts.find((item) => item.labelKo === "Paper 실행 확인 상태")?.value;
    expect(status).toContain("확인 지연");
    expect(status).toContain("운영 상태 확인이 필요");
    expect(status).not.toContain("중단되었습니다");
  });

  it("does not report delayed executor confirmation for a paused session", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "paused",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          unrealizedPnlAvailable: false,
          realizedDrawdown: { available: false },
          heartbeatFreshness: {
            state: "delayed",
            ageMs: 60_000,
            expectedIntervalMs: 15_000,
            delayedAfterMs: 45_000,
          },
        },
      },
    });
    expect(facts.some((item) => item.labelKo === "Paper 실행 확인 상태")).toBe(false);
  });
});
