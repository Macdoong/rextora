import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { readFrozenBaseline } from "./baseline";
import { measureLosslessGzip, type CompressionMeasurement } from "./compressionMeasure";
import { compareFrozenDecisions, evaluateDevelopmentEvents, type DevelopmentEvaluation } from "./developmentEval";
import { createAccessAudit } from "./access";
import type { ResearchEvent } from "./events";
import { reportDir } from "./paths";
import { chronologicalSplit, segmentOf, type ChronologicalSplit } from "./split";
import { auditStep10Leakage, STEP10_EXPLORATORY_PATHS } from "./step10Audit";
import { recordStep11, type Step11Collection } from "./step11Record";

export interface Step11Report {
  initialGit: { head: string | null; dirtyCount: number; branch: string | null };
  baseline: ReturnType<typeof readFrozenBaseline>;
  step10: ReturnType<typeof auditStep10Leakage>;
  exploratoryPaths: string[];
  compression: CompressionMeasurement | null;
  collection: Step11Collection;
  split: ChronologicalSplit | null;
  accessAttempts: ReturnType<typeof createAccessAudit>["attempts"];
  holdoutAccessed: boolean;
  holdoutEvaluationRejected: boolean;
  excludedLiveDecisions: number;
  liveReplay: {
    liveCount: number;
    replayCount: number;
    matched: number;
    mismatched: number;
    examples: string[];
  } | null;
  development: DevelopmentEvaluation | null;
  estimates: {
    hourBytes: number | null;
    dayBytes: number | null;
    weekBytes: number | null;
    monthBytes: number | null;
    noteKo: string;
  };
  realOrders: 0;
  testnetOrders: 0;
  paidOpenAiCalls: 0;
  profitabilityClaim: false;
  reportPath: string;
  manifestPath: string;
}

function readGit(repoRoot: string): Step11Report["initialGit"] {
  try {
    const head = execSync("git rev-parse HEAD", { cwd: repoRoot, encoding: "utf8" }).trim();
    const branch = execSync("git status -sb", { cwd: repoRoot, encoding: "utf8" }).split("\n")[0] ?? null;
    const dirtyCount = execSync("git status --short", { cwd: repoRoot, encoding: "utf8" }).split("\n").filter(Boolean).length;
    return { head, dirtyCount, branch };
  } catch {
    return { head: null, dirtyCount: 0, branch: null };
  }
}

async function* gzipEvents(files: string[]): AsyncGenerator<ResearchEvent> {
  for (const file of files) {
    const lines = readline.createInterface({
      input: fs.createReadStream(file).pipe(zlib.createGunzip()),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (!line.trim()) continue;
      yield JSON.parse(line) as ResearchEvent;
    }
  }
}

async function partitionEvents(files: string[], split: ChronologicalSplit, directory: string): Promise<Record<"development" | "validation" | "holdout" | "untimed", string>> {
  fs.mkdirSync(directory, { recursive: true });
  const outputs = {
    development: path.join(directory, "development.jsonl.gz"),
    validation: path.join(directory, "validation.jsonl.gz"),
    holdout: path.join(directory, "holdout.jsonl.gz"),
    untimed: path.join(directory, "untimed.jsonl.gz"),
  };
  const streams = Object.fromEntries(Object.entries(outputs).map(([key, file]) => {
    const output = fs.createWriteStream(file);
    const gzip = zlib.createGzip({ level: 6 });
    gzip.pipe(output);
    return [key, { gzip, output }];
  })) as Record<keyof typeof outputs, { gzip: zlib.Gzip; output: fs.WriteStream }>;
  const write = async (key: keyof typeof outputs, line: string) => {
    const ok = streams[key].gzip.write(`${line}\n`);
    if (!ok) await new Promise<void>((resolve) => streams[key].gzip.once("drain", () => resolve()));
  };
  for await (const event of gzipEvents(files)) {
    const time = event.receivedTimestamp;
    if (time == null) {
      await write("untimed", JSON.stringify(event));
      continue;
    }
    const segment = segmentOf(split, time);
    if (!segment) continue;
    await write(segment, JSON.stringify(event));
  }
  await Promise.all(Object.values(streams).map((item) => new Promise<void>((resolve, reject) => {
    item.output.once("finish", () => resolve());
    item.gzip.once("error", reject);
    item.gzip.end();
  })));
  return outputs;
}

function estimatesFrom(collection: Step11Collection): Step11Report["estimates"] {
  if (!(collection.durationMs > 0) || !(collection.storedBytes > 0)) {
    return {
      hourBytes: null,
      dayBytes: null,
      weekBytes: null,
      monthBytes: null,
      noteKo: "압축 수집 속도가 없어 용량을 추정하지 않았습니다.",
    };
  }
  const perMs = collection.storedBytes / collection.durationMs;
  return {
    hourBytes: perMs * 60 * 60 * 1000,
    dayBytes: perMs * 24 * 60 * 60 * 1000,
    weekBytes: perMs * 7 * 24 * 60 * 60 * 1000,
    monthBytes: perMs * 30 * 24 * 60 * 60 * 1000,
    noteKo: "이번 압축 수집 속도를 그대로 곱한 추정입니다. 실제 장기 용량이 아닙니다.",
  };
}

export async function runStep11(input: { repoRoot: string; researchRoot: string }): Promise<Step11Report> {
  const initialGit = readGit(input.repoRoot);
  const baseline = readFrozenBaseline(input.repoRoot);
  if (baseline.markersMissing.length) {
    throw new Error(`기준 수식 표식이 없습니다: ${baseline.markersMissing.join(", ")}`);
  }
  const step10 = auditStep10Leakage();
  const exploratorySource = path.join(input.researchRoot, "live/2026-11-30T08-43-12-823Z/events.jsonl");
  const compressionDir = path.join(input.researchRoot, "compression");
  fs.mkdirSync(compressionDir, { recursive: true });
  const compression = fs.existsSync(exploratorySource)
    ? await measureLosslessGzip(exploratorySource, path.join(compressionDir, "step10-exploratory.jsonl.gz"))
    : null;
  const sampleDir = path.join(input.researchRoot, "step11", new Date().toISOString().replace(/[:.]/g, "-"));
  const collection = await recordStep11({ directory: path.join(sampleDir, "combined") });
  const audit = createAccessAudit();
  let split: ChronologicalSplit | null = null;
  let development: DevelopmentEvaluation | null = null;
  let liveReplay: Step11Report["liveReplay"] = null;
  let excludedLiveDecisions = 0;
  let holdoutEvaluationRejected = false;
  if (collection.events > 0 && collection.files.length > 0) {
    split = chronologicalSplit(collection.startedAt, collection.endedAt);
    audit.request("development", "materialize");
    audit.request("validation", "materialize");
    audit.request("holdout", "materialize");
    const parts = await partitionEvents(collection.files.map((file) => file.path), split, path.join(sampleDir, "partitions"));
    const denied = audit.request("holdout", "evaluate");
    holdoutEvaluationRejected = !denied.allowed;
    audit.request("development", "evaluate");
    const usableLive = collection.liveDecisions.filter((item) => item.decisionTimestamp < split!.development.end);
    excludedLiveDecisions = collection.liveDecisions.length - usableLive.length;
    development = await evaluateDevelopmentEvents({
      events: gzipEvents([parts.development]),
      segment: split.development,
      symbols: collection.symbols,
    });
    liveReplay = compareFrozenDecisions(usableLive, development.frozenDecisions);
    development.frozenDecisions = [];
  }
  const report: Step11Report = {
    initialGit,
    baseline,
    step10,
    exploratoryPaths: [...STEP10_EXPLORATORY_PATHS],
    compression,
    collection: { ...collection, liveDecisions: [] },
    split,
    accessAttempts: audit.attempts,
    holdoutAccessed: audit.holdoutEvaluationCount > 0,
    holdoutEvaluationRejected,
    excludedLiveDecisions,
    liveReplay,
    development,
    estimates: estimatesFrom(collection),
    realOrders: 0,
    testnetOrders: 0,
    paidOpenAiCalls: 0,
    profitabilityClaim: false,
    reportPath: path.join(reportDir(input.researchRoot), "step11-report.json"),
    manifestPath: path.join(reportDir(input.researchRoot), "step11-manifest.json"),
  };
  fs.mkdirSync(path.dirname(report.reportPath), { recursive: true });
  fs.writeFileSync(report.manifestPath, `${JSON.stringify({
    experimentId: "step11",
    createdAt: new Date().toISOString(),
    datasets: collection.files.map((file) => ({ id: file.path, kind: "live-compressed", path: file.path, sha256: file.sha256 })),
    sourceHashes: baseline.files,
    symbols: collection.symbols,
    split,
    cadenceMs: 1000,
    exploratoryClassification: step10.classification,
    accessAttempts: audit.attempts,
    holdoutAccessed: report.holdoutAccessed,
    profitabilityClaim: false,
    compression,
    estimates: report.estimates,
  }, null, 2)}\n`);
  fs.writeFileSync(report.reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

