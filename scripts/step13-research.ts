import fs from "node:fs";
import path from "node:path";
import { researchRoot } from "../src/lib/rextora/scalpArenaResearch/paths";
import { evaluateRecordedDevelopment } from "../src/lib/rextora/scalpArenaResearch/step13Eval";
import { readCompressedEvents } from "../src/lib/rextora/scalpArenaResearch/compressedRead";
import type { ResearchEvent } from "../src/lib/rextora/scalpArenaResearch/events";
import type { ResearchDecisionRecord } from "../src/lib/rextora/scalpArenaResearch/parity";
import { requestStep13Access, type Step13AccessAttempt } from "../src/lib/rextora/scalpArenaResearch/step13Access";
import {
  STEP13_LIMITS,
  runStep13Collection,
  step13Commands,
} from "../src/lib/rextora/scalpArenaResearch/runStep13";

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : fallback;
}

function datasetDir(datasetId: string): string {
  return path.join(researchRoot(), "step13", datasetId);
}

async function readEvents(dir: string): Promise<ResearchEvent[]> {
  if (!fs.existsSync(dir)) return [];
  const rows: ResearchEvent[] = [];
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl.gz")).sort()) {
    for (const event of await readCompressedEvents(path.join(dir, file))) rows.push(event);
  }
  return rows;
}

async function readDecisions(dir: string): Promise<ResearchDecisionRecord[]> {
  if (!fs.existsSync(dir)) return [];
  const rows: ResearchDecisionRecord[] = [];
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl.gz")).sort()) {
    for (const event of await readCompressedEvents(path.join(dir, file))) rows.push(event as unknown as ResearchDecisionRecord);
  }
  return rows;
}

const command = process.argv[2];
const datasetId = option("--dataset", `step13-${new Date().toISOString().replace(/[:.]/g, "-")}`);

if (command === "status") {
  const statusPath = path.join(datasetDir(datasetId), "status.json");
  if (!fs.existsSync(statusPath)) {
    console.log("진행 파일이 없습니다. 수집이 시작되지 않았거나 이미 다른 폴더에 있습니다.");
    process.exitCode = 1;
  } else {
    console.log(fs.readFileSync(statusPath, "utf8"));
  }
} else if (command === "evaluate") {
  const directory = datasetDir(datasetId);
  const boundaries = JSON.parse(fs.readFileSync(path.join(directory, "boundaries.json"), "utf8")) as {
    kind: "engineering" | "long";
    split: { development: { start: number; end: number } };
  };
  const attempts: Step13AccessAttempt[] = [];
  const developmentAccess = requestStep13Access(attempts, "development", "evaluate");
  const validationAccess = requestStep13Access(attempts, "validation", "evaluate");
  const holdoutAccess = requestStep13Access(attempts, "holdout", "replay");
  if (!developmentAccess.allowed || validationAccess.allowed || holdoutAccess.allowed) {
    throw new Error("개발 구간 외의 결과 계산은 열지 않습니다.");
  }
  const events = [
    ...await readEvents(path.join(directory, "events", "init")),
    ...await readEvents(path.join(directory, "events", "development")),
  ];
  const decisions = await readDecisions(path.join(directory, "decisions", "development"));
  const evaluation = evaluateRecordedDevelopment({
    events,
    decisions,
    segment: boundaries.split.development,
    symbols: [...STEP13_LIMITS.symbols],
  });
  const summary = {
    datasetId,
    kind: boundaries.kind,
    parityPass: evaluation.parity.pass,
    liveDecisions: evaluation.parity.liveDecisions,
    replayDecisions: evaluation.parity.replayDecisions,
    matchedDecisions: evaluation.parity.matchedDecisions,
    missingDecisions: evaluation.parity.missingDecisions,
    extraDecisions: evaluation.parity.extraDecisions,
    duplicateDecisions: evaluation.parity.duplicateDecisions,
    inputHashMismatches: evaluation.parity.inputHashMismatches,
    scoreMismatches: evaluation.parity.scoreMismatches,
    directionMismatches: evaluation.parity.directionMismatches,
    eligibilityMismatches: evaluation.parity.eligibilityMismatches,
    rejectionMismatches: evaluation.parity.rejectionMismatches,
    checkAFailures: evaluation.parity.checkAFailures,
    checkBFailures: evaluation.parity.checkBFailures,
    numericTolerance: evaluation.parity.numericTolerance,
    eligibleSignals: evaluation.eligibleSignals,
    insufficientSignals: evaluation.insufficientSignals,
    alwaysWaitTrades: evaluation.alwaysWait.tradeCount,
    alwaysWaitEquity: evaluation.alwaysWait.accountEquity,
    oneMinuteObservations: evaluation.oneMinuteObservations,
    rejectionReasons: evaluation.rejectionReasons,
    frozenExecuted: evaluation.frozenLifecycle.executed,
    frozenOpen: evaluation.frozenLifecycle.openPositions,
    realizedNet: evaluation.frozenLifecycle.realizedNet,
    horizons: evaluation.horizons,
    noteKo: boundaries.kind === "engineering"
      ? "짧은 검증 표본입니다. 성과 파일로 저장하지 않습니다."
      : "개발 구간만 계산했습니다. 검증 구간과 최종 보류 구간은 열지 않았습니다.",
  };
  console.log(JSON.stringify(summary, null, 2));
  if (boundaries.kind !== "long") {
    console.log("엔지니어링 표본이라 성과 보고 파일은 만들지 않습니다.");
  } else {
    const reports = path.join(researchRoot(), "reports");
    fs.mkdirSync(reports, { recursive: true });
    fs.writeFileSync(path.join(reports, "step13-performance-report.json"), `${JSON.stringify(summary, null, 2)}\n`);
    fs.writeFileSync(path.join(reports, "step13-signal-analysis.json"), `${JSON.stringify({
      eligibleSignals: evaluation.eligibleSignals,
      rejectionReasons: evaluation.rejectionReasons,
      conditionCounts: evaluation.conditionCounts,
      closedTrades: evaluation.closedTrades,
      insufficientSignals: evaluation.insufficientSignals,
    }, null, 2)}\n`);
    fs.writeFileSync(path.join(reports, "step13-cost-sensitivity.json"), `${JSON.stringify(evaluation.costSensitivity, null, 2)}\n`);
    fs.writeFileSync(path.join(reports, "step13-equity-curve.json"), `${JSON.stringify({
      equityCurve: evaluation.equityCurve,
      samplingNoteKo: evaluation.frozenLifecycle.equitySamplingNoteKo,
    }, null, 2)}\n`);
    const markdown = [
      "# STEP 13 개발 구간 성과",
      "",
      "검증 구간과 최종 보류 구간은 계산하지 않았습니다. 하루 데이터로 전략이 검증됐다고 말하지 않습니다.",
      "",
      `일치 결정=${summary.matchedDecisions}`,
      `진입 가능 신호=${summary.eligibleSignals}`,
      `실행된 진입=${summary.frozenExecuted}`,
      `개발 구간 안에 남은 포지션=${summary.frozenOpen}`,
      `실현 손익=${summary.realizedNet == null ? "없음" : summary.realizedNet}`,
      "",
    ].join("\n");
    fs.writeFileSync(path.join(reports, "step13-performance-report.md"), markdown);
    console.log("개발 구간 성과 파일을 저장했습니다. 검증 구간과 최종 보류 구간은 열지 않았습니다.");
  }
} else if (command === "collect") {
  const durationSeconds = Number(option("--duration-seconds", String(STEP13_LIMITS.durationMs / 1000)));
  const maxStoredBytes = Number(option("--max-stored-bytes", String(STEP13_LIMITS.maxStoredBytes)));
  const minFreeBytes = Number(option("--min-free-bytes", String(STEP13_LIMITS.minFreeBytes)));
  const kind = option("--kind", durationSeconds >= 86_400 ? "long" : "engineering") as "engineering" | "long";
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  console.log(JSON.stringify({ datasetId, commands: step13Commands(datasetId), kind }, null, 2));
  const result = await runStep13Collection({
    repoRoot: process.cwd(),
    durationMs: durationSeconds * 1000,
    maxStoredBytes,
    minFreeBytes,
    datasetId,
    kind,
    signal: controller.signal,
  });
  console.log(JSON.stringify({
    directory: result.directory,
    stopReason: result.collection.stopReason,
    events: result.collection.events,
    decisions: result.collection.decisionCount,
    storedBytes: result.collection.storedBytes,
    coverage: result.collection.coverage,
    parityPass: result.development?.parity.pass ?? null,
    eligibleSignals: result.development?.eligibleSignals ?? null,
    developmentError: result.developmentError,
  }, null, 2));
} else {
  console.log("사용법: collect | status | evaluate --dataset <id>");
  process.exitCode = 1;
}
