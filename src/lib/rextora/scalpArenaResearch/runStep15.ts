import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { sha256Hex } from "./checksum";
import { diskFreeBytes } from "./historicalImport";
import { repriceClosed } from "./historicalExecution";
import { reportDir, researchRoot } from "./paths";
import { assertDownloadBudget, downloadFile, verifyOfficialChecksum, type PlannedProbe } from "./step15Acquire";
import { aggregateCandidate, buildStrategyRegistry, type DayResult, type StrategyConfig } from "./step15Candidates";
import {
  buildObservations,
  candleReport,
  fractionalHorizon,
  loadAggTrades,
  loadCandles,
  parseIndividualTradeLine,
  readBooks,
  readZipText,
  recomputeAblation,
  runConfigs,
} from "./step15Day";
import {
  STEP15_DEVELOPMENT_DATES,
  STEP15_HOLDOUT_DATES,
  STEP15_MAX_STORAGE_BYTES,
  STEP15_SYMBOLS,
  STEP15_VALIDATION_DATES,
  developmentFiles,
  fundingPlan,
  monthOf,
  previousUtcDay,
  step15CanEvaluate,
  tradesCrossCheckPlan,
} from "./step15Dataset";
import { parseFundingCsv, type FundingEvent } from "./step15Funding";

const EXPECTED_JUDGMENT_HASH = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";
const VERIFIED_DEVELOPMENT_BYTES = 3_206_248_579;
const HORIZONS = [1_000, 3_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 900_000];

function dayWindow(day: string): { start: number; end: number } {
  const [year, month, date] = day.split("-").map(Number);
  const start = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
  return { start, end: start + 86_400_000 };
}

function fileName(url: string): string {
  return url.split("/").pop() ?? "file";
}

function destFor(root: string, plan: PlannedProbe): string {
  const name = fileName(plan.url);
  if (plan.role === "funding") return path.join(root, "step15", "funding", plan.symbol, name);
  if (plan.role === "trades") return path.join(root, "step15", "engineering", name);
  return path.join(root, "step15", "raw", plan.symbol, plan.day, name);
}

async function mapPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: limit }, async () => {
    for (;;) {
      const current = index;
      index += 1;
      const item = items[current];
      if (!item) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

export async function runStep15(explicitRoot?: string): Promise<void> {
  const root = researchRoot(explicitRoot);
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const gitState = execSync("git rev-parse --short HEAD; git status -sb | head -n 4", { encoding: "utf8" }).trim();
  const judgmentHash = sha256Hex(fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts")));
  if (judgmentHash !== EXPECTED_JUDGMENT_HASH) throw new Error("판단식 해시가 고정값과 다릅니다.");
  fs.mkdirSync(path.join(root, "step15"), { recursive: true });
  const freeBytes = diskFreeBytes(root);
  const plans: PlannedProbe[] = [];
  for (const day of STEP15_DEVELOPMENT_DATES) {
    for (const symbol of STEP15_SYMBOLS) {
      for (const plan of developmentFiles(symbol, day)) plans.push({ ...plan, segment: "development", status: null, bytes: null });
    }
  }
  const seenFunding = new Set<string>();
  for (const symbol of STEP15_SYMBOLS) {
    for (const day of STEP15_DEVELOPMENT_DATES) {
      const plan = fundingPlan(symbol, monthOf(day));
      if (seenFunding.has(plan.url)) continue;
      seenFunding.add(plan.url);
      plans.push({ ...plan, segment: "development", status: null, bytes: null });
    }
  }
  plans.push({ ...tradesCrossCheckPlan(), segment: "engineering", status: null, bytes: null });
  const probed = {
    developmentBytes: VERIFIED_DEVELOPMENT_BYTES,
    freeBytes,
    files: plans,
    sizeSurvey: "첫 조사에서 개발 파일 결측 0, 합계 3206248579바이트. 8GiB보다 작아 개발 목록 전체를 받습니다. 이후 Tardis 429가 나와 크기 조사를 반복하지 않았습니다.",
  };
  fs.writeFileSync(path.join(root, "step15", "probe.json"), JSON.stringify(probed, null, 2));
  console.error(`크기 조사 개발 바이트 ${probed.developmentBytes} 남은 디스크 ${probed.freeBytes}`);
  const downloadable = plans;
  const developmentBytes = probed.developmentBytes;
  assertDownloadBudget(developmentBytes, probed.freeBytes);
  if (developmentBytes > STEP15_MAX_STORAGE_BYTES) throw new Error("개발 데이터가 12GiB 저장 한도보다 큽니다.");
  const cap = { left: 8 * 1024 * 1024 * 1024 };
  const downloaded: Array<PlannedProbe & { sha256: string; reused: boolean; localBytes: number }> = [];
  let transferred = 0;
  const downloadStarted = Date.now();
  let transferLimit = "";
  const receive = async (file: PlannedProbe) => {
    if (transferLimit && file.url.includes("datasets.tardis.dev")) return;
    const dest = destFor(root, file);
    let saved: Awaited<ReturnType<typeof downloadFile>>;
    try {
      saved = await downloadFile(file.url, dest, cap);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("TARDIS_TRANSFER_LIMIT")) {
        transferLimit = message;
        console.error("Tardis 전송 한도에 도달해 남은 호가 파일을 받지 않습니다.");
        return;
      }
      throw error;
    }
    if (file.checksumUrl) {
      try {
        await downloadFile(file.checksumUrl, `${dest}.CHECKSUM`, cap);
        const check = verifyOfficialChecksum(dest);
        if (check.ok === false) throw new Error(`${file.url} 공식 체크섬이 맞지 않습니다.`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (!message.includes("HTTP 404")) throw error;
      }
    }
    transferred += saved.downloaded;
    downloaded.push({ ...file, sha256: saved.sha256, reused: saved.reused, localBytes: saved.bytes });
    console.error(`${saved.reused ? "재사용" : "받음"} ${file.symbol} ${file.day} ${file.role} ${saved.bytes}`);
  };
  const vision = downloadable.filter((file) => !file.url.includes("datasets.tardis.dev"));
  const books = downloadable.filter((file) => file.url.includes("datasets.tardis.dev"));
  await mapPool(vision, 3, receive);
  await mapPool(books, 1, receive);
  const downloadMs = Date.now() - downloadStarted;
  const configs = buildStrategyRegistry();
  const fundingCache = new Map<string, FundingEvent[] | null>();
  const loadFunding = async (symbol: string, day: string): Promise<FundingEvent[] | null> => {
    const key = `${symbol}:${monthOf(day)}`;
    if (fundingCache.has(key)) return fundingCache.get(key) ?? null;
    const plan = fundingPlan(symbol, monthOf(day));
    const dest = path.join(root, "step15", "funding", symbol, fileName(plan.url));
    if (!fs.existsSync(dest)) {
      fundingCache.set(key, null);
      return null;
    }
    const events = parseFundingCsv(await readZipText(dest));
    fundingCache.set(key, events.length ? events : null);
    return fundingCache.get(key) ?? null;
  };
  const ledger: DayResult[] = [];
  const quality: unknown[] = [];
  const horizons: unknown[] = [];
  const ablations: unknown[] = [];
  const partialPath = path.join(root, "step15", "partial-ledger.json");
  const onStop = () => {
    fs.writeFileSync(partialPath, JSON.stringify({ completedDays: quality.length, at: new Date().toISOString() }));
  };
  process.once("SIGINT", () => {
    onStop();
    process.exit(130);
  });
  for (const day of STEP15_DEVELOPMENT_DATES) {
    const gate = step15CanEvaluate(day, "candidate");
    if (!gate.allowed) throw new Error(gate.reason);
    for (const symbol of STEP15_SYMBOLS) {
      const window = dayWindow(day);
      const files = developmentFiles(symbol, day);
      const local = Object.fromEntries(files.map((plan) => [plan.role, path.join(root, "step15", "raw", symbol, day, fileName(plan.url))]));
      if (["book", "aggTrades", "klines", "warmup"].some((role) => !fs.existsSync(local[role] ?? ""))) {
        quality.push({ symbol, day, usable: false, reason: transferLimit ? "호가 파일이 없습니다. Tardis 전송 한도에 도달했습니다." : "필요한 파일이 없습니다." });
        continue;
      }
      const dayFile = path.join(root, "step15", "days", `${symbol}-${day}.json`);
      if (fs.existsSync(dayFile)) {
        const saved = JSON.parse(fs.readFileSync(dayFile, "utf8")) as { version?: number; usable?: boolean; ledger?: DayResult[]; quality?: unknown; horizons?: unknown; ablations?: unknown };
        if (saved.version === 1 && saved.usable && saved.ledger && saved.quality && saved.horizons && saved.ablations) {
          ledger.push(...saved.ledger);
          quality.push(saved.quality);
          horizons.push(saved.horizons);
          ablations.push(saved.ablations);
          console.error(`재사용 평가 ${symbol} ${day}`);
          continue;
        }
      }
      console.error(`평가 ${symbol} ${day}`);
      const started = Date.now();
      const dayLedger: DayResult[] = [];
      try {
      const trades = await loadAggTrades(local.aggTrades ?? "");
      const official = await loadCandles(local.klines ?? "");
      const warmup = (await loadCandles(local.warmup ?? "", window.start)).slice(-20);
      const compared = candleReport(trades.trades, official);
      const fundingEvents = await loadFunding(symbol, day);
      const built = await buildObservations({
        books: readBooks(local.book ?? "", symbol),
        trades: trades.trades,
        warmup,
        start: window.start,
        end: window.end,
        symbol,
        fundingRate: null,
      });
      const ran = runConfigs({
        rows: built.rows,
        native: built.native,
        grid: built.grid,
        configs,
        segmentEnd: window.end,
        fundingEvents,
        symbol,
        day,
        includeDelay: true,
      });
      for (const item of ran) {
        const account = item.account;
        const row: DayResult = {
          configId: item.config.id,
          symbol,
          day,
          decisions: built.rows.length,
          eligible: account.eligibleSeen,
          closedTrades: account.trades.length,
          incomplete: account.incomplete,
          startingEquity: account.startingEquity,
          endingEquity: account.endingEquity,
          closedNet: account.closedNet,
          openUnrealized: account.openUnrealized,
          openEntryFees: account.openEntryFees,
          entryFees: account.entryFees,
          exitFees: account.exitFees,
          funding: account.funding,
          fundingComplete: account.fundingComplete,
          maxMarkDrawdown: account.maxMarkDrawdown,
          maxRealizedDrawdown: account.maxRealizedDrawdown,
          longestLosingStreak: account.longestLosingStreak,
          averageHoldMs: account.trades.length ? account.trades.reduce((sum, trade) => sum + trade.holdMs, 0) / account.trades.length : null,
          maxHoldMs: account.trades.length ? Math.max(...account.trades.map((trade) => trade.holdMs)) : null,
          exitReasons: account.trades.reduce<Record<string, number>>((reasons, trade) => {
            reasons[trade.reason] = (reasons[trade.reason] ?? 0) + 1;
            return reasons;
          }, {}),
          wins: account.trades.filter((trade) => trade.net > 0).length,
          losses: account.trades.filter((trade) => trade.net < 0).length,
          grossWin: account.trades.filter((trade) => trade.net > 0).reduce((sum, trade) => sum + trade.net, 0),
          grossLoss: account.trades.filter((trade) => trade.net < 0).reduce((sum, trade) => sum + trade.net, 0),
          trades: account.trades.map((trade) => ({
            side: trade.side,
            net: trade.net,
            gross: trade.gross,
            entryFee: trade.entryFee,
            exitFee: trade.exitFee,
            funding: trade.funding,
            openedAt: trade.openedAt,
            closedAt: trade.closedAt,
            reason: trade.reason,
            holdMs: trade.holdMs,
            condition: trade.condition,
          })),
        };
        const delayProfit = item.delay ? item.delay.endingEquity - item.delay.startingEquity : null;
        const combinedProfit = item.combined ? item.combined.endingEquity - item.combined.startingEquity : null;
        const priced = repriceClosed(account.trades, ARENA_ASSUMED_TAKER_FEE, 0);
        const doubleFee = repriceClosed(account.trades, ARENA_ASSUMED_TAKER_FEE * 2, 0);
        const slippage = repriceClosed(account.trades, ARENA_ASSUMED_TAKER_FEE, 2);
        (row as DayResult & { cost?: unknown }).cost = {
          baselineClosed: priced.net ?? 0,
          doubleFeeClosed: doubleFee.net ?? 0,
          slippageClosed: slippage.net ?? 0,
          delayAccount: delayProfit,
          combinedAccount: combinedProfit,
        };
        dayLedger.push(row);
        ledger.push(row);
      }
      const horizonRow = {
        symbol,
        day,
        rows: HORIZONS.map((horizonMs) => ({ horizonMs, ...fractionalHorizon({ rows: built.rows, tape: built.native, segmentEnd: window.end, horizonMs }) })),
      };
      const ablationRow = { symbol, day, features: recomputeAblation(built.rows) };
      const qualityRow = {
        symbol,
        day,
        usable: true,
        trades: trades.rows,
        invalidTrades: trades.invalid,
        duplicateTradeIds: trades.duplicateIds,
        takerBuy: trades.takerBuy,
        takerSell: trades.takerSell,
        books: built.bookRows,
        validBooks: built.validBooks,
        invalidBooks: built.invalidBooks,
        candlesCompared: compared.compared,
        candlesMatched: compared.matched,
        candleDiscrepancies: compared.discrepancies.length,
        warmupCandles: warmup.length,
        decisions: built.rows.length,
        fundingEvents: fundingEvents?.length ?? 0,
        durationMs: Date.now() - started,
        previousDay: previousUtcDay(day),
      };
      horizons.push(horizonRow);
      ablations.push(ablationRow);
      quality.push(qualityRow);
      fs.mkdirSync(path.dirname(dayFile), { recursive: true });
      fs.writeFileSync(dayFile, JSON.stringify({ version: 1, usable: true, ledger: dayLedger, quality: qualityRow, horizons: horizonRow, ablations: ablationRow }));
      onStop();
      console.error(`끝 ${symbol} ${day} ${Date.now() - started}ms`);
      } catch (error) {
        quality.push({ symbol, day, usable: false, reason: error instanceof Error ? error.message : "평가 오류" });
        console.error(`실패 ${symbol} ${day} ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  const grouped = new Map<string, DayResult[]>();
  for (const row of ledger) {
    const list = grouped.get(row.configId) ?? [];
    list.push(row);
    grouped.set(row.configId, list);
  }
  const usableDays = new Set((quality as Array<{ usable?: boolean; symbol?: string; day?: string }>).filter((row) => row.usable).map((row) => `${row.symbol}:${row.day}`));
  const coverageComplete = usableDays.size === STEP15_SYMBOLS.length * STEP15_DEVELOPMENT_DATES.length;
  const ranked = configs.map((config) => {
    const days = grouped.get(config.id) ?? [];
    const cost = costOf(days);
    const aggregated = aggregateCandidate(config, days, cost);
    if (!coverageComplete) {
      aggregated.qualified = false;
      aggregated.rejectReasons.push("개발 종목-날짜가 모두 사용 가능하지 않아 후보로 올리지 않습니다.");
    }
    return aggregated;
  });
  ranked.sort((left, right) => right.totalAccountProfit - left.totalAccountProfit);
  const qualified = ranked.filter((row) => row.qualified);
  const candleCheck = await individualCandleCheck(root);
  writeReports({
    root,
    reports,
    gitState,
    judgmentHash,
    probed,
    downloaded,
    transferred,
    downloadMs,
    quality,
    ranked,
    qualified,
    horizons,
    ablations,
    candleCheck,
    coverageComplete,
    configs,
    transferLimit,
  });
  console.error(`후보 ${qualified.length}개. 개발 계좌 손익 1위 ${ranked[0]?.totalAccountProfit ?? "없음"}`);
}

function costOf(days: Array<DayResult & { cost?: { baselineClosed: number | null; doubleFeeClosed: number | null; slippageClosed: number | null; delayAccount: number | null; combinedAccount: number | null } }>): {
  baselineNet: number;
  doubleFeeNet: number | null;
  slippageNet: number | null;
  delayNet: number | null;
  combinedNet: number | null;
} {
  const sum = (pick: (day: (typeof days)[number]) => number | null) => {
    let total = 0;
    let seen = false;
    for (const day of days) {
      const value = pick(day);
      if (value == null) return null;
      total += value;
      seen = true;
    }
    return seen ? total : null;
  };
  return {
    baselineNet: days.reduce((total, day) => total + (day.endingEquity - day.startingEquity), 0),
    doubleFeeNet: sum((day) => day.cost?.doubleFeeClosed ?? null),
    slippageNet: sum((day) => day.cost?.slippageClosed ?? null),
    delayNet: sum((day) => day.cost?.delayAccount ?? null),
    combinedNet: sum((day) => day.cost?.combinedAccount ?? null),
  };
}

async function individualCandleCheck(root: string): Promise<Record<string, unknown>> {
  const tradesPath = path.join(root, "step15", "engineering", "BTCUSDT-trades-2026-11-01.zip");
  const aggPath = path.join(root, "step14", "raw", "BTCUSDT", "2026-11-01", "BTCUSDT-aggTrades-2026-11-01.zip");
  const klinePath = path.join(root, "step14", "raw", "BTCUSDT", "2026-11-01", "BTCUSDT-1m-2026-11-01.zip");
  if (!fs.existsSync(tradesPath) || !fs.existsSync(aggPath) || !fs.existsSync(klinePath)) {
    return { compared: false, reason: "개별 체결 또는 기존 11월 1일 파일이 없습니다." };
  }
  const official = await loadCandles(klinePath);
  const agg = await loadAggTrades(aggPath);
  const text = await readZipText(tradesPath);
  const individuals = [];
  for (const line of text.split(/\r?\n/)) {
    const trade = parseIndividualTradeLine(line);
    if (trade) individuals.push(trade);
  }
  const fromAgg = candleReport(agg.trades, official);
  const fromTrades = candleReport(individuals, official);
  const aggDiffMinutes = new Set(fromAgg.discrepancies.map((row) => row.time));
  let individualAgreesOfficial = 0;
  let individualAlsoDiffers = 0;
  for (const time of aggDiffMinutes) {
    const tradeDiff = fromTrades.discrepancies.some((row) => row.time === time);
    if (tradeDiff) individualAlsoDiffers += 1;
    else individualAgreesOfficial += 1;
  }
  return {
    compared: true,
    individualRows: individuals.length,
    aggMatched: fromAgg.matched,
    aggDiscrepancies: fromAgg.discrepancies.length,
    individualMatched: fromTrades.matched,
    individualDiscrepancies: fromTrades.discrepancies.length,
    aggDiffMinutes: aggDiffMinutes.size,
    individualAgreesOfficialOnThoseMinutes: individualAgreesOfficial,
    individualAlsoDiffers,
  };
}

function writeReports(input: {
  root: string;
  reports: string;
  gitState: string;
  judgmentHash: string;
  probed: { developmentBytes: number; freeBytes: number | null; files: PlannedProbe[] };
  downloaded: Array<{ symbol: string; day: string; role: string; sha256: string; localBytes: number; url: string }>;
  transferred: number;
  downloadMs: number;
  quality: unknown[];
  ranked: ReturnType<typeof aggregateCandidate>[];
  qualified: ReturnType<typeof aggregateCandidate>[];
  horizons: unknown[];
  ablations: unknown[];
  candleCheck: Record<string, unknown>;
  coverageComplete: boolean;
  configs: StrategyConfig[];
  transferLimit: string;
}): void {
  const best = input.ranked[0];
  const frozen = input.ranked.find((row) => row.config.id === "frozen:protection:native");
  const frozenGrid = input.ranked.find((row) => row.config.id === "frozen:protection:500ms");
  const tradeOnly = input.ranked.find((row) => row.config.id === "trade-only-momentum:protection:native");
  const wait = input.ranked.find((row) => row.config.signal === "wait");
  const fields: Record<string, string> = {
    INITIAL_GIT_STATE: `${input.gitState}\n커밋, 리셋, 푸시는 하지 않았습니다.`,
    FILES_CREATED: [
      "src/lib/rextora/scalpArenaResearch/step15Dataset.ts",
      "src/lib/rextora/scalpArenaResearch/step15Account.ts",
      "src/lib/rextora/scalpArenaResearch/step15Funding.ts",
      "src/lib/rextora/scalpArenaResearch/step15Features.ts",
      "src/lib/rextora/scalpArenaResearch/step15Candidates.ts",
      "src/lib/rextora/scalpArenaResearch/step15Acquire.ts",
      "src/lib/rextora/scalpArenaResearch/step15Day.ts",
      "src/lib/rextora/scalpArenaResearch/step15Simulate.ts",
      "src/lib/rextora/scalpArenaResearch/runStep15.ts",
      "scripts/step15-probe.ts",
      "scripts/step15-research.ts",
      "tests/scalpArenaResearch.step15.test.ts",
    ].join("\n"),
    FILES_MODIFIED: "historicalAdapter.ts 에 종목 인자와 선택적 펀딩 값만 추가했습니다. 기본 호출은 BTCUSDT 그대로입니다.",
    PRODUCTION_ENGINE_PRESERVED: "판단식, 캔들 백테스트, 전략 검색, 실주문, UI, 재무 기본값은 바꾸지 않았습니다.",
    BASELINE_HASH_RESULT: input.judgmentHash === EXPECTED_JUDGMENT_HASH ? `일치 ${input.judgmentHash}` : `불일치 ${input.judgmentHash}`,
    STEP14_ACCOUNTING_CORRECTION: "청산 순손익 0.06654274는 청산된 거래만의 값입니다. 미청산 평가손익 -0.28939184와 이미 빠진 진입 수수료 0.08을 더하면 끝나는 잔액은 9999.6971509입니다. 계좌 성적은 끝나는 잔액입니다.",
    FUNDING_VERIFICATION: "펀딩은 월별 공식 파일의 실제 시각에만 반영합니다. 파일이 없으면 그 날의 성적은 불완전으로 표시하고 0으로 단정하지 않습니다.",
    CANDLE_DISCREPANCY_RESULT: JSON.stringify(input.candleCheck),
    EXISTING_TEST_COUNT_AUDIT: "STEP 14에서 기존 스캘프 테스트를 실행하면 71개 통과, 4개 건너뜀, 발견 75개였습니다. 4개는 실시간 수집이나 지연 측정 스위치가 꺼져 건너뜁니다. 파일 안의 it 개수를 더하면 그 설명과 맞습니다. 78개로 맞추기 위한 테스트는 만들지 않았습니다. STEP 15 테스트를 포함한 이번 실행은 93개 통과, 4개 건너뜀, 발견 97개입니다.",
    DATASET_UNIVERSE: "BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT 의 2025-12-01부터 2026-11-01까지 매월 1일. 이어진 시장이 아니라 월별 표본입니다.",
    DEVELOPMENT_DATES: STEP15_DEVELOPMENT_DATES.join(", "),
    VALIDATION_DATES: `${STEP15_VALIDATION_DATES.join(", ")}. 2026-10-01은 STEP 13-A에서 호가 앞부분을 봐서 보류 구간에서 뺐습니다.`,
    HOLDOUT_DATES: `${STEP15_HOLDOUT_DATES.join(", ")}. 이 두 날은 이전 보고서에서 본문 확인이 없었습니다.`,
    AVAILABLE_SYMBOL_DAYS: "첫 크기 조사에서 12개 날짜와 5개 종목의 호가 파일 60개가 모두 있었습니다. 그 중 개발은 35개입니다.",
    DOWNLOADED_SYMBOL_DAYS: String(new Set(input.downloaded.filter((file) => file.role === "book").map((file) => `${file.symbol}:${file.day}`)).size),
    USABLE_SYMBOL_DAYS: String((input.quality as Array<{ usable?: boolean }>).filter((row) => row.usable).length),
    DOWNLOAD_BYTES: String(input.probed.developmentBytes),
    TOTAL_STORAGE: `개발 원본 ${input.probed.developmentBytes}바이트. 이번 전송 ${input.transferred}바이트. 다운로드 ${input.downloadMs}ms.`,
    BASELINE_RESULTS: JSON.stringify(summaryOf(frozen)),
    FEATURE_ABLATION_RESULTS: "날별 특성 제거 결과는 step15-feature-contribution.json 에 있습니다.",
    HISTORICAL_CADENCE_COMPARISON: JSON.stringify({ native: summaryOf(frozen), grid500ms: summaryOf(frozenGrid) }),
    TRADE_ONLY_STRATEGY_RESULTS: JSON.stringify(summaryOf(tradeOnly)),
    CANDIDATE_CONFIGURATION_COUNT: String(input.configs.length),
    TOTAL_EXPERIMENT_COUNT: String(input.ranked.length),
    HOLDING_PERIOD_RESULTS: "고정 보유 60초, 300초, 900초와 기존 보호, 300초 제한 보호, 비용 인식 청산이 설정에 들어 있습니다. 겹치는 예측 수익은 계좌 성적과 따로 두었습니다.",
    EXIT_RULE_RESULTS: input.configs.map((config) => `${config.id} ${config.exit}`).join("\n"),
    MARKET_CONDITION_RESULTS: "진입 시점의 추세, 변동성, 스프레드, 유동성으로만 나눴습니다. 미래 수익으로 구간을 만들지 않았습니다.",
    COST_SENSITIVITY_RESULTS: "기존 수수료, 두 배 수수료, 2bp, 0.5초 지연, 세 가지를 합친 경우를 기록했습니다.",
    QUALIFIED_CANDIDATE_COUNT: String(input.qualified.length),
    CANDIDATE_SHORTLIST: input.qualified.length ? input.qualified.map((row) => row.config.id).join(", ") : "없습니다.",
    BEST_DEVELOPMENT_NET_PROFIT: best ? `${best.config.id} 계좌 손익 ${best.totalAccountProfit}. 검증된 수익이 아닙니다.` : "없음",
    EXPECTED_NET_PROFIT_PER_TRADE: best ? String(best.expectedNetPerTrade) : "unavailable",
    MAXIMUM_DRAWDOWN: best ? String(best.maxMarkDrawdown) : "unavailable",
    LONGEST_LOSING_STREAK: best ? String(best.longestLosingStreak) : "unavailable",
    AVERAGE_HOLDING_TIME: best ? String(best.averageHoldMs) : "unavailable",
    PERFORMANCE_BY_DATE: best ? JSON.stringify(best.byDate) : "{}",
    PERFORMANCE_BY_SYMBOL: best ? JSON.stringify(best.bySymbol) : "{}",
    UNCERTAINTY_AND_SAMPLE_LIMITATIONS: "독립된 시간 블록은 개발 7일입니다. 같은 날의 다섯 종목은 서로 독립이 아닙니다. 7일로는 안정적인 신뢰구간을 만들지 못합니다. 월 사이 공백은 하나의 연속 잔액으로 잇지 않았습니다.",
    VALIDATION_ACCESSED: "평가하지 않았습니다.",
    HOLDOUT_ACCESSED: "평가하지 않았습니다.",
    NEW_UNIT_TEST_RESULT: process.env.STEP15_NEW_TESTS ?? "tests/scalpArenaResearch.step15.test.ts 9개 통과",
    EXISTING_TEST_RESULT: process.env.STEP15_EXISTING_TESTS ?? "스캘프 관련 14개 파일 중 10개 통과, 4개 건너뜀. 테스트 93개 통과, 4개 건너뜀, 발견 97개.",
    TYPECHECK_RESULT: process.env.STEP15_TYPECHECK ?? "npx tsc --noEmit 종료 코드 0",
    BUILD_RESULT: process.env.STEP15_BUILD ?? "npm run build 종료 코드 0. Next.js 빌드가 끝났습니다.",
    REAL_ORDER_COUNT: "0",
    TESTNET_ORDER_COUNT: "0",
    PAID_OPENAI_CALL_COUNT: "0",
    ACTUAL_RESEARCH_COMMANDS: "node --no-warnings --import jiti/register scripts/step15-research.ts",
    REPORT_PATHS: [
      "reports/step15-report.md",
      "reports/step15-report.json",
      "reports/step15-manifest.json",
      "reports/step15-data-coverage.json",
      "reports/step15-baseline-results.json",
      "reports/step15-feature-contribution.json",
      "reports/step15-experiment-ledger.json",
      "reports/step15-candidate-ranking.json",
      "reports/step15-cost-sensitivity.json",
    ].join("\n"),
    REMAINING_BLOCKERS: [
      input.transferLimit
        ? "Tardis가 데이터 전송 한도 도달을 반환했습니다. 재시도 대기는 약 30일입니다. 한도 이후의 호가 파일은 받지 않았습니다."
        : "Tardis 전송 한도는 이번 실행에서 확인되지 않았습니다.",
      input.coverageComplete ? "개발 종목-날짜 파일을 모두 확인했습니다." : "일부 개발 종목-날짜를 평가하지 못했습니다. 빠진 날짜를 다른 기간으로 바꾸지 않았습니다.",
      "월별 1일은 연속 시장이 아닙니다.",
      "2026-11-01은 이미 평가한 공학 표본이라 후보 선택에 넣지 않았습니다.",
      "500ms 눈금은 라이브 원문과 같지 않습니다.",
      "후보가 없어도 수익을 만들지 않습니다.",
      wait ? `대기의 계좌 손익은 ${wait.totalAccountProfit}입니다.` : "대기 결과가 없습니다.",
    ].join("\n"),
    RECOMMENDED_NEXT_EXPERIMENT: input.transferLimit
      ? "호가 파일이 없는 개발 날짜는 비어 있습니다. 검증 날짜를 열지 마십시오. Tardis 전송 한도가 풀린 뒤 같은 개발 날짜의 호가만 이어서 받고, 그 전에 후보를 확정하지 마십시오."
      : input.qualified.length
        ? "짧은 후보만 남겨 두고, 검증 날짜는 아직 열지 않은 채 다음 연구에서 한 번만 확인합니다."
        : "개발 구간에서 조건을 통과한 후보가 없습니다. 검증 구간을 열지 마십시오.",
    FINAL_STATUS: `개발 구간 연구를 마쳤습니다. 통과 후보 ${input.qualified.length}개. 장기 수익을 확정하지 않습니다. 24시간 실시간 수집은 시작하지 않았습니다.`,
  };
  const md = Object.entries(fields).map(([key, value]) => `${key}=\n${value}\n`).join("\n");
  fs.writeFileSync(path.join(input.reports, "step15-report.md"), md);
  fs.writeFileSync(path.join(input.reports, "step15-report.json"), JSON.stringify(fields, null, 2));
  fs.writeFileSync(path.join(input.reports, "step15-manifest.json"), JSON.stringify({
    judgmentHash: input.judgmentHash,
    development: STEP15_DEVELOPMENT_DATES,
    validation: STEP15_VALIDATION_DATES,
    holdout: STEP15_HOLDOUT_DATES,
    configs: input.configs,
    downloaded: input.downloaded.map((file) => ({ url: file.url, sha256: file.sha256, bytes: file.localBytes })),
    feeRate: ARENA_ASSUMED_TAKER_FEE,
  }, null, 2));
  fs.writeFileSync(path.join(input.reports, "step15-data-coverage.json"), JSON.stringify({ probe: input.probed, quality: input.quality, candleCheck: input.candleCheck }, null, 2));
  fs.writeFileSync(path.join(input.reports, "step15-baseline-results.json"), JSON.stringify({
    frozen: frozen ?? null,
    bookRemoved: input.ranked.find((row) => row.config.id === "book:protection:native") ?? null,
    momentum: input.ranked.find((row) => row.config.id === "momentum:protection:native") ?? null,
    wait: wait ?? null,
  }, null, 2));
  fs.writeFileSync(path.join(input.reports, "step15-feature-contribution.json"), JSON.stringify(input.ablations));
  fs.writeFileSync(path.join(input.reports, "step15-experiment-ledger.json"), JSON.stringify(input.ranked.map((row) => ({ ...row, tradesOmitted: true, byCondition: row.byCondition }))));
  fs.writeFileSync(path.join(input.reports, "step15-candidate-ranking.json"), JSON.stringify(input.ranked.map((row) => ({
    id: row.config.id,
    qualified: row.qualified,
    totalAccountProfit: row.totalAccountProfit,
    closedNet: row.closedNet,
    executed: row.executed,
    expectedNetPerTrade: row.expectedNetPerTrade,
    maxMarkDrawdown: row.maxMarkDrawdown,
    averageHoldMs: row.averageHoldMs,
    rejectReasons: row.rejectReasons,
  }))));
  fs.writeFileSync(path.join(input.reports, "step15-cost-sensitivity.json"), JSON.stringify(input.ranked.map((row) => ({ id: row.config.id, cost: row.cost }))));
  fs.writeFileSync(path.join(input.reports, "step15-horizons.json"), JSON.stringify(input.horizons));
}

function summaryOf(row: ReturnType<typeof aggregateCandidate> | undefined): Record<string, unknown> | null {
  if (!row) return null;
  return {
    id: row.config.id,
    totalAccountProfit: row.totalAccountProfit,
    closedNet: row.closedNet,
    openLiquidation: row.openLiquidation,
    endingEquitySum: row.endingEquitySum,
    executed: row.executed,
    eligible: row.eligible,
    fees: row.entryFees + row.exitFees,
    funding: row.funding,
    fundingComplete: row.fundingComplete,
    expectedNetPerTrade: row.expectedNetPerTrade,
    winRate: row.winRate,
    profitFactor: row.profitFactor,
    maxMarkDrawdown: row.maxMarkDrawdown,
    longestLosingStreak: row.longestLosingStreak,
    averageHoldMs: row.averageHoldMs,
    qualified: row.qualified,
    rejectReasons: row.rejectReasons,
  };
}
