import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TESTS_DIR = path.join(ROOT, "tests");
const REPORTS_DIR = process.env.REXTORA_TEST_REPORTS_DIR || "/tmp/m3-verify";

/**
 * Group C: Historical Artifact & Forensic Verification
 *
 * These 26 files explicitly read .gitignore'd repository-root production snapshots
 * (data/rextora/strategy-search/*, data/rextora/backtests/*, etc.) that are NOT
 * committed to Git and are unavailable in clean checkouts/CI.
 *
 * Each entry preserves its exact original verification purpose and names the
 * Group A/B/D test(s) that independently verify the corresponding current
 * release-critical invariant without relying on untracked historical files.
 */
export const GROUP_C_HISTORICAL = {
  "tests/backtestCostAssumptionsDiagnosis.test.ts":
    "Reads untracked repo-root production backtest report provenance; current cost assumptions verified by Group A backtest/cost tests.",
  "tests/candleDataPolicyVerification.test.ts":
    "Reads data/rextora/strategy-search/index.json historical candle policy snapshot; current candle loading verified by Group A/B kline tests.",
  "tests/isolatedDetailedArtifact.test.ts":
    "Reads historical candidate 1017 artifact snapshot; current detail artifact persistence verified by Group A research tests.",
  "tests/isolatedDetailedSafety.test.ts":
    "Reads data/rextora/strategy-search/trials/search_87893b96-.../00001017.json; current read-only/safety boundaries verified by Group A/B tests.",
  "tests/paperAgentApprovalAuthority.test.ts":
    "Reads historical VERIFY_PAPER2 production session snapshot; current paper/agent approval authority verified by Group A paper/agent tests.",
  "tests/paperDurableEquityAndPatternWarmup.test.ts":
    "Reads untracked data/rextora production paper snapshots; current paper equity/warmup verified by Group A paper tests.",
  "tests/paperRuntimeContinuityAndWarmupDiagnosis.test.ts":
    "Reads untracked data/rextora production paper snapshots; current paper runtime continuity verified by Group A paper tests.",
  "tests/paperSafeCandleTimeSemantics.test.ts":
    "Reads untracked data/rextora production paper snapshots; current candle time semantics verified by Group A paper tests.",
  "tests/queuedContinuationRuntime.test.ts":
    "Reads data/rextora/strategy-search/index.json historical queued job snapshot; current job runner verified by Group D strategySearchJobRunner.",
  "tests/queuedContinuationRuntimeDiagnosis.test.ts":
    "Reads data/rextora/strategy-search/index.json forensic diagnosis snapshot; current continuation logic verified by Group A/D search tests.",
  "tests/queuedDeadlineReachedDiagnosis.test.ts":
    "Reads data/rextora/strategy-search/index.json deadline forensic snapshot; current deadline handling verified by Group A/D search tests.",
  "tests/queuedDeadlineReachedHistoricalDryRun.test.ts":
    "Reads data/rextora/strategy-search/index.json historical dry-run snapshot; current job lifecycle verified by Group D strategySearchJobRunner.",
  "tests/queuedDeadlineReachedPrevention.test.ts":
    "Reads data/rextora/strategy-search/jobs/search_0c286c6a-...json snapshot; current prevention invariants verified by Group A/D search tests.",
  "tests/researchActiveIndexInvariant.test.ts":
    "Reads data/rextora/strategy-search/index.json historical active-index invariant; current index integrity verified by Group A search store tests.",
  "tests/researchIndexReconciliationDryRun.test.ts":
    "Reads data/rextora/strategy-search/index.json reconciliation snapshot; current index reconciliation verified by Group A search store tests.",
  "tests/researchInterruptedRecoveryUi.test.tsx":
    "Reads data/rextora/strategy-search/index.json interrupted-job UI snapshot; current UI recovery verified by Group A search UI tests.",
  "tests/researchInterruptedRecoveryUiDiagnosis.test.ts":
    "Reads data/rextora/strategy-search/index.json interrupted-job diagnosis snapshot; current recovery logic verified by Group A search tests.",
  "tests/researchLifecycleResidualInventory.test.ts":
    "Reads data/rextora/strategy-search/index.json residual inventory snapshot; current lifecycle verified by Group A search tests.",
  "tests/researchP2FinalCloseout.test.ts":
    "Reads data/rextora/strategy-search/index.json P2 closeout snapshot; current closeout behavior verified by Group A search tests.",
  "tests/researchRankingAuthorityContract.test.ts":
    "Reads historical SAFE/Pattern trial snapshots for ranking authority; current ranking separation verified by Group A strategySearch tests.",
  "tests/researchRankingIdentityContract.test.ts":
    "Reads historical SAFE/Pattern trial snapshots for ranking identity; current ranking identity verified by Group A strategySearch tests.",
  "tests/researchStartupResumeDefaultZero.test.ts":
    "Reads data/rextora/strategy-search/index.json startup-resume snapshot; current default-zero policy verified by Group A/D search tests.",
  "tests/researchStartupResumePolicyDiagnosis.test.ts":
    "Reads data/rextora/strategy-search/index.json startup-resume diagnosis snapshot; current resume policy verified by Group A/D search tests.",
  "tests/staleQueuedJobForensic.test.ts":
    "Reads data/rextora/strategy-search/index.json stale queued job forensic snapshot; current stale handling verified by Group A/D search tests.",
  "tests/strategySearchCompletedDeepFix.test.tsx":
    "Reads data/rextora/strategy-search/jobs/search_c4b1f702-...json completed job snapshot; current completed UI verified by Group A search UI tests.",
  "tests/strategySearchIndexUpdatedAtContract.test.ts":
    "Reads data/rextora/strategy-search/index.json updatedAt contract snapshot; current updatedAt updates verified by Group A search store tests.",
};

function discoverTestFiles(dir = TESTS_DIR, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      discoverTestFiles(full, out);
    } else if (/\.test\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      out.push(path.relative(ROOT, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

function isContractFile(rel) {
  return /(binance|openai|gemini|telegram|provider|externalSideEffect)/i.test(rel);
}

function isPlatformFile(rel) {
  return /(nftBoundary|processRecovery|LockRecovery|harness|Worker|JobRunner|Persistence|DefaultRoot|runtimePaths|storageAudit|backtestToolRecovery|backtestExecutionIdentity|strategyStoreLock)/i.test(
    rel,
  );
}

function buildGroups() {
  const all = discoverTestFiles();
  const historicalSet = new Set(Object.keys(GROUP_C_HISTORICAL));
  const groups = {
    core: [],
    contracts: [],
    historical: [],
    platform: [],
  };
  const assigned = new Set();

  for (const file of all) {
    if (historicalSet.has(file)) {
      groups.historical.push(file);
    } else if (isContractFile(file)) {
      groups.contracts.push(file);
    } else if (isPlatformFile(file)) {
      groups.platform.push(file);
    } else {
      groups.core.push(file);
    }
    assigned.add(file);
  }

  const missingFromDisk = [...historicalSet].filter((f) => !assigned.has(f));
  const totalAssigned =
    groups.core.length +
    groups.contracts.length +
    groups.historical.length +
    groups.platform.length;

  return { all, groups, missingFromDisk, totalAssigned };
}

function checkNewSkipDirectives() {
  try {
    const diff = execSync("git diff -U0 -- tests/", {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const added = diff
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .filter((line) => /\b(it|test|describe)\.(skip|only)\b/.test(line));
    return added;
  } catch {
    return [];
  }
}

function runInventory() {
  const { all, groups, missingFromDisk, totalAssigned } = buildGroups();
  const newSkips = checkNewSkipDirectives();
  const summary = {
    totalFilesOnDisk: all.length,
    totalAssigned,
    missingFromDisk,
    counts: {
      groupA_core: groups.core.length,
      groupB_contracts: groups.contracts.length,
      groupC_historical: groups.historical.length,
      groupD_platform: groups.platform.length,
    },
    newSkipDirectives: newSkips,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (missingFromDisk.length > 0 || totalAssigned !== all.length) {
    console.error("INVENTORY_RECONCILIATION=FAIL");
    process.exit(1);
  }
  if (newSkips.length > 0) {
    console.error("NEW_SKIP_DIRECTIVES_DETECTED:", newSkips);
    process.exit(1);
  }
  console.log("TEST_INVENTORY_RECONCILIATION=PASS");
}

function runVitestGroup(name, files) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const outPath = path.join(REPORTS_DIR, `group-${name}.json`);
  const listPath = path.join(REPORTS_DIR, `group-${name}-files.txt`);
  fs.writeFileSync(listPath, files.join("\n") + "\n", "utf8");
  const start = Date.now();
  const args = [
    path.join(ROOT, "node_modules", "vitest", "vitest.mjs"),
    "run",
    "--maxWorkers=1",
    "--no-file-parallelism",
    "--reporter=default",
    "--reporter=json",
    `--outputFile=${outPath}`,
    ...files,
  ];
  const res = spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env },
  });
  const durationMs = Date.now() - start;
  let stats = {
    group: name,
    files: files.length,
    passedSuites: 0,
    failedSuites: 0,
    passedTests: 0,
    failedTests: 0,
    skippedTests: 0,
    durationMs,
    exitCode: res.status ?? 1,
    reportPath: outPath,
  };
  if (fs.existsSync(outPath)) {
    try {
      const json = JSON.parse(fs.readFileSync(outPath, "utf8"));
      stats.passedSuites = json.numPassedTestSuites ?? 0;
      stats.failedSuites = json.numFailedTestSuites ?? 0;
      stats.passedTests = json.numPassedTests ?? 0;
      stats.failedTests = json.numFailedTests ?? 0;
      stats.skippedTests = json.numPendingTests ?? 0;
      stats.files = json.numTotalTestSuites ? files.length : files.length;
    } catch {
      /* leave defaults */
    }
  }
  console.log(`GROUP_${name.toUpperCase()}_SUMMARY=${JSON.stringify(stats)}`);
  return stats;
}

async function runLivePublic() {
  const start = Date.now();
  const url = "https://fapi.binance.com/fapi/v1/ticker/price?symbol=BTCUSDT";
  const res = await fetch(url, { method: "GET", headers: { Accept: "application/json" } });
  const body = await res.text();
  const durationMs = Date.now() - start;
  const summary = {
    group: "live-public",
    endpoint: url,
    httpStatus: res.status,
    durationMs,
    hasPrice: body.includes('"price"'),
  };
  console.log(`GROUP_LIVE_PUBLIC_SUMMARY=${JSON.stringify(summary)}`);
  if (res.status !== 200 || !summary.hasPrice) {
    process.exit(1);
  }
}

async function main() {
  const cmd = process.argv[2] || "inventory";
  const { groups } = buildGroups();

  if (cmd === "inventory") {
    runInventory();
    return;
  }
  if (cmd === "core" || cmd === "contracts" || cmd === "historical" || cmd === "platform") {
    const stats = runVitestGroup(cmd, groups[cmd]);
    process.exit(stats.exitCode);
  }
  if (cmd === "live-public") {
    await runLivePublic();
    return;
  }
  if (cmd === "release") {
    runInventory();
    console.log(
      `HISTORICAL_GROUP_C_NOTICE=${groups.historical.length} historical-only snapshot files excluded from required CI gate (run 'npm run test:historical' separately; NOT represented as PASS).`,
    );
    const results = [];
    for (const key of ["contracts", "platform", "core"]) {
      const stats = runVitestGroup(key, groups[key]);
      results.push(stats);
    }
    const failed = results.filter((r) => r.exitCode !== 0 || r.failedTests > 0);
    console.log(`RELEASE_REQUIRED_RESULTS=${JSON.stringify(results)}`);
    if (failed.length > 0) {
      console.error("FULL_REQUIRED_REGRESSION_RESULT=FAIL");
      process.exit(1);
    }
    console.log("FULL_REQUIRED_REGRESSION_RESULT=PASS");
    return;
  }
  console.error(`Unknown test-groups command: ${cmd}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
