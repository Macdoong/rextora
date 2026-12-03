import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { paperSessionsRootDefault } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { writeAtomicJsonFile } from "../storage/atomicJsonWrite";
import {
  withPaperSessionStoreWriteLock,
  type PaperSessionStoreOptions,
} from "./paperSessionStore";

export type PaperMonitoringAlertTransition = "triggered" | "resolved";

export interface PaperMonitoringAlertEvent {
  id: string;
  type: "drawdown_deviation";
  transition: PaperMonitoringAlertTransition;
  occurredAt: string;
  differencePercentagePoints: number;
  thresholdPercentagePoints: number;
  paperMddPercentage: number;
  backtestMddPercentage: number;
  source: "persisted_paper_session_and_linked_backtest";
}

interface PaperMonitoringAlertLedger {
  schemaVersion: 1;
  ownerUserId: string;
  sessionId: string;
  strategyId: string;
  strategyHash: string;
  backtestRunId: string;
  activeFingerprint: string | null;
  events: PaperMonitoringAlertEvent[];
}

export interface PaperMonitoringAlertSession {
  id: string;
  ownerUserId?: string | null;
  strategyId: string;
  strategyHash: string;
  backtestRunId?: string | null;
  backtestResultId?: string | null;
}

export interface PaperMonitoringAlertSnapshot {
  id: string;
  status: string;
  exchangeCalled: boolean;
  drawdownComparison?: {
    baselineStatus: "verified" | "not_linked" | "unavailable";
    backtestMddPct: number | null;
    differencePercentagePoints: number | null;
    alertThresholdPercentagePoints: number;
    alert: boolean | null;
  };
  realizedMaxDrawdownPct: number | null;
}

const LEDGER_SCHEMA_VERSION = 1 as const;
const MAX_EVENTS = 100;

function resolveRoot(options?: PaperSessionStoreOptions): string {
  const configured = process.env.REXTORA_PAPER_SESSIONS_DIR?.trim();
  return path.resolve(options?.rootDir ?? (configured || paperSessionsRootDefault()));
}

function normalizedIdentity(value: string | null | undefined, code: string): string {
  const normalized = value?.trim() ?? "";
  if (!normalized || normalized.length > 200 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error(code);
  }
  return normalized;
}

function ledgerPath(ownerUserId: string, sessionId: string, root: string): string {
  const key = crypto.createHash("sha256")
    .update(`${ownerUserId}\0${sessionId}`)
    .digest("hex");
  return path.join(root, "monitoring-alerts", `${key}.json`);
}

function emptyLedger(session: PaperMonitoringAlertSession, ownerUserId: string, backtestRunId: string): PaperMonitoringAlertLedger {
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    ownerUserId,
    sessionId: session.id,
    strategyId: session.strategyId,
    strategyHash: session.strategyHash,
    backtestRunId,
    activeFingerprint: null,
    events: [],
  };
}

function readLedger(
  file: string,
  identity: Pick<PaperMonitoringAlertLedger, "ownerUserId" | "sessionId" | "strategyId" | "strategyHash" | "backtestRunId">,
): PaperMonitoringAlertLedger {
  if (!fs.existsSync(file)) {
    return { schemaVersion: LEDGER_SCHEMA_VERSION, ...identity, activeFingerprint: null, events: [] };
  }
  let parsed: PaperMonitoringAlertLedger;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8")) as PaperMonitoringAlertLedger;
  } catch {
    throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
  }
  if (
    parsed.schemaVersion !== LEDGER_SCHEMA_VERSION ||
    !Array.isArray(parsed.events) ||
    (parsed.activeFingerprint !== null && typeof parsed.activeFingerprint !== "string")
  ) throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
  if (
    parsed.ownerUserId !== identity.ownerUserId ||
    parsed.sessionId !== identity.sessionId ||
    parsed.strategyId !== identity.strategyId ||
    parsed.strategyHash !== identity.strategyHash ||
    parsed.backtestRunId !== identity.backtestRunId
  ) throw new Error("PAPER_MONITORING_ALERT_IDENTITY_CONFLICT");
  try {
    parsed.events.forEach(customerEvent);
  } catch {
    throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
  }
  return parsed;
}

function writeLedger(file: string, ledger: PaperMonitoringAlertLedger): void {
  assertTestStoreIsNotProduction(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomicJsonFile(file, JSON.stringify(ledger, null, 2));
}

function safePercentage(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000;
}

function customerEvent(value: unknown): PaperMonitoringAlertEvent {
  if (!value || typeof value !== "object") throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
  const event = value as Partial<PaperMonitoringAlertEvent>;
  const occurredAt = typeof event.occurredAt === "string" ? new Date(event.occurredAt) : null;
  if (
    typeof event.id !== "string" || !event.id || event.id.length > 200 ||
    event.type !== "drawdown_deviation" ||
    (event.transition !== "triggered" && event.transition !== "resolved") ||
    !occurredAt || !Number.isFinite(occurredAt.getTime()) ||
    typeof event.differencePercentagePoints !== "number" ||
    !Number.isFinite(event.differencePercentagePoints) ||
    Math.abs(event.differencePercentagePoints) > 100_000 ||
    !safePercentage(event.thresholdPercentagePoints) ||
    !safePercentage(event.paperMddPercentage) ||
    !safePercentage(event.backtestMddPercentage) ||
    event.source !== "persisted_paper_session_and_linked_backtest"
  ) throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
  // Reconstruct an allowlisted customer projection instead of returning persisted objects.
  return {
    id: event.id,
    type: "drawdown_deviation",
    transition: event.transition,
    occurredAt: occurredAt.toISOString(),
    differencePercentagePoints: event.differencePercentagePoints,
    thresholdPercentagePoints: event.thresholdPercentagePoints,
    paperMddPercentage: event.paperMddPercentage,
    backtestMddPercentage: event.backtestMddPercentage,
    source: "persisted_paper_session_and_linked_backtest",
  };
}

function createEvent(input: {
  transition: PaperMonitoringAlertTransition;
  occurredAt: string;
  differencePercentagePoints: number;
  thresholdPercentagePoints: number;
  paperMddPercentage: number;
  backtestMddPercentage: number;
}): PaperMonitoringAlertEvent {
  return {
    id: crypto.randomUUID(),
    type: "drawdown_deviation",
    transition: input.transition,
    occurredAt: input.occurredAt,
    differencePercentagePoints: Number(input.differencePercentagePoints.toFixed(4)),
    thresholdPercentagePoints: Number(input.thresholdPercentagePoints.toFixed(4)),
    paperMddPercentage: Number(input.paperMddPercentage.toFixed(4)),
    backtestMddPercentage: Number(input.backtestMddPercentage.toFixed(4)),
    source: "persisted_paper_session_and_linked_backtest",
  };
}

/** Persist only transitions from the existing linked-Backtest drawdown review signal. */
export function recordPaperMonitoringTransition(input: {
  session: PaperMonitoringAlertSession;
  snapshot: PaperMonitoringAlertSnapshot;
  options?: PaperSessionStoreOptions;
  now?: string;
}): "triggered" | "resolved" | "unchanged" {
  const ownerUserId = input.session.ownerUserId?.trim() ?? "";
  const backtestRunId = (input.session.backtestRunId ?? input.session.backtestResultId)?.trim() ?? "";
  const sessionId = input.session.id.trim();
  const strategyId = input.session.strategyId.trim();
  const strategyHash = input.session.strategyHash.trim();
  const comparison = input.snapshot.drawdownComparison;
  const differencePercentagePoints = comparison?.differencePercentagePoints;
  const thresholdPercentagePoints = comparison?.alertThresholdPercentagePoints;
  const backtestMddPercentage = comparison?.backtestMddPct;
  const paperMddPercentage = input.snapshot.realizedMaxDrawdownPct;
  if (
    !ownerUserId || ownerUserId.length > 200 ||
    !sessionId || input.snapshot.id !== sessionId ||
    !strategyId || !strategyHash ||
    input.snapshot.exchangeCalled !== false ||
    input.snapshot.status !== "active" ||
    !backtestRunId ||
    !comparison || comparison.baselineStatus !== "verified" ||
    typeof comparison.alert !== "boolean" ||
    !safePercentage(backtestMddPercentage) ||
    !safePercentage(thresholdPercentagePoints) ||
    !safePercentage(paperMddPercentage) ||
    typeof differencePercentagePoints !== "number" ||
    !Number.isFinite(differencePercentagePoints) ||
    Math.abs(
      differencePercentagePoints - (paperMddPercentage - backtestMddPercentage),
    ) > 0.0001 ||
    comparison.alert !==
      (differencePercentagePoints > thresholdPercentagePoints)
  ) return "unchanged";

  const date = input.now ? new Date(input.now) : new Date();
  if (!Number.isFinite(date.getTime())) throw new Error("INVALID_PAPER_MONITORING_ALERT_TIME");
  const occurredAt = date.toISOString();
  const fingerprint = [sessionId, strategyHash, backtestRunId, thresholdPercentagePoints]
    .join("\0");
  const root = resolveRoot(input.options);
  const file = ledgerPath(ownerUserId, sessionId, root);
  return withPaperSessionStoreWriteLock({ rootDir: root }, () => {
    const identity = { ownerUserId, sessionId, strategyId, strategyHash, backtestRunId };
    const ledger = readLedger(file, identity);
    let transition: "triggered" | "resolved" | "unchanged" = "unchanged";
    let activeFingerprint = ledger.activeFingerprint;
    const events = [...ledger.events];
    const currentIsAlerting = comparison.alert === true;
    let ledgerChanged = false;

    if (currentIsAlerting && activeFingerprint !== fingerprint) {
      if (activeFingerprint === null) {
        events.unshift(createEvent({
          transition: "triggered",
          occurredAt,
          differencePercentagePoints,
          thresholdPercentagePoints,
          paperMddPercentage,
          backtestMddPercentage,
        }));
        transition = "triggered";
      }
      activeFingerprint = fingerprint;
      ledgerChanged = true;
    } else if (!currentIsAlerting && activeFingerprint !== null) {
      events.unshift(createEvent({
        transition: "resolved",
        occurredAt,
        differencePercentagePoints,
        thresholdPercentagePoints,
        paperMddPercentage,
        backtestMddPercentage,
      }));
      activeFingerprint = null;
      transition = "resolved";
      ledgerChanged = true;
    }

    if (ledgerChanged) {
      writeLedger(file, {
        ...emptyLedger(input.session, ownerUserId, backtestRunId),
        activeFingerprint,
        events: events.slice(0, MAX_EVENTS),
      });
    }
    return transition;
  });
}

/** Owner-filtered customer projection; internal owner and resource IDs are omitted. */
export function getPaperMonitoringAlertHistory(
  session: PaperMonitoringAlertSession,
  options?: PaperSessionStoreOptions,
): PaperMonitoringAlertEvent[] {
  const ownerUserId = normalizedIdentity(session.ownerUserId, "INVALID_PAPER_MONITORING_ALERT_OWNER");
  const sessionId = normalizedIdentity(session.id, "INVALID_PAPER_MONITORING_ALERT_SESSION");
  const strategyId = normalizedIdentity(session.strategyId, "INVALID_PAPER_MONITORING_ALERT_STRATEGY");
  const strategyHash = normalizedIdentity(session.strategyHash, "INVALID_PAPER_MONITORING_ALERT_STRATEGY_HASH");
  const backtestRunId = normalizedIdentity(
    session.backtestRunId ?? session.backtestResultId,
    "INVALID_PAPER_MONITORING_ALERT_BACKTEST",
  );
  const root = resolveRoot(options);
  const file = ledgerPath(ownerUserId, sessionId, root);
  return withPaperSessionStoreWriteLock({ rootDir: root }, () => {
    if (!fs.existsSync(file)) return [];
    let parsed: PaperMonitoringAlertLedger;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8")) as PaperMonitoringAlertLedger;
    } catch {
      throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
    }
    if (
      parsed.schemaVersion !== LEDGER_SCHEMA_VERSION ||
      parsed.ownerUserId !== ownerUserId ||
      parsed.sessionId !== sessionId ||
      parsed.strategyId !== strategyId ||
      parsed.strategyHash !== strategyHash ||
      parsed.backtestRunId !== backtestRunId ||
      !Array.isArray(parsed.events)
    ) throw new Error("PAPER_MONITORING_ALERT_LEDGER_CORRUPT");
    return parsed.events.slice(0, MAX_EVENTS).map(customerEvent);
  });
}
