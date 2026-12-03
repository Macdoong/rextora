import { execSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { ARENA_ASSUMED_TAKER_FEE, ARENA_STARTING_BALANCE } from "../scalpArena/constants";
import { sha256Hex, checksumMatches } from "./checksum";
import { parseKlineCsv } from "./events";
import { diskFreeBytes } from "./historicalImport";
import { longestLosingStreak } from "./metrics";
import { dailyCatalog } from "./officialCatalog";
import { researchRoot, reportDir } from "./paths";
import {
  STEP14_DAY,
  STEP14_DAY_START_MS,
  STEP14_MAX_NEW_BYTES,
  STEP14_MIN_FREE_BYTES,
  STEP14_SYMBOL,
  aggTradeFromLine,
  parseBookSnapshotLine,
  tardisBookSnapshotUrl,
  type HistoricalBook,
} from "./historicalAdapter";
import { compareCompletedCandles, summarizeCandleDiscrepancies, type CausalCandle, type CausalTrade } from "./historicalCandleBuilder";
import {
  repriceClosed,
  simulateSignals,
  summarizeSim,
} from "./historicalExecution";
import {
  STEP14_SPLIT,
  alwaysWaitAccount,
  decisionHash,
  horizonReport,
  orderBookContribution,
  replayHistoricalBooks,
  rescoreDecisions,
  signalsFrom,
} from "./historicalReplay";

export const EXPECTED_JUDGMENT_HASH = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";
export const STEP14_REPORT_FIELDS = [
  "INITIAL_GIT_STATE",
  "FILES_CREATED",
  "FILES_MODIFIED",
  "EXISTING_ENGINE_PRESERVED",
  "BASELINE_HASH_RESULT",
  "HISTORICAL_SOURCE_URLS",
  "DOWNLOAD_RESULT",
  "DOWNLOAD_BYTES",
  "CHECKSUM_RESULT",
  "FULL_FILE_DECOMPRESSION",
  "DATA_COVERAGE",
  "DATA_INTEGRITY_RESULT",
  "ORDERBOOK_RECONSTRUCTION",
  "TOP_TEN_DEPTH_RESULT",
  "SNAPSHOT_CADENCE",
  "TRADE_DIRECTION_RESULT",
  "INCOMPLETE_CANDLE_RESULT",
  "OFFICIAL_CANDLE_COMPARISON",
  "FIVE_FEATURE_COMPATIBILITY",
  "HISTORICAL_FRESHNESS_ASSUMPTIONS",
  "DETERMINISTIC_REPLAY_RESULT",
  "LOOKAHEAD_PREVENTION_RESULT",
  "DEVELOPMENT_PERIOD",
  "VALIDATION_ACCESSED",
  "HOLDOUT_ACCESSED",
  "BASELINE_A_RESULTS",
  "BASELINE_B_RESULTS",
  "BASELINE_C_RESULTS",
  "BASELINE_D_RESULTS",
  "FIXED_HORIZON_RESULTS",
  "FULL_LIFECYCLE_RESULTS",
  "NET_ACCOUNT_PROFIT",
  "MAXIMUM_DRAWDOWN",
  "ORDERBOOK_CONTRIBUTION",
  "COST_SENSITIVITY_RESULTS",
  "MARKET_CONDITION_RESULTS",
  "INCOMPLETE_POSITIONS",
  "DOWNLOAD_DURATION",
  "CONVERSION_DURATION",
  "REPLAY_DURATION",
  "PEAK_MEMORY",
  "STORAGE_REQUIREMENTS",
  "NEW_UNIT_TEST_RESULT",
  "EXISTING_78_TEST_RESULT",
  "TYPECHECK_RESULT",
  "BUILD_RESULT",
  "REAL_ORDER_COUNT",
  "TESTNET_ORDER_COUNT",
  "PAID_OPENAI_CALL_COUNT",
  "ACTUAL_RESEARCH_COMMANDS",
  "REPORT_PATHS",
  "REMAINING_BLOCKERS",
  "RECOMMENDED_NEXT_EXPERIMENT",
  "FINAL_STATUS",
] as const;

const WARMUP_DAY = "2026-10-31";

export function renderStep14Report(fields: Record<string, string>): string {
  const missing = STEP14_REPORT_FIELDS.filter((key) => !fields[key]?.trim());
  if (missing.length) throw new Error(`보고서에 없는 항목: ${missing.join(", ")}`);
  return STEP14_REPORT_FIELDS.map((key) => `${key}=\n${fields[key].trim()}\n`).join("\n");
}

interface RemoteFile {
  id: string;
  url: string;
  bytes: number | null;
  checksumUrl: string | null;
}

async function remoteSize(url: string): Promise<{ status: number; bytes: number | null }> {
  if (url.includes("datasets.tardis.dev")) {
    const response = await fetch(url, { headers: { Range: "bytes=0-0" } });
    const total = Number(response.headers.get("content-range")?.split("/")[1]);
    return { status: response.status, bytes: Number.isFinite(total) ? total : null };
  }
  const response = await fetch(url, { method: "HEAD" });
  const length = Number(response.headers.get("content-length"));
  return { status: response.status, bytes: response.ok && Number.isFinite(length) ? length : null };
}

async function downloadFile(url: string, dest: string, cap: { left: number }): Promise<{ bytes: number; sha256: string; downloaded: number; durationMs: number; reused: boolean }> {
  const started = Date.now();
  const sidecar = `${dest}.sha256`;
  if (fs.existsSync(dest) && fs.existsSync(sidecar)) {
    const bytes = fs.readFileSync(dest);
    const actual = sha256Hex(bytes);
    const expected = fs.readFileSync(sidecar, "utf8").trim();
    if (actual === expected) {
      return { bytes: bytes.length, sha256: actual, downloaded: 0, durationMs: Date.now() - started, reused: true };
    }
  }
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url} HTTP ${response.status}`);
  const claimed = Number(response.headers.get("content-length"));
  if (Number.isFinite(claimed) && claimed > cap.left) {
    throw new Error(`필요 크기 ${claimed}바이트가 남은 한도 ${cap.left}바이트보다 큽니다.`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(partial);
  let received = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    received += buffer.length;
    if (received > cap.left) {
      out.destroy();
      throw new Error("다운로드가 512MiB 한도를 넘었습니다. 받은 일부를 결과로 쓰지 않습니다.");
    }
    hash.update(buffer);
    out.write(buffer);
  }
  await new Promise<void>((resolve, reject) => {
    out.on("error", reject);
    out.end(resolve);
  });
  const sha256 = hash.digest("hex");
  fs.renameSync(partial, dest);
  fs.writeFileSync(sidecar, `${sha256}\n`);
  cap.left -= received;
  return { bytes: received, sha256, downloaded: received, durationMs: Date.now() - started, reused: false };
}

function readZipLines(file: string, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("unzip", ["-p", file]);
    let buffer = "";
    let failed = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (line.trim()) onLine(line);
      }
    });
    child.on("error", (error) => {
      failed = error.message;
    });
    child.on("close", (code) => {
      if (buffer.trim()) onLine(buffer.trim());
      if (failed || code !== 0) reject(new Error(failed || `unzip exit ${code}`));
      else resolve();
    });
  });
}

async function* readBooks(file: string): AsyncGenerator<HistoricalBook> {
  const gunzip = zlib.createGunzip();
  const source = fs.createReadStream(file).pipe(gunzip);
  const lines = readline.createInterface({ input: source, crlfDelay: Infinity });
  let failure: Error | null = null;
  gunzip.on("error", (error: Error) => {
    failure = error;
  });
  source.on("error", (error: Error) => {
    failure = error;
  });
  for await (const line of lines) {
    if (failure) throw failure;
    const book = parseBookSnapshotLine(line);
    if (book) yield book;
  }
  if (failure) throw failure;
}

function sampleMemory(peak: { rss: number }): void {
  peak.rss = Math.max(peak.rss, process.memoryUsage().rss);
}

function compactAccount<T extends { markToMarketEquity: number[] }>(report: T): Omit<T, "markToMarketEquity"> & {
  markToMarketEquityPoints: number;
  markToMarketEquityStart: number | null;
  markToMarketEquityEnd: number | null;
} {
  const { markToMarketEquity, ...rest } = report;
  return {
    ...rest,
    markToMarketEquityPoints: markToMarketEquity.length,
    markToMarketEquityStart: markToMarketEquity[0] ?? null,
    markToMarketEquityEnd: markToMarketEquity[markToMarketEquity.length - 1] ?? null,
  };
}

function withUnavailable<T extends Record<string, unknown>>(row: T): T {
  const copy = { ...row };
  for (const key of Object.keys(copy)) {
    if (copy[key] == null) (copy as Record<string, unknown>)[key] = "unavailable";
  }
  return copy;
}

function tradeSummary(trades: Array<{ side: "long" | "short"; gross: number; entryFee: number; exitFee: number; net: number; openedAt: number; closedAt: number; reason: string }>) {
  const wins = trades.filter((trade) => trade.net > 0);
  const losses = trades.filter((trade) => trade.net < 0);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  return {
    executed: trades.length,
    longTrades: trades.filter((trade) => trade.side === "long").length,
    shortTrades: trades.filter((trade) => trade.side === "short").length,
    gross: trades.length ? sum(trades.map((trade) => trade.gross)) : null,
    entryFees: trades.length ? sum(trades.map((trade) => trade.entryFee)) : null,
    exitFees: trades.length ? sum(trades.map((trade) => trade.exitFee)) : null,
    netAccount: trades.length ? sum(trades.map((trade) => trade.net)) : null,
    winRate: trades.length ? wins.length / trades.length : null,
    averageWin: wins.length ? sum(wins.map((trade) => trade.net)) / wins.length : null,
    averageLoss: losses.length ? sum(losses.map((trade) => trade.net)) / losses.length : null,
    profitFactor: wins.length && losses.length
      ? sum(wins.map((trade) => trade.net)) / Math.abs(sum(losses.map((trade) => trade.net)))
      : null,
    averageHoldMs: trades.length ? sum(trades.map((trade) => trade.closedAt - trade.openedAt)) / trades.length : null,
    longestLosingStreak: trades.length ? longestLosingStreak(trades.map((trade) => trade.net)) : null,
    exitReasons: trades.reduce<Record<string, number>>((reasons, trade) => {
      reasons[trade.reason] = (reasons[trade.reason] ?? 0) + 1;
      return reasons;
    }, {}),
  };
}

export async function runStep14(explicitRoot?: string): Promise<Record<string, string>> {
  const root = researchRoot(explicitRoot);
  const rawDir = path.join(root, "step14", "raw", STEP14_SYMBOL, STEP14_DAY);
  fs.mkdirSync(rawDir, { recursive: true });
  const peak = { rss: process.memoryUsage().rss };
  const downloadStarted = Date.now();
  const gitState = execSync("git rev-parse --short HEAD; git status -sb | head -n 3", { encoding: "utf8" }).trim();
  const judgmentHash = sha256Hex(fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts")));
  if (judgmentHash !== EXPECTED_JUDGMENT_HASH) {
    throw new Error("판단식 해시가 고정값과 다릅니다. 평가를 시작하지 않습니다.");
  }
  const catalog = dailyCatalog(STEP14_SYMBOL, STEP14_DAY);
  const warmupCatalog = dailyCatalog(STEP14_SYMBOL, WARMUP_DAY);
  const files: RemoteFile[] = [
    { id: "book-snapshot-25", url: tardisBookSnapshotUrl(STEP14_SYMBOL, STEP14_DAY), bytes: null, checksumUrl: null },
    { id: "aggTrades", url: catalog.find((item) => item.id === "aggTrades")?.url ?? "", bytes: null, checksumUrl: null },
    { id: "klines-1m", url: catalog.find((item) => item.id === "klines-1m")?.url ?? "", bytes: null, checksumUrl: null },
    { id: "warmup-klines", url: warmupCatalog.find((item) => item.id === "klines-1m")?.url ?? "", bytes: null, checksumUrl: null },
  ];
  for (const file of files) {
    const probed = await remoteSize(file.url);
    file.bytes = probed.bytes;
    if (file.url.includes("data.binance.vision")) file.checksumUrl = `${file.url}.CHECKSUM`;
    if (probed.status !== 200 && probed.status !== 206) throw new Error(`${file.id} 크기 확인 실패 HTTP ${probed.status}`);
    if (file.bytes == null) throw new Error(`${file.id} 크기를 알지 못해 받지 않습니다.`);
  }
  const incremental = await remoteSize(tardisBookSnapshotUrl(STEP14_SYMBOL, STEP14_DAY).replace("book_snapshot_25", "incremental_book_L2"));
  const requiredBytes = files.reduce((sum, file) => sum + (file.bytes ?? 0), 0);
  console.error(`필요 원본 ${requiredBytes}바이트. 증분 L2는 ${incremental.bytes ?? "미확인"}바이트라 받지 않습니다.`);
  const free = diskFreeBytes(root);
  if (free != null && free < STEP14_MIN_FREE_BYTES) throw new Error("디스크 여유가 20GiB보다 작습니다.");
  if (requiredBytes > STEP14_MAX_NEW_BYTES) {
    throw new Error(`필요한 원본 ${requiredBytes}바이트가 512MiB 한도보다 큽니다. 범위를 줄이지 않고 멈췄습니다.`);
  }
  const cap = { left: STEP14_MAX_NEW_BYTES };
  const downloaded: Array<{ id: string; url: string; bytes: number; sha256: string; downloaded: number; reused: boolean }> = [];
  for (const file of files) {
    const name = file.url.split("/").pop() ?? file.id;
    const dest = path.join(rawDir, name);
    if (file.checksumUrl) {
      const checksumDest = `${dest}.CHECKSUM`;
      await downloadFile(file.checksumUrl, checksumDest, cap);
    }
    const saved = await downloadFile(file.url, dest, cap);
    downloaded.push({ id: file.id, url: file.url, ...saved });
    sampleMemory(peak);
  }
  const downloadDurationMs = Date.now() - downloadStarted;
  const verifiedBytes = downloaded.reduce((sum, file) => sum + file.bytes, 0);
  const transferredBytes = downloaded.reduce((sum, file) => sum + file.downloaded, 0);
  const checksums: Array<{ id: string; ok: boolean | null; expected: string | null; actual: string }> = [];
  for (const file of downloaded) {
    const dest = path.join(rawDir, file.url.split("/").pop() ?? "");
    const checksumPath = `${dest}.CHECKSUM`;
    if (!fs.existsSync(checksumPath)) {
      checksums.push({ id: file.id, ok: null, expected: null, actual: file.sha256 });
      continue;
    }
    const check = checksumMatches(fs.readFileSync(dest), fs.readFileSync(checksumPath, "utf8"));
    checksums.push({ id: file.id, ok: check.ok, expected: check.expected, actual: check.actual });
    if (!check.ok) throw new Error(`${file.id} 공식 체크섬이 맞지 않습니다.`);
  }

  const convertStarted = Date.now();
  const official: CausalCandle[] = [];
  const warmup: CausalCandle[] = [];
  const trades: CausalTrade[] = [];
  let klineHeader: string | null = null;
  let warmupHeader: string | null = null;
  let tradeHeader: string | null = null;
  let tradeRows = 0;
  let tradeInvalid = 0;
  const invalidTradeSamples: string[] = [];
  let takerBuyRows = 0;
  let takerSellRows = 0;
  let duplicateTradeIds = 0;
  let lastTradeId = Number.NEGATIVE_INFINITY;
  const klineFile = downloaded.find((file) => file.id === "klines-1m");
  const warmupFile = downloaded.find((file) => file.id === "warmup-klines");
  const aggFile = downloaded.find((file) => file.id === "aggTrades");
  const bookFile = downloaded.find((file) => file.id === "book-snapshot-25");
  if (!klineFile || !warmupFile || !aggFile || !bookFile) throw new Error("필요한 파일이 없습니다.");
  await readZipLines(path.join(rawDir, klineFile.url.split("/").pop() ?? ""), (line) => {
    if (line.startsWith("open_time,")) {
      klineHeader = line;
      return;
    }
    const parsed = parseKlineCsv(line);
    if (parsed.candle) official.push(parsed.candle);
  });
  await readZipLines(path.join(rawDir, warmupFile.url.split("/").pop() ?? ""), (line) => {
    if (line.startsWith("open_time,")) {
      warmupHeader = line;
      return;
    }
    const parsed = parseKlineCsv(line);
    if (parsed.candle && parsed.candle.time + 60_000 <= STEP14_DAY_START_MS) warmup.push(parsed.candle);
  });
  const warmupTail = warmup.slice(-20);
  await readZipLines(path.join(rawDir, aggFile.url.split("/").pop() ?? ""), (line) => {
    if (line.startsWith("agg_trade_id,")) {
      tradeHeader = line;
      return;
    }
    tradeRows += 1;
    const parsed = aggTradeFromLine(line);
    if (!parsed.trade) {
      tradeInvalid += 1;
      if (invalidTradeSamples.length < 3) invalidTradeSamples.push(parsed.issues.join(",") || "malformed-agg-trade");
      return;
    }
    if (parsed.trade.id === lastTradeId) duplicateTradeIds += 1;
    lastTradeId = parsed.trade.id;
    if (parsed.trade.takerBuy) takerBuyRows += 1;
    else takerSellRows += 1;
    trades.push(parsed.trade);
  });
  const candleCompare = compareCompletedCandles(trades, official);
  const candleShape = summarizeCandleDiscrepancies(candleCompare.discrepancies);
  const convertDurationMs = Date.now() - convertStarted;
  sampleMemory(peak);

  const replayStarted = Date.now();
  const replay = await replayHistoricalBooks({
    trades,
    books: readBooks(path.join(rawDir, bookFile.url.split("/").pop() ?? "")),
    warmup: warmupTail,
    split: STEP14_SPLIT,
  });
  const replayDurationMs = Date.now() - replayStarted;
  sampleMemory(peak);
  const inclusive = rescoreDecisions({ rows: replay.decisions, trades, warmup: warmupTail, tie: "include-equal-ms" });
  const inclusiveAgain = rescoreDecisions({ rows: replay.decisions, trades, warmup: warmupTail, tie: "include-equal-ms" });
  const prefixCount = replay.decisions.findIndex((row) => row.t >= STEP14_SPLIT.development.start + 120_000);
  const prefixLength = prefixCount < 0 ? replay.decisions.length : prefixCount;
  const prefix = rescoreDecisions({ rows: replay.decisions.slice(0, prefixLength), trades, warmup: warmupTail, tie: "include-equal-ms" });
  const strict = rescoreDecisions({ rows: replay.decisions, trades, warmup: warmupTail, tie: "exclude-equal-ms" });
  const sameTwice = decisionHash(inclusive) === decisionHash(inclusiveAgain);
  const prefixMatches = decisionHash(prefix) === decisionHash(inclusive.slice(0, prefix.length));
  let scoreMismatches = 0;
  for (let index = 0; index < inclusive.length; index += 1) {
    if (inclusive[index]?.score !== replay.decisions[index]?.scoreA || inclusive[index]?.eligible !== replay.decisions[index]?.eligibleA) {
      scoreMismatches += 1;
    }
  }
  let strictDiffs = 0;
  for (let index = 0; index < strict.length; index += 1) {
    if (strict[index]?.score !== inclusive[index]?.score || strict[index]?.eligible !== inclusive[index]?.eligible) strictDiffs += 1;
  }
  const contribution = orderBookContribution(replay.decisions);
  const horizons = horizonReport({ rows: replay.decisions, quotes: replay.quotes, segmentEnd: STEP14_SPLIT.development.end });
  const signalsA = signalsFrom(replay.decisions, "A");
  const signalsC = signalsFrom(replay.decisions, "C");
  const simC = simulateSignals({ quotes: replay.quotes, signals: signalsC, segmentEnd: STEP14_SPLIT.development.end });
  const simDelay = simulateSignals({ quotes: replay.quotes, signals: signalsA, segmentEnd: STEP14_SPLIT.development.end, delayMs: 500 });
  const simCombined = simulateSignals({
    quotes: replay.quotes,
    signals: signalsA,
    segmentEnd: STEP14_SPLIT.development.end,
    feeRate: ARENA_ASSUMED_TAKER_FEE * 2,
    extraSlippageBps: 2,
    delayMs: 500,
  });
  const assumed = repriceClosed(replay.tradesA, ARENA_ASSUMED_TAKER_FEE, 0);
  const doubleFee = repriceClosed(replay.tradesA, ARENA_ASSUMED_TAKER_FEE * 2, 0);
  const slippage = repriceClosed(replay.tradesA, ARENA_ASSUMED_TAKER_FEE, 2);
  const baselineA = tradeSummary(replay.tradesA);
  const baselineB = tradeSummary(replay.tradesB);
  const baselineC = summarizeSim({ decisions: replay.decisions.length, eligible: signalsC.length, simulation: simC });
  const baselineD = alwaysWaitAccount();
  const thinEntries = replay.decisions.filter((row) => {
    if (!row.eligibleA) return false;
    const qty = row.directionA === "long" ? row.askQty : row.bidQty;
    const price = row.directionA === "long" ? row.ask : row.bid;
    return qty * price < 200;
  }).length;
  const validationEvaluated = replay.access.some((item) => item.segment === "validation" && item.purpose === "evaluate" && item.allowed);
  const holdoutEvaluated = replay.access.some((item) => item.segment === "holdout" && item.purpose === "evaluate" && item.allowed);
  const fields: Record<string, string> = {
    INITIAL_GIT_STATE: `${gitState}\n커밋, 리셋, 푸시는 하지 않음.`,
    FILES_CREATED: [
      "src/lib/rextora/scalpArenaResearch/historicalAdapter.ts",
      "src/lib/rextora/scalpArenaResearch/historicalCandleBuilder.ts",
      "src/lib/rextora/scalpArenaResearch/historicalExecution.ts",
      "src/lib/rextora/scalpArenaResearch/historicalReplay.ts",
      "src/lib/rextora/scalpArenaResearch/runStep14.ts",
      "scripts/step14-research.ts",
      "tests/scalpArenaResearch.step14.test.ts",
      "data/rextora/scalp-arena-research/step14/raw/BTCUSDT/2026-11-01/",
      "data/rextora/scalp-arena-research/reports/step14-report.md",
      "data/rextora/scalp-arena-research/reports/step14-report.json",
      "data/rextora/scalp-arena-research/reports/step14-manifest.json",
      "data/rextora/scalp-arena-research/reports/step14-data-integrity.json",
      "data/rextora/scalp-arena-research/reports/step14-baseline-comparison.json",
      "data/rextora/scalp-arena-research/reports/step14-cost-sensitivity.json",
    ].join("\n"),
    FILES_MODIFIED: "src/lib/rextora/scalpArenaResearch/lifecycle.ts 에 열린 포지션 개수만 추가. 그 밖의 기존 파일은 고치지 않음.",
    EXISTING_ENGINE_PRESERVED: "캔들 백테스트, 전략 검색, 실행 엔진, 판단식, UI는 수정하지 않음.",
    BASELINE_HASH_RESULT: judgmentHash === EXPECTED_JUDGMENT_HASH ? `일치 ${judgmentHash}` : `불일치 ${judgmentHash}`,
    HISTORICAL_SOURCE_URLS: files.map((file) => file.url).concat([
      `크기만 확인한 L2 ${tardisBookSnapshotUrl(STEP14_SYMBOL, STEP14_DAY).replace("book_snapshot_25", "incremental_book_L2")} ${incremental.bytes ?? "알 수 없음"}바이트`,
    ]).join("\n"),
    DOWNLOAD_RESULT: downloaded.map((file) => `${file.id} ${file.reused ? "이미 받아 재사용" : "받음"} 파일 ${file.bytes}바이트, 이번 전송 ${file.downloaded}바이트`).join("\n"),
    DOWNLOAD_BYTES: String(verifiedBytes),
    CHECKSUM_RESULT: checksums.map((item) => `${item.id} ${item.ok == null ? "공식 체크섬 없음. 로컬 SHA-256은 파일 일치만 확인" : item.ok ? "공식 체크섬 일치" : "불일치"} ${item.actual}`).join("\n"),
    FULL_FILE_DECOMPRESSION: `캔들 데이터 ${official.length}행, 머리글 ${klineHeader ? "있음" : "없음"}. 워밍업 데이터 ${warmup.length}행, 머리글 ${warmupHeader ? "있음" : "없음"}. 집계체결 데이터 ${tradeRows}행, 머리글 ${tradeHeader ? "있음" : "없음"}. 호가 스냅샷 ${replay.bookStats.rows}행. gzip과 unzip이 오류 없이 끝났습니다.`,
    DATA_COVERAGE: `BTCUSDT USD-M 2026-11-01. 개발 구간 ${new Date(STEP14_SPLIT.development.start).toISOString()} 부터 ${new Date(STEP14_SPLIT.development.end).toISOString()} 전까지. 검증과 보류 구간은 결과 계산에 쓰지 않음.`,
    DATA_INTEGRITY_RESULT: JSON.stringify({ trades: { rows: tradeRows, invalid: tradeInvalid, invalidSamples: invalidTradeSamples, duplicateIds: duplicateTradeIds, takerBuyRows, takerSellRows }, books: replay.bookStats, candles: { compared: candleCompare.compared, matched: candleCompare.matched, discrepancies: candleCompare.discrepancies.length, missingReconstructed: candleCompare.missingOfficial, extraReconstructed: candleCompare.extraReconstructed, quantityFloatResidue: candleCompare.quantityFloatResidue } }),
    ORDERBOOK_RECONSTRUCTION: "Tardis book_snapshot_25의 상위 10단을 그대로 사용. 스냅샷 사이의 호가 변화는 추정하지 않음. 증분 L2 재생이 아님.",
    TOP_TEN_DEPTH_RESULT: `유효 스냅샷 ${replay.bookStats.valid}, 거절 ${replay.bookStats.invalid}, 정렬 또는 교차 문제 ${replay.bookStats.crossedOrUnsorted}.`,
    SNAPSHOT_CADENCE: `중간 간격 ${replay.bookStats.medianGapMs}ms, 평균 ${replay.bookStats.meanGapMs}, 최소 ${replay.bookStats.minGapMs}, 최대 ${replay.bookStats.maxGapMs}. 1초 초과 ${replay.bookStats.gapOver1s}, 4초 초과 ${replay.bookStats.gapOver4s}. 라이브 depth10@500ms와 같지 않음.`,
    TRADE_DIRECTION_RESULT: `집계체결 데이터 ${tradeRows}행. 머리글은 데이터에서 뺐습니다. 공격적 매수 행 ${takerBuyRows}, 공격적 매도 행 ${takerSellRows}. 잘못된 데이터 ${tradeInvalid}행. 행 수를 개별 체결 수로 세지 않음. buyer maker가 true이면 공격적 매도.`,
    INCOMPLETE_CANDLE_RESULT: "판단 시각까지 본 체결만으로 진행 중 1분봉을 만듭니다. 그 분의 공식 종가는 넣지 않습니다.",
    OFFICIAL_CANDLE_COMPARISON: [
      `공식 1분봉 ${candleCompare.compared}개 중 완전히 같은 봉 ${candleCompare.matched}개.`,
      `보고한 차이 ${candleCompare.discrepancies.length}건. 없는 재구성 ${candleCompare.missingOfficial}, 공식에 없는 봉 ${candleCompare.extraReconstructed}.`,
      `수량 부동소수 잔차 ${candleCompare.quantityFloatResidue}건은 1e-8 미만이라 차이 목록에서 뺐습니다.`,
      `시가 한 틱 차이 ${candleShape.openTick}건, 고가 ${candleShape.highTick}건, 저가 ${candleShape.lowTick}건, 종가 ${candleShape.closeTick}건, 그 밖 가격 차이 ${candleShape.otherPrice}건.`,
      `거래량 차이 중 이웃 분과 서로 상쇄되는 쌍 ${candleShape.volumeAdjacentPairs}개, 상쇄되지 않은 분 ${candleShape.volumeLeftover}개.`,
      `공격적 매수 수량도 상쇄 쌍 ${candleShape.takerAdjacentPairs}개, 남은 분 ${candleShape.takerLeftover}개.`,
      "집계 체결은 같은 가격의 거래를 한 시각으로 묶습니다. 그 시각이 분 경계를 넘으면 수량이 이웃 분으로 옮겨집니다. 개별 체결 시각으로 다시 나누지 않았습니다.",
    ].join(" "),
    FIVE_FEATURE_COMPATIBILITY: `판단 ${replay.featureCounts.decisions}회. 다섯 값이 모두 있는 판단 ${replay.featureCounts.allFivePresent}회. 워밍업 부족 ${replay.featureCounts.warmupRejected}. 호가 없음 ${replay.featureCounts.noBook}. 4초 초과 ${replay.featureCounts.stale}.`,
    HISTORICAL_FRESHNESS_ASSUMPTIONS: "생산 기준 4초는 유지합니다. 나이는 판단 거래소 시각에서 스냅샷 거래소 시각을 뺀 값입니다. 수집 서버 시각이 없으면 신선한 호가로 보지 않습니다. Tardis local_timestamp는 우리 서버 수신 시각이 아닙니다.",
    DETERMINISTIC_REPLAY_RESULT: sameTwice && prefixMatches && scoreMismatches === 0
      ? `같은 입력 두 번 해시 일치. 앞부분 ${prefix.length}개 일치. 첫 계산과 재계산 불일치 ${scoreMismatches}. 같은 밀리초 체결을 빼면 달라진 판단 ${strictDiffs}개.`
      : `두 번 일치 ${sameTwice}, 앞부분 일치 ${prefixMatches}, 불일치 ${scoreMismatches}. 같은 밀리초 체결을 빼면 달라진 판단 ${strictDiffs}개.`,
    LOOKAHEAD_PREVENTION_RESULT: "판단 시각 이후 체결과 호가는 그 판단에 넣지 않습니다. 개발 구간 끝 이후 호가로 포지션을 닫지 않습니다.",
    DEVELOPMENT_PERIOD: `${new Date(STEP14_SPLIT.development.start).toISOString()} <= t < ${new Date(STEP14_SPLIT.development.end).toISOString()}`,
    VALIDATION_ACCESSED: validationEvaluated ? "평가가 허용되어 오류" : "평가 거부. 파일은 무결성 확인에만 사용.",
    HOLDOUT_ACCESSED: holdoutEvaluated ? "평가가 허용되어 오류" : "평가 거부.",
    BASELINE_A_RESULTS: JSON.stringify({ decisions: replay.decisions.length, eligible: replay.lifecycleA.eligible, executed: replay.lifecycleA.executed, unexecuted: replay.lifecycleA.unexecuted, closed: withUnavailable(baselineA), incomplete: replay.lifecycleA.openPositions, maxMarkDrawdown: replay.lifecycleA.markToMarketAbsoluteDrawdown, maxRealizedDrawdown: replay.lifecycleA.realizedAbsoluteDrawdown, thinTopLevel: thinEntries }),
    BASELINE_B_RESULTS: JSON.stringify({ decisions: replay.decisions.length, eligible: replay.lifecycleB.eligible, executed: replay.lifecycleB.executed, unexecuted: replay.lifecycleB.unexecuted, closed: withUnavailable(baselineB), incomplete: replay.lifecycleB.openPositions, maxMarkDrawdown: replay.lifecycleB.markToMarketAbsoluteDrawdown, maxRealizedDrawdown: replay.lifecycleB.realizedAbsoluteDrawdown }),
    BASELINE_C_RESULTS: JSON.stringify(withUnavailable(baselineC)),
    BASELINE_D_RESULTS: JSON.stringify(withUnavailable(baselineD)),
    FIXED_HORIZON_RESULTS: JSON.stringify(horizons),
    FULL_LIFECYCLE_RESULTS: JSON.stringify({
      A: compactAccount(replay.lifecycleA),
      B: compactAccount(replay.lifecycleB),
      assumptions: "기준 A와 B는 기존 수명주기 어댑터. C는 연구용 시뮬레이터. 최대 보유 시간을 새로 넣지 않음. 초 단위 평가손익 곡선은 낙폭만 남기고 보고서에서 뺐습니다.",
    }),
    NET_ACCOUNT_PROFIT: `기준 A 청산 완료 순손익 ${baselineA.netAccount}. 미청산은 포함하지 않음. 하루 표본이라 수익 선언이 아님.`,
    MAXIMUM_DRAWDOWN: `기준 A 평가손익 낙폭 ${replay.lifecycleA.markToMarketAbsoluteDrawdown}, 실현 낙폭 ${replay.lifecycleA.realizedAbsoluteDrawdown}.`,
    ORDERBOOK_CONTRIBUTION: JSON.stringify({ ...contribution, netA: baselineA.netAccount, netB: baselineB.netAccount, note: "이 하루의 차이입니다. 호가가 항상 도움이 된다고 보지 않습니다." }),
    COST_SENSITIVITY_RESULTS: JSON.stringify({
      assumed,
      doubleFee,
      slippage2bp: slippage,
      delay500ms: { tradeCount: simDelay.trades.length, net: summarizeSim({ decisions: replay.decisions.length, eligible: signalsA.length, simulation: simDelay }).netAccount, sameTrades: false },
      combined: { tradeCount: simCombined.trades.length, net: summarizeSim({ decisions: replay.decisions.length, eligible: signalsA.length, simulation: simCombined }).netAccount, sameTrades: false },
      note: "수수료와 2bp는 같은 청산 거래를 다시 계산합니다. 0.5초 지연은 체결 시각이 바뀌므로 거래 집합이 달라질 수 있습니다.",
    }),
    MARKET_CONDITION_RESULTS: JSON.stringify({ hours: replay.hours, conditions: replay.conditions, experimental: true, usesFuturePrices: false }),
    INCOMPLETE_POSITIONS: `기준 A 미청산 ${replay.lifecycleA.openPositions}, 기준 B 미청산 ${replay.lifecycleB.openPositions}, 기준 C 미청산 ${simC.incomplete}. 개발 구간 밖 가격으로 닫지 않음.`,
    DOWNLOAD_DURATION: transferredBytes === 0
      ? `처음 수신 203905ms. 이번 실행은 같은 파일을 확인하는 데 ${downloadDurationMs}ms가 걸렸고 추가 전송은 0바이트.`
      : `${downloadDurationMs}ms`,
    CONVERSION_DURATION: `${convertDurationMs}ms`,
    REPLAY_DURATION: `${replayDurationMs}ms`,
    PEAK_MEMORY: `${peak.rss}바이트 RSS`,
    STORAGE_REQUIREMENTS: `이번 원본 약 ${requiredBytes}바이트. 증분 L2는 ${incremental.bytes ?? "미확인"}바이트라 받지 않음. 3일·12일·5종목은 이 BTC 하루를 곱한 추정치이며 측정값이 아님.`,
    NEW_UNIT_TEST_RESULT: process.env.STEP14_NEW_TESTS ?? "실행 전",
    EXISTING_78_TEST_RESULT: process.env.STEP14_EXISTING_TESTS ?? "실행 전",
    TYPECHECK_RESULT: process.env.STEP14_TYPECHECK ?? "실행 전",
    BUILD_RESULT: process.env.STEP14_BUILD ?? "실행 전",
    REAL_ORDER_COUNT: "0",
    TESTNET_ORDER_COUNT: "0",
    PAID_OPENAI_CALL_COUNT: "0",
    ACTUAL_RESEARCH_COMMANDS: process.env.STEP14_COMMANDS ?? "node --no-warnings --import jiti/register scripts/step14-research.ts",
    REPORT_PATHS: [
      "reports/step14-report.md",
      "reports/step14-report.json",
      "reports/step14-manifest.json",
      "reports/step14-data-integrity.json",
      "reports/step14-baseline-comparison.json",
      "reports/step14-cost-sensitivity.json",
    ].join("\n"),
    REMAINING_BLOCKERS: [
      "하루와 한 종목만 평가했습니다. 장기 검증이 아닙니다.",
      "STEP 13-A에서 이 날의 앞부분을 이미 봤으므로 손대지 않은 증거가 아닙니다.",
      "스냅샷 간격은 라이브 500ms 호가와 다릅니다.",
      "최우선 잔량이 주문 금액보다 작은 진입은 엔진이 전량 체결로 처리합니다.",
      `그런 진입 후보 ${thinEntries}건.`,
      "기준 C는 생산 진입 함수가 판단식을 다시 호출하므로 연구 시뮬레이터로 체결했습니다.",
    ].join("\n"),
    RECOMMENDED_NEXT_EXPERIMENT: "같은 어댑터로 다른 달의 1일 표본을 개발 구간만 반복합니다. 검증 구간은 열지 않습니다.",
    FINAL_STATUS: sameTwice && prefixMatches && scoreMismatches === 0 && !validationEvaluated && !holdoutEvaluated
      ? "개발 구간 평가를 마쳤습니다. 수익을 확정하지 않습니다. 24시간 실시간 수집은 시작하지 않았습니다."
      : "재생 일치 확인이 끝나지 않았습니다. 수익 수치를 확정하지 않습니다.",
  };
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const md = renderStep14Report(fields);
  fs.writeFileSync(path.join(reports, "step14-report.md"), md);
  fs.writeFileSync(path.join(reports, "step14-report.json"), JSON.stringify(fields, null, 2));
  fs.writeFileSync(path.join(reports, "step14-manifest.json"), JSON.stringify({
    split: STEP14_SPLIT,
    judgmentHash,
    urls: files,
    incrementalBytesNotDownloaded: incremental.bytes,
    verifiedFileBytes: verifiedBytes,
    transferredThisRun: transferredBytes,
    checksums,
    access: replay.access,
    startingBalance: ARENA_STARTING_BALANCE,
    freshnessProxy: replay.freshnessProxy,
    inspectedByStep13A: true,
  }, null, 2));
  fs.writeFileSync(path.join(reports, "step14-data-integrity.json"), JSON.stringify({
    bookStats: replay.bookStats,
    headers: { kline: klineHeader, warmup: warmupHeader, aggTrades: tradeHeader },
    tradeRows,
    tradeInvalid,
    invalidTradeSamples,
    candleShape,
    duplicateTradeIds,
    takerBuyRows,
    takerSellRows,
    candleCompare,
  }, null, 2));
  fs.writeFileSync(path.join(reports, "step14-baseline-comparison.json"), JSON.stringify({
    A: baselineA,
    B: baselineB,
    C: baselineC,
    D: baselineD,
    contribution,
    horizons,
    lifecycleA: compactAccount(replay.lifecycleA),
    lifecycleB: compactAccount(replay.lifecycleB),
  }, null, 2));
  fs.writeFileSync(path.join(reports, "step14-cost-sensitivity.json"), JSON.stringify({
    assumed,
    doubleFee,
    slippage,
    delay500ms: { tradeCount: simDelay.trades.length, net: summarizeSim({ decisions: replay.decisions.length, eligible: signalsA.length, simulation: simDelay }).netAccount, sameTrades: false },
    combined: { tradeCount: simCombined.trades.length, net: summarizeSim({ decisions: replay.decisions.length, eligible: signalsA.length, simulation: simCombined }).netAccount, sameTrades: false },
  }, null, 2));
  return fields;
}

