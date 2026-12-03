import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readFrozenBaseline } from "./baseline";
import { compareBaselines } from "./evaluate";
import { importBtcDay } from "./historicalImport";
import { auditLocalMarketData } from "./localAudit";
import { recordLiveSample } from "./liveRecord";
import { writeManifest, type ExperimentManifest } from "./manifest";
import { reportDir } from "./paths";
import { INDICATOR_REGISTRY, PROPOSED_STREAMS } from "./registry";
import {
  datasetKind,
  readEventFile,
  streamDecisions,
  type ResearchMode,
} from "./replay";
import { fundingMonthUrl } from "./officialCatalog";

export interface Step10Report {
  initialGit: { head: string | null; dirtyCount: number; branch: string | null };
  baseline: ReturnType<typeof readFrozenBaseline>;
  localData: ReturnType<typeof auditLocalMarketData>;
  historical: Awaited<ReturnType<typeof importBtcDay>>;
  fundingProbe: { url: string; status: number | null };
  live: Awaited<ReturnType<typeof recordLiveSample>>;
  replay: {
    deterministic: boolean | null;
    lookahead: boolean | null;
    liveMode: ResearchMode | "unavailable";
    historicalMode: "reduced-feature";
    mixedDatasets: boolean;
  };
  comparison: {
    historical: ReturnType<typeof compareBaselines> | null;
    live: ReturnType<typeof compareBaselines> | null;
  };
  holdoutAccessed: false;
  realOrders: 0;
  testnetOrders: 0;
  paidOpenAiCalls: 0;
  manifestPath: string;
  reportPath: string;
}

export async function runStep10(input: { repoRoot: string; researchRoot: string }): Promise<Step10Report> {
  const initialGit = readGit(input.repoRoot);
  const baseline = readFrozenBaseline(input.repoRoot);
  if (baseline.markersMissing.length) {
    throw new Error(`기준 수식 표식이 없습니다: ${baseline.markersMissing.join(", ")}`);
  }
  const localData = auditLocalMarketData(input.repoRoot);
  const historical = await importBtcDay({ root: input.researchRoot });
  const fundingUrl = fundingMonthUrl("BTCUSDT", "2026-10");
  const fundingProbe = await probeStatus(fundingUrl);
  const live = await recordLiveSample({ root: input.researchRoot });
  const liveEvents = fs.existsSync(live.path) ? await readEventFile(live.path) : [];
  const liveMode: ResearchMode | "unavailable" = liveEvents.some((event) => event.stream === "bookTicker")
    ? "full-feature"
    : liveEvents.length
      ? "reduced-feature"
      : "unavailable";
  const historicalMode = "reduced-feature" as const;
  const replay = {
    deterministic: liveEvents.length ? JSON.stringify(streamDecisions(liveEvents, liveMode === "full-feature" ? "full-feature" : "reduced-feature")) === JSON.stringify(streamDecisions(liveEvents, liveMode === "full-feature" ? "full-feature" : "reduced-feature")) : null,
    lookahead: liveEvents.length ? lookaheadSafe(liveEvents, liveMode === "full-feature" ? "full-feature" : "reduced-feature") : null,
    liveMode,
    historicalMode,
    mixedDatasets: false,
  };
  if (datasetKind(liveEvents) === "mixed" || datasetKind(historical.keptPrefixKlines) === "mixed") {
    replay.mixedDatasets = true;
  }
  const comparison = {
    historical: historical.keptPrefixKlines.length ? compareBaselines(historical.keptPrefixKlines, historicalMode) : null,
    live: liveMode === "unavailable" ? null : compareBaselines(liveEvents, liveMode),
  };
  const manifest: ExperimentManifest = {
    experimentId: `step10-${live.sampleId}`,
    createdAt: new Date().toISOString(),
    datasets: [
      { id: historical.day ? `vision-btcusdt-${historical.day}` : "vision-unavailable", kind: "historical-official", path: historical.files[0]?.path ?? null, sha256: historical.files[0]?.checksumActual ?? null },
      { id: live.sampleId, kind: "live-public", path: live.path, sha256: null },
    ],
    sourceHashes: baseline.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    symbols: live.symbols,
    dateRange: { from: historical.day || null, to: historical.day || null },
    features: INDICATOR_REGISTRY.map((item) => item.id),
    configuration: {
      weights: baseline.weights,
      thresholds: baseline.thresholds,
      validated: false,
      v40nPlusD: baseline.v40nPlusD,
      proposedStreams: PROPOSED_STREAMS,
      signalRescoredForCost: false,
    },
    tradingAssumptions: [
      "기존 가상 엔진은 바꾸지 않습니다.",
      "시장가성 연구 체결은 당시 매수·매도 호가를 쓰고 스프레드를 다시 빼지 않습니다.",
      "지정가 체결은 확인하지 않으면 미체결입니다.",
      "손절은 발동 가격이 아니라 당시 호가로 계산합니다.",
    ],
    costAssumptions: [
      "기준 수수료는 소스의 0.04%입니다.",
      "더 높은 수수료, 지연, 미끄러짐은 연구 가정입니다.",
    ],
    attempted: [
      ...(comparison.historical ?? []).map((item) => ({ id: `historical-${item.baseline}`, metrics: item.performance })),
      ...(comparison.live ?? []).map((item) => ({ id: `live-${item.baseline}`, metrics: item.performance })),
    ],
    split: {
      order: "chronological",
      development: "가장 이른 60%",
      validation: "그다음 20%",
      holdout: "마지막 20%. 이번 단계에서는 열지 않습니다.",
      leakageRule: "결과 창이 구간 경계를 넘으면 앞 구간에만 두고 뒤 구간에서는 빼니다.",
      holdoutAccessed: false,
    },
    holdoutAccessed: false,
    profitabilityClaim: false,
  };
  const manifestPath = path.join(reportDir(input.researchRoot), "step10-manifest.json");
  const reportPath = path.join(reportDir(input.researchRoot), "step10-report.json");
  writeManifest(manifestPath, manifest);
  const report: Step10Report = {
    initialGit,
    baseline,
    localData,
    historical,
    fundingProbe,
    live,
    replay,
    comparison,
    holdoutAccessed: false,
    realOrders: 0,
    testnetOrders: 0,
    paidOpenAiCalls: 0,
    manifestPath,
    reportPath,
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

function readGit(repoRoot: string): { head: string | null; dirtyCount: number; branch: string | null } {
  try {
    const head = execSync("git rev-parse HEAD", { cwd: repoRoot, encoding: "utf8" }).trim();
    const branch = execSync("git status -sb", { cwd: repoRoot, encoding: "utf8" }).split("\n")[0] ?? null;
    const dirty = execSync("git status --short", { cwd: repoRoot, encoding: "utf8" }).split("\n").filter(Boolean).length;
    return { head, dirtyCount: dirty, branch };
  } catch {
    return { head: null, dirtyCount: 0, branch: null };
  }
}

async function probeStatus(url: string): Promise<{ url: string; status: number | null }> {
  try {
    const response = await fetch(url, { method: "HEAD" });
    return { url, status: response.status };
  } catch {
    return { url, status: null };
  }
}

function lookaheadSafe(events: Parameters<typeof streamDecisions>[0], mode: ResearchMode): boolean {
  const cut = Math.max(1, Math.floor(events.length / 2));
  const prefix = events.slice(0, cut);
  const left = streamDecisions(prefix, mode);
  const right = streamDecisions(events, mode).slice(0, left.length);
  return JSON.stringify(left) === JSON.stringify(right);
}
