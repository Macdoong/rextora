import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ARENA_DEFAULT_SYMBOLS } from "../scalpArena/constants";
import { readFrozenBaseline } from "./baseline";
import { readCompressedEvents } from "./compressedRead";
import { sampleExchangeClock, preferLowRoundTrip } from "./clockAudit";
import type { ResearchEvent } from "./events";
import { reportDir, researchRoot } from "./paths";
import type { ResearchDecisionRecord } from "./parity";
import { recordStep12, type Step12Collection } from "./step12Record";
import { requestStep13Access, type Step13AccessAttempt } from "./step13Access";
import { chronologicalSplit, type ChronologicalSplit } from "./split";
import { evaluateRecordedDevelopment } from "./step13Eval";

export const EXPECTED_JUDGMENT_HASH = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";

export const STEP13_LIMITS = {
  durationMs: 86_400_000,
  maxStoredBytes: 6 * 1024 * 1024 * 1024,
  minFreeBytes: 20 * 1024 * 1024 * 1024,
  smokeDurationMs: 120_000,
  symbols: ARENA_DEFAULT_SYMBOLS,
} as const;

export const STEP13_REPORT_FIELDS = [
  "INITIAL_GIT_STATE",
  "FILES_CREATED",
  "FILES_MODIFIED",
  "EXISTING_ENGINE_PRESERVED",
  "BASELINE_HASH_RESULT",
  "LIFECYCLE_TEST_RESULT",
  "DECISION_COVERAGE_RESULT",
  "EXACT_INPUT_PARITY_RESULT",
  "INDEPENDENT_REPLAY_PARITY_RESULT",
  "CLOCK_OFFSET_RESULT",
  "EVENT_AGE_RESULT",
  "DATA_QUALITY_RESULT",
  "SHORT_COLLECTION_DURATION",
  "SHORT_COLLECTION_EVENTS",
  "SHORT_COLLECTION_SIZE",
  "SHORT_COLLECTION_RESULT",
  "LONG_COLLECTION_RUNNER_RESULT",
  "LONG_COLLECTION_COMMAND",
  "DEVELOPMENT_EVALUATION_COMMAND",
  "PROGRESS_MONITORING_COMMAND",
  "GRACEFUL_STOP_METHOD",
  "COLLECTION_STORAGE_LIMIT",
  "MINIMUM_FREE_DISK_LIMIT",
  "UTC_SPLIT_PROTOCOL",
  "HOLDOUT_ACCESSED",
  "VALIDATION_OUTCOMES_ACCESSED",
  "NEW_UNIT_TEST_RESULT",
  "EXISTING_66_TEST_RESULT",
  "TYPECHECK_RESULT",
  "BUILD_RESULT",
  "REAL_ORDER_COUNT",
  "TESTNET_ORDER_COUNT",
  "PAID_OPENAI_CALL_COUNT",
  "REPORT_PATHS",
  "REMAINING_BLOCKERS",
  "FINAL_STATUS",
] as const;

export function freezePlannedSplit(start: number, durationMs: number): ChronologicalSplit {
  return chronologicalSplit(start, start + durationMs);
}

export function step13Commands(datasetId: string): {
  collect: string;
  evaluate: string;
  status: string;
  stop: string;
} {
  const node = "node --no-warnings --import jiti/register scripts/step13-research.ts";
  return {
    collect: `${node} collect --dataset ${datasetId} --duration-seconds 86400 --max-stored-bytes 6442450944 --min-free-bytes 21474836480`,
    evaluate: `${node} evaluate --dataset ${datasetId}`,
    status: `${node} status --dataset ${datasetId}`,
    stop: "수집 중인 터미널에서 Ctrl+C 를 누릅니다. 프로세스가 부분 파일과 매니페스트를 남기고 끝납니다.",
  };
}

async function readEvents(dir: string): Promise<ResearchEvent[]> {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".jsonl.gz")).sort();
  const rows: ResearchEvent[] = [];
  for (const file of files) {
    const events = await readCompressedEvents(path.join(dir, file));
    for (const event of events) rows.push(event);
  }
  return rows;
}

async function readDecisions(dir: string): Promise<ResearchDecisionRecord[]> {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".jsonl.gz")).sort();
  const rows: ResearchDecisionRecord[] = [];
  for (const file of files) {
    const events = await readCompressedEvents(path.join(dir, file));
    for (const event of events) rows.push(event as unknown as ResearchDecisionRecord);
  }
  return rows;
}

export async function runStep13Collection(input: {
  repoRoot: string;
  researchRoot?: string;
  durationMs: number;
  maxStoredBytes: number;
  minFreeBytes: number;
  datasetId: string;
  symbols?: string[];
  kind: "engineering" | "long";
  signal?: AbortSignal;
}): Promise<{
  directory: string;
  split: ChronologicalSplit;
  collection: Step12Collection;
  clockBefore: Awaited<ReturnType<typeof sampleExchangeClock>>;
  clockAfter: Awaited<ReturnType<typeof sampleExchangeClock>>;
  accessAttempts: Step13AccessAttempt[];
  development: ReturnType<typeof evaluateRecordedDevelopment> | null;
  developmentError: string | null;
  baselineHashOk: boolean;
  judgmentHash: string;
}> {
  const root = researchRoot(input.researchRoot);
  const directory = path.join(root, "step13", input.datasetId);
  fs.mkdirSync(directory, { recursive: true });
  const baseline = readFrozenBaseline(input.repoRoot);
  const judgment = baseline.files.find((file) => file.path.endsWith("judgment.ts"));
  const judgmentHash = judgment?.sha256 ?? "";
  const baselineHashOk = judgmentHash === EXPECTED_JUDGMENT_HASH && baseline.markersMissing.length === 0;
  const statusPath = path.join(directory, "status.json");
  const clockBefore = await sampleExchangeClock(3);
  const plannedStart = Date.now();
  const split = freezePlannedSplit(plannedStart, input.durationMs);
  fs.writeFileSync(path.join(directory, "boundaries.json"), `${JSON.stringify({ datasetId: input.datasetId, kind: input.kind, split, frozenBeforeRecording: true }, null, 2)}\n`);
  const collection = await recordStep12({
    directory,
    symbols: [...(input.symbols ?? STEP13_LIMITS.symbols)],
    durationMs: input.durationMs,
    maxStoredBytes: input.maxStoredBytes,
    minFreeBytes: input.minFreeBytes,
    judgmentSourceHash: judgmentHash,
    datasetId: input.datasetId,
    plannedSplit: split,
    retainDecisions: false,
    signal: input.signal,
    onProgress: (snapshot) => {
      fs.writeFileSync(statusPath, `${JSON.stringify({ ...snapshot, datasetId: input.datasetId, performanceHidden: true }, null, 2)}\n`);
    },
  });
  const clockAfter = await sampleExchangeClock(3);
  const attempts: Step13AccessAttempt[] = [];
  requestStep13Access(attempts, "development", "evaluate");
  requestStep13Access(attempts, "validation", "evaluate");
  requestStep13Access(attempts, "holdout", "replay");
  const validationAllowed = attempts.find((attempt) => attempt.segment === "validation")?.allowed === true;
  const holdoutAllowed = attempts.find((attempt) => attempt.segment === "holdout" && attempt.purpose !== "materialize")?.allowed === true;
  let development: ReturnType<typeof evaluateRecordedDevelopment> | null = null;
  let developmentError: string | null = null;
  if (!validationAllowed && !holdoutAllowed && input.kind === "engineering") {
    try {
      const events = [
        ...await readEvents(path.join(directory, "events", "init")),
        ...await readEvents(path.join(directory, "events", "development")),
      ];
      const decisions = await readDecisions(path.join(directory, "decisions", "development"));
      development = evaluateRecordedDevelopment({
        events,
        decisions,
        segment: split.development,
        symbols: [...(input.symbols ?? STEP13_LIMITS.symbols)],
      });
    } catch (error) {
      developmentError = error instanceof Error ? error.message : "개발 구간 확인에 실패했습니다.";
    }
  }
  const manifest = {
    datasetId: input.datasetId,
    kind: input.kind,
    split,
    boundariesMoved: false,
    collection: {
      stopReason: collection.stopReason,
      events: collection.events,
      storedBytes: collection.storedBytes,
      decisionCount: collection.decisionCount,
      coverage: collection.coverage,
      dropped: collection.dropped,
      durationMs: collection.durationMs,
    },
    accessAttempts: attempts,
    holdoutOutcomesRead: false,
    validationOutcomesRead: false,
    performancePublished: false,
    developmentError,
    clockBefore: clockBefore.observations,
    clockAfter: clockAfter.observations,
    clockLimitationKo: clockBefore.limitationKo,
  };
  fs.writeFileSync(path.join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { directory, split, collection, clockBefore, clockAfter, accessAttempts: attempts, development, developmentError, baselineHashOk, judgmentHash };
}

export function renderStep13EngineeringReport(fields: Record<(typeof STEP13_REPORT_FIELDS)[number], string>): string {
  const missing = STEP13_REPORT_FIELDS.filter((field) => fields[field] == null || fields[field] === "");
  if (missing.length > 0) throw new Error(`보고서에 빠진 항목이 있습니다: ${missing.join(", ")}`);
  const lines = [
    "# STEP 13 엔지니어링 보고",
    "",
    "이 문서는 짧은 검증과 수집 준비 결과입니다. 24시간 시장 수집은 아직 끝나지 않았고, 성과 숫자는 만들지 않았습니다.",
    "",
  ];
  for (const field of STEP13_REPORT_FIELDS) {
    lines.push(`${field}=${fields[field]}`, "");
  }
  return `${lines.join("\n")}\n`;
}

export function writeStep13EngineeringReport(root: string, fields: Record<(typeof STEP13_REPORT_FIELDS)[number], string>, manifest: unknown): {
  markdown: string;
  json: string;
  manifest: string;
} {
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const markdown = path.join(reports, "step13-engineering-report.md");
  const json = path.join(reports, "step13-engineering-report.json");
  const manifestPath = path.join(reports, "step13-manifest.json");
  fs.writeFileSync(markdown, renderStep13EngineeringReport(fields));
  fs.writeFileSync(json, `${JSON.stringify(fields, null, 2)}\n`);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { markdown, json, manifest: manifestPath };
}

export function gitState(repoRoot: string): string {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  const short = execFileSync("git", ["status", "--short"], { cwd: repoRoot, encoding: "utf8" });
  const dirtyCount = short.split("\n").filter((line) => line.trim()).length;
  return `${head} / 작업 트리 변경 ${dirtyCount}개 / 커밋하지 않음`;
}

export function preferredClock(clock: Awaited<ReturnType<typeof sampleExchangeClock>>): string {
  const best = preferLowRoundTrip(clock.observations);
  if (!best) return "시계 표본 없음";
  return `오프셋 ${best.estimatedOffsetMs}ms / 왕복 ${best.roundTripMs}ms / 불확실성 ${best.uncertaintyMs}ms / 네트워크 지연으로 부르지 않음`;
}
