import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getPaperMonitoringAlertHistory,
  recordPaperMonitoringTransition,
} from "@/src/lib/rextora/paper/paperMonitoringAlertStore";

let root: string;
let priorSessionsDir: string | undefined;

afterEach(() => {
  if (priorSessionsDir === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
  else process.env.REXTORA_PAPER_SESSIONS_DIR = priorSessionsDir;
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function setupStore() {
  priorSessionsDir = process.env.REXTORA_PAPER_SESSIONS_DIR;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-monitor-alerts-"));
  process.env.REXTORA_PAPER_SESSIONS_DIR = root;
}

const session = {
  id: "paper-session-1",
  ownerUserId: "owner-a",
  strategyId: "strategy-1",
  strategyHash: "strategy-hash-1",
  backtestRunId: "bt_1",
};

function status(alert: boolean | null, difference = 7) {
  return {
    id: session.id,
    status: "active",
    exchangeCalled: false as const,
    realizedMaxDrawdownPct: 8 + difference,
    drawdownComparison: {
      baselineStatus: "verified" as const,
      backtestMddPct: 8,
      differencePercentagePoints: difference,
      alertThresholdPercentagePoints: 5,
      alert,
    },
  };
}

describe("persisted Paper monitoring alert transitions", () => {
  it("records a warning once, retains it on duplicate scans, and records resolution", () => {
    setupStore();
    const input = { session, snapshot: status(true), now: "2026-10-20T00:00:00.000Z" };

    expect(recordPaperMonitoringTransition(input)).toBe("triggered");
    expect(recordPaperMonitoringTransition({ ...input, now: "2026-10-20T00:00:08.000Z" }))
      .toBe("unchanged");
    const history = getPaperMonitoringAlertHistory(session);
    expect(history).toMatchObject([
      {
        transition: "triggered",
        differencePercentagePoints: 7,
        thresholdPercentagePoints: 5,
      },
    ]);
    expect(JSON.stringify(history)).not.toContain("owner-a");
    expect(JSON.stringify(history)).not.toContain(session.strategyHash);
    expect(JSON.stringify(history)).not.toContain(session.backtestRunId);

    expect(recordPaperMonitoringTransition({
      ...input,
      snapshot: status(false, 4),
      now: "2026-10-20T00:01:00.000Z",
    })).toBe("resolved");
    expect(getPaperMonitoringAlertHistory(session).map((event) => event.transition))
      .toEqual(["resolved", "triggered"]);
  });

  it("does not emit a false resolution/retrigger when the threshold changes but the alert stays active", () => {
    setupStore();
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: status(true, 7),
      now: "2026-10-20T00:00:00.000Z",
    })).toBe("triggered");

    const changedThreshold = status(true, 7);
    changedThreshold.drawdownComparison!.alertThresholdPercentagePoints = 6;
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: changedThreshold,
      now: "2026-10-20T00:01:00.000Z",
    })).toBe("unchanged");
    expect(getPaperMonitoringAlertHistory(session)).toMatchObject([{
      transition: "triggered",
      thresholdPercentagePoints: 5,
    }]);

    const resolvedSnapshot = status(false, 4);
    resolvedSnapshot.drawdownComparison!.alertThresholdPercentagePoints = 6;
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: resolvedSnapshot,
      now: "2026-10-20T00:02:00.000Z",
    })).toBe("resolved");
    expect(getPaperMonitoringAlertHistory(session).map((event) => event.transition))
      .toEqual(["resolved", "triggered"]);
    expect(getPaperMonitoringAlertHistory(session)[0]).toMatchObject({
      thresholdPercentagePoints: 6,
      differencePercentagePoints: 4,
    });
  });

  it("keeps histories owner-scoped even if a session ID is reused", () => {
    setupStore();
    recordPaperMonitoringTransition({ session, snapshot: status(true) });
    expect(getPaperMonitoringAlertHistory({ ...session, ownerUserId: "owner-b" })).toEqual([]);
    expect(getPaperMonitoringAlertHistory(session)).toHaveLength(1);
  });

  it("validates persisted events and returns only allowlisted customer fields", () => {
    setupStore();
    recordPaperMonitoringTransition({ session, snapshot: status(true) });
    const ledgerFile = path.join(root, "monitoring-alerts", fs.readdirSync(path.join(root, "monitoring-alerts"))[0]);
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) as { events: Array<Record<string, unknown>> };
    ledger.events[0].internalOwner = "do-not-expose";
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));

    const history = getPaperMonitoringAlertHistory(session);
    expect(Object.keys(history[0]).sort()).toEqual([
      "backtestMddPercentage",
      "differencePercentagePoints",
      "id",
      "occurredAt",
      "paperMddPercentage",
      "source",
      "thresholdPercentagePoints",
      "transition",
      "type",
    ]);
    expect(JSON.stringify(history)).not.toContain("do-not-expose");
  });

  it("refuses to append a transition to a ledger containing a malformed prior event", () => {
    setupStore();
    recordPaperMonitoringTransition({ session, snapshot: status(true) });
    const alertDirectory = path.join(root, "monitoring-alerts");
    const ledgerFile = path.join(alertDirectory, fs.readdirSync(alertDirectory)[0]!);
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) as {
      events: Array<Record<string, unknown>>;
    };
    ledger.events[0]!.transition = "unknown";
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger), "utf8");
    const before = fs.readFileSync(ledgerFile, "utf8");

    expect(() => recordPaperMonitoringTransition({
      session,
      snapshot: status(false, 4),
    })).toThrow("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
    expect(fs.readFileSync(ledgerFile, "utf8")).toBe(before);
  });

  it("does not create or clear alerts from unavailable, unlinked, or inactive evidence", () => {
    setupStore();
    const input = { session, snapshot: status(true) };
    recordPaperMonitoringTransition(input);
    expect(recordPaperMonitoringTransition({
      ...input,
      snapshot: { ...status(null), status: "active" },
    })).toBe("unchanged");
    expect(recordPaperMonitoringTransition({
      ...input,
      snapshot: {
        ...status(false),
        status: "paused",
        drawdownComparison: { ...status(false).drawdownComparison, baselineStatus: "not_linked" as const },
      },
    })).toBe("unchanged");
    expect(getPaperMonitoringAlertHistory(session)).toHaveLength(1);
  });

  it("preserves historical trigger state through pause, stop, and resume without duplicate events", () => {
    setupStore();
    const active = { session, snapshot: status(true), now: "2026-10-20T00:00:00.000Z" };
    expect(recordPaperMonitoringTransition(active)).toBe("triggered");

    for (const inactiveStatus of ["paused", "stopped"]) {
      expect(recordPaperMonitoringTransition({
        ...active,
        snapshot: { ...status(false, 2), status: inactiveStatus },
      })).toBe("unchanged");
      expect(getPaperMonitoringAlertHistory(session).map((event) => event.transition))
        .toEqual(["triggered"]);
    }

    expect(recordPaperMonitoringTransition({
      ...active,
      now: "2026-10-20T00:05:00.000Z",
    })).toBe("unchanged");
    expect(getPaperMonitoringAlertHistory(session)).toHaveLength(1);
  });

  it("does not record an alert if Paper identity or simulated-only invariant mismatches", () => {
    setupStore();
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: { ...status(true), id: "another-session" },
    })).toBe("unchanged");
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: { ...status(true), exchangeCalled: true },
    })).toBe("unchanged");
    expect(getPaperMonitoringAlertHistory(session)).toEqual([]);
  });

  it("does not persist a drawdown alert whose difference or threshold decision contradicts its MDD values", () => {
    setupStore();
    const valid = status(true);
    expect(recordPaperMonitoringTransition({ session, snapshot: valid })).toBe("triggered");

    expect(recordPaperMonitoringTransition({
      session,
      snapshot: {
        ...valid,
        drawdownComparison: {
          ...valid.drawdownComparison,
          differencePercentagePoints: 6,
        },
      },
    })).toBe("unchanged");
    expect(recordPaperMonitoringTransition({
      session,
      snapshot: {
        ...valid,
        drawdownComparison: {
          ...valid.drawdownComparison,
          alert: false,
        },
      },
    })).toBe("unchanged");
    expect(getPaperMonitoringAlertHistory(session)).toMatchObject([
      { transition: "triggered", differencePercentagePoints: 7 },
    ]);
  });
});
