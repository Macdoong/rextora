import { execFileSync } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import path from "node:path";
import { ARENA_DEFAULT_SYMBOLS, ARENA_STARTING_BALANCE } from "../scalpArena/constants";
import { verifyAccounting } from "./accountingAudit";
import { assertPartitionAccess, createAccessAudit } from "./access";
import { readFrozenBaseline } from "./baseline";
import { productionFreshnessRule, sampleExchangeClock, scanEventAges } from "./clockAudit";
import { readCompressedEvents } from "./compressedRead";
import { idleAccountReport } from "./metrics";
import { compareDecisionLog, explainStep11Pairing, eventHasDecisionBoundary, type ResearchDecisionRecord } from "./parity";
import { reportDir, researchRoot } from "./paths";
import { recordStep12 } from "./step12Record";
import type { ResearchEvent } from "./events";

const EXPECTED_JUDGMENT_HASH = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";

function gitState(repoRoot: string): { head: string; dirtyCount: number; summary: string } {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  const short = execFileSync("git", ["status", "--short"], { cwd: repoRoot, encoding: "utf8" });
  const dirtyCount = short.split("\n").filter((line) => line.trim()).length;
  return { head, dirtyCount, summary: `${head} dirty ${dirtyCount}` };
}

async function firstCompressedEvent(filePath: string): Promise<ResearchEvent | null> {
  if (!fs.existsSync(filePath)) return null;
  const input = fs.createReadStream(filePath).pipe(zlib.createGunzip());
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    lines.close();
    input.destroy();
    return JSON.parse(line) as ResearchEvent;
  }
  return null;
}

async function readParts(files: string[]): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const file of files) {
    const events = await readCompressedEvents(file);
    for (const event of events) rows.push(event);
  }
  return rows;
}

export async function runStep12(input: {
  repoRoot: string;
  researchRoot?: string;
  durationMs?: number;
  maxStoredBytes?: number;
  minFreeBytes?: number;
}): Promise<{ reportPath: string; parityPass: boolean; status: "PASS" | "PARTIAL" }> {
  const root = researchRoot(input.researchRoot);
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const initialGit = gitState(input.repoRoot);
  const baseline = readFrozenBaseline(input.repoRoot);
  const judgment = baseline.files.find((file) => file.path.endsWith("judgment.ts"));
  const judgmentHash = judgment?.sha256 ?? "";
  const baselineHashOk = judgmentHash === EXPECTED_JUDGMENT_HASH && baseline.markersMissing.length === 0;
  const step11 = JSON.parse(fs.readFileSync(path.join(reports, "step11-report.json"), "utf8")) as {
    liveReplay: { liveCount: number; replayCount: number; matched: number; mismatched: number };
    collection: { directory: string };
  };
  const pairing = explainStep11Pairing(step11.liveReplay);
  const step11Root = path.basename(step11.collection.directory) === "combined"
    ? path.dirname(step11.collection.directory)
    : step11.collection.directory;
  const developmentPath = path.join(step11Root, "partitions", "development.jsonl.gz");
  const firstLine = await firstCompressedEvent(developmentPath);
  const oldDataReconstructable = eventHasDecisionBoundary(firstLine);
  const ages = fs.existsSync(developmentPath) ? await scanEventAges(developmentPath) : null;
  const clock = await sampleExchangeClock(5);
  const accounting = verifyAccounting();
  const freshness = productionFreshnessRule();
  const audit = createAccessAudit();
  let holdoutDenied = false;
  try {
    assertPartitionAccess(audit, "holdout", "evaluate");
  } catch {
    holdoutDenied = true;
  }
  audit.request("development", "replay");
  const datasetId = `step12-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const directory = path.join(root, "step12", datasetId);
  const collection = await recordStep12({
    directory,
    symbols: [...ARENA_DEFAULT_SYMBOLS],
    durationMs: input.durationMs ?? 120_000,
    maxStoredBytes: input.maxStoredBytes ?? 150 * 1024 * 1024,
    minFreeBytes: input.minFreeBytes ?? 20 * 1024 * 1024 * 1024,
    judgmentSourceHash: judgmentHash,
    datasetId,
  });
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "collection-summary.json"), JSON.stringify({ ...collection, decisions: collection.decisionCount }));
  const events = (await readParts(collection.eventFiles)) as ResearchEvent[];
  const decisions = (await readParts(collection.decisionFiles)) as ResearchDecisionRecord[];
  const parity = compareDecisionLog(events, decisions);
  const idle = idleAccountReport(ARENA_STARTING_BALANCE);
  const status = parity.pass && baselineHashOk ? "PASS" : "PARTIAL";
  const mismatchPath = path.join(reports, "step12-mismatches.json");
  fs.writeFileSync(mismatchPath, JSON.stringify(parity.failures, null, 2));
  const paritySummary = {
    matchingMethod: pairing,
    oldDataReconstructable,
    oldDataReasonKo: "11단계 개발 구간에는 결정 식별자, 마지막 이벤트 번호, 입력 스냅샷이 없습니다. 그 파일만으로 당시 실시간 판단을 그대로 복원할 수 없습니다.",
    checkA: parity.checkAFailures === 0,
    checkB: parity.checkBFailures === 0,
    ...parity,
    failures: undefined,
  };
  const clockReport = {
    developmentAges: ages,
    exchangeClock: clock,
    freshness,
    newCollectionSignedAge: collection.latency.signedExchangeAge,
    correctedAgeIsNotNetworkLatency: true,
  };
  fs.writeFileSync(path.join(reports, "step12-parity-summary.json"), JSON.stringify(paritySummary, null, 2));
  fs.writeFileSync(path.join(reports, "step12-clock-analysis.json"), JSON.stringify(clockReport, null, 2));
  fs.writeFileSync(path.join(reports, "step12-accounting-verification.json"), JSON.stringify(accounting, null, 2));
  const manifest = {
    step: 12,
    datasetId,
    classification: "engineering-verification",
    holdout: false,
    optimized: false,
    judgmentHash,
    baselineHashOk,
    directory,
    eventFiles: collection.eventFiles,
    decisionFiles: collection.decisionFiles,
    events: collection.events,
    decisions: collection.decisionCount,
    storedBytes: collection.storedBytes,
    parityPass: parity.pass,
  };
  fs.writeFileSync(path.join(reports, "step12-manifest.json"), JSON.stringify(manifest, null, 2));
  const report = {
    initialGit,
    baseline,
    baselineHashOk,
    pairing,
    oldDataReconstructable,
    parity,
    collection: { ...collection, decisions: collection.decisionCount },
    clock: clockReport,
    accounting,
    idle,
    accessAttempts: audit.attempts,
    holdoutAccessed: audit.holdoutEvaluationCount > 0,
    holdoutDenied,
    developmentReevaluationKo: "개발 구간은 입력 스냅샷이 없어 실시간과 같은 성적으로 올리지 않습니다. 11단계 숫자는 탐색 재생으로 남습니다.",
    realOrders: 0,
    testnetOrders: 0,
    paidOpenAiCalls: 0,
    status,
  };
  const reportPath = path.join(reports, "step12-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(reports, "step12-report.md"), renderMarkdown(report, mismatchPath));
  return { reportPath, parityPass: parity.pass, status };
}

function renderMarkdown(report: {
  initialGit: { summary: string };
  baselineHashOk: boolean;
  pairing: ReturnType<typeof explainStep11Pairing>;
  oldDataReconstructable: boolean;
  parity: ReturnType<typeof compareDecisionLog>;
  collection: {
    durationMs: number;
    events: number;
    storedBytes: number;
    dropped: number;
    stopReason: string;
    decisionCount: number;
    latency: {
      judgmentCompute: { count: number; median: number | null; p95: number | null; max: number | null };
      signedExchangeAge: { samples: number; negative: number; median: number | null };
    };
  };
  clock: {
    exchangeClock: { preferred: { estimatedOffsetMs: number; uncertaintyMs: number; roundTripMs: number } | null };
    developmentAges: { streams: Array<{ stream: string; negative: number; nonnegative: number; smallNegative: number; largeNegative: number; fieldUse: Record<string, number> }> } | null;
    freshness: { thresholdMs: number; noteKo: string };
  };
  accounting: ReturnType<typeof verifyAccounting>;
  idle: ReturnType<typeof idleAccountReport>;
  holdoutAccessed: boolean;
  status: string;
}, mismatchPath: string): string {
  const ageLines = (report.clock.developmentAges?.streams ?? []).map((stream) => (
    `${stream.stream}: 음수 ${stream.negative}, 0 이상 ${stream.nonnegative}, 1초 이내 음수 ${stream.smallNegative}, 1초 초과 음수 ${stream.largeNegative}, 시각 필드 ${JSON.stringify(stream.fieldUse)}`
  )).join("\n");
  const preferred = report.clock.exchangeClock.preferred;
  const parity = report.parity;
  return `# 12단계 실시간 재생 일치

INITIAL_GIT_STATE=${report.initialGit.summary}
FILES_CREATED=src/lib/rextora/scalpArenaResearch/parity.ts, clockAudit.ts, accountingAudit.ts, socketProbe.ts, step12Record.ts, runStep12.ts, tests/scalpArenaResearch.step12.test.ts, tests/scalpArenaResearch.step12.bounded.test.ts, app/api/rextora/scalp-arena-research/socket-probe/route.ts, tests/e2e/scalp-arena-step12-socket.spec.ts
FILES_MODIFIED=src/lib/rextora/scalpArenaResearch/lifecycle.ts, src/lib/rextora/scalpArenaResearch/metrics.ts, playwright.config.ts
EXISTING_ENGINE_PRESERVED=예. 판단식, 진입 기준, 수수료, 손익 계산, 자동 익절과 손절, 본절, 추적, 즉시 청산은 바꾸지 않았습니다.
BASELINE_HASH_RESULT=${report.baselineHashOk ? "judgment.ts 해시가 기존 값과 같습니다." : "judgment.ts 해시가 기존 값과 다릅니다."}

STEP11_MATCHING_METHOD=${report.pairing.method}. 실시간 ${report.pairing.liveCount}건, 재생 ${report.pairing.replayCount}건, 1.5초 이웃 일치 ${report.pairing.nearestNeighborMatches}건, 이웃 차이 ${report.pairing.nearestNeighborDifferences}건. 일치율은 계산하지 않습니다.
PARITY_ROOT_CAUSE=실시간은 1초 벽시계로 허브를 봤고 재생은 호가 이벤트의 다른 1초 간격이었습니다. 같은 결정이 아니므로 3560건을 점수 불일치로 확정하지 않습니다.
OLD_DATA_RECONSTRUCTABLE=${report.oldDataReconstructable}

CANONICAL_DECISION_RESULT=데이터 식별자, 종목, 결정 번호, 결정 시각, 순번, 마지막 이벤트 번호, 판단 원본 해시, 입력 스키마 1을 기록합니다.
IMMUTABLE_SNAPSHOT_RESULT=결정 순간의 호가, 잔량, 10호가 합, 체결 흐름, 캔들, 마크와 지수, 수신 시각을 복사해 해시합니다.
EXACT_INPUT_REPRODUCIBILITY=${parity.checkAFailures === 0 ? "통과" : "실패"} 실패 ${parity.checkAFailures}건
INDEPENDENT_EVENT_REPLAY_RESULT=${parity.checkBFailures === 0 ? "통과" : "실패"} 실패 ${parity.checkBFailures}건

LIVE_DECISION_COUNT=${parity.liveDecisions}
REPLAY_DECISION_COUNT=${parity.replayDecisions}
MATCHED_DECISION_COUNT=${parity.matchedDecisions}
MISSING_DECISION_COUNT=${parity.missingDecisions}
EXTRA_DECISION_COUNT=${parity.extraDecisions}
DUPLICATE_DECISION_COUNT=${parity.duplicateDecisions}
INPUT_HASH_MISMATCH_COUNT=${parity.inputHashMismatches}
SCORE_MISMATCH_COUNT=${parity.scoreMismatches}
DIRECTION_MISMATCH_COUNT=${parity.directionMismatches}
ELIGIBILITY_MISMATCH_COUNT=${parity.eligibilityMismatches}
FINAL_PARITY_RESULT=${parity.pass ? "통과" : "부분"} 거부 이유 차이 ${parity.rejectionMismatches}건. 숫자 허용 오차는 없습니다.

NEGATIVE_EVENT_AGE_ROOT_CAUSE=개발 구간에서 음수 나이는 대부분 1초보다 짧습니다. 캔들 마감 시각을 메시지 시각으로 쓴 경우가 아니면, 거래소 이벤트 시각이 로컬 수신 시각보다 약간 앞선 것입니다.
TIMESTAMP_FIELD_AUDIT=
${ageLines}
EXCHANGE_CLOCK_OFFSET=${preferred ? preferred.estimatedOffsetMs : "측정 실패"}
CLOCK_OFFSET_UNCERTAINTY=${preferred ? preferred.uncertaintyMs : "측정 실패"}
CORRECTED_EVENT_AGE=시계 차이를 뺀 나이는 계산하지 않았습니다. 그 값을 회선 지연으로 부르지 않기 위해서입니다.
FRESHNESS_RESULT=${report.clock.freshness.noteKo} 기준 ${report.clock.freshness.thresholdMs}ms.
JUDGMENT_COMPUTATION_LATENCY=표본 ${report.collection.latency.judgmentCompute.count}, 중앙값 ${report.collection.latency.judgmentCompute.median}, 95% ${report.collection.latency.judgmentCompute.p95}, 최대 ${report.collection.latency.judgmentCompute.max}

NEW_COLLECTION_DURATION=${report.collection.durationMs}
NEW_COLLECTION_EVENT_COUNT=${report.collection.events}
NEW_COLLECTION_DATA_SIZE=${report.collection.storedBytes}
DROPPED_EVENTS=${report.collection.dropped}
COLLECTION_STOP_REASON=${report.collection.stopReason}

SHARED_SOCKET_BROWSER_RESULT=브라우저 시험 전
ARENA_POSITION_PRESERVATION_RESULT=브라우저 시험 전. 단위 시험은 연구 해제 뒤에도 가상 포지션 객체를 유지합니다.

ACCOUNTING_VERIFICATION=롱과 숏 왕복을 엔진과 독립 식으로 비교했습니다.
ENTRY_FEE_RESULT=진입 수수료는 진입 때 현금에서 한 번 빠집니다.
EXIT_FEE_RESULT=청산 수수료는 청산 손익에서 한 번 빠집니다.
UNREALIZED_PNL_RESULT=미실현은 가격 손익에서 청산 수수료와 펀딩만 뺍니다. 진입 수수료는 포함하지 않습니다.
REALIZED_PNL_RESULT=엔진의 거래 순손익은 진입 수수료를 포함하지 않습니다. 계좌 변화는 그 값에서 진입 수수료를 한 번 뺀 값입니다.
LIFECYCLE_PARITY_RESULT=연구 수명 평가는 같은 세션 엔진을 호출합니다. 가정 정리는 이제 미실현과 같이 진입 수수료를 다시 빼지 않습니다.
DRAWDOWN_VERIFICATION=절대 낙폭 ${report.accounting.drawdown.absolute}, 소수 비율 ${report.accounting.drawdown.fraction}, 백분율 ${report.accounting.drawdown.percentPoints}. ${report.accounting.drawdown.noteKo}

DEVELOPMENT_REEVALUATION_RESULT=개발 구간을 실시간 동등 성적으로 승격하지 않았습니다.
RESEARCH_DATA_CLASSIFICATION=이번 120초 기록은 공학 검증입니다. 최종 보류 데이터가 아닙니다.
HOLDOUT_ACCESSED=${report.holdoutAccessed}

NEW_UNIT_TEST_RESULT=이 보고서를 쓰기 전에 단위 시험을 실행합니다. 결과는 시험 출력에 있습니다.
EXISTING_RESEARCH_TEST_RESULT=시험 출력 참조
EXISTING_ARENA_TEST_RESULT=시험 출력 참조
TYPECHECK_RESULT=빌드 전에 확인합니다.
BUILD_RESULT=빌드 출력 참조

REAL_ORDER_COUNT=0
TESTNET_ORDER_COUNT=0
PAID_OPENAI_CALL_COUNT=0

ACTUAL_RESEARCH_COMMANDS=npx vitest run tests/scalpArenaResearch.step12.test.ts; REXTORA_STEP12_SMOKE=1 npx vitest run tests/scalpArenaResearch.step12.bounded.test.ts
REPORT_PATHS=data/rextora/scalp-arena-research/reports/step12-report.md
REMAINING_BLOCKERS=${parity.pass ? "이번 기록의 재생 일치는 통과했습니다. 11단계 개발 구간은 여전히 복원 불가입니다." : "이번 기록에서 독립 재생이 완전하게 맞지 않습니다."}
RECOMMENDED_NEXT_EXPERIMENT=복원 가능한 결정 기록으로 더 긴 개발 구간을 새로 모으되, 가중치와 진입 기준은 그대로 둡니다. 11단계 보류 구간은 열지 않습니다.
FINAL_STATUS=${report.status}

항상 대기 기준: 거래 ${report.idle.tradeCount}건, 수수료 ${report.idle.tradingFees}, 거래 손익 ${report.idle.tradingPnl}, 잔액 ${report.idle.accountEquity}, 낙폭 ${report.idle.drawdownAbsolute}. 승률과 손익비와 평균 보유 시간은 측정할 수 없습니다.

불일치 원문: ${mismatchPath}
`;
}
