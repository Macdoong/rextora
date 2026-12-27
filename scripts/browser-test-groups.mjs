import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const E2E_DIR = path.join(ROOT, "tests/e2e");
const MANIFEST_PATH = path.join(ROOT, "scripts/browser-test-manifest.json");

const VALID_CLASSIFICATIONS = new Set([
  "REQUIRED_ISOLATED_RELEASE",
  "REQUIRED_PRODUCTION_ACCEPTANCE",
  "REQUIRED_DEPLOYMENT_ACCEPTANCE",
  "HISTORICAL_NON_RELEASE",
  "DIAGNOSTIC_ONLY",
]);

function walkSpecs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSpecs(full));
    else if (entry.name.endsWith(".spec.ts")) out.push(path.relative(ROOT, full).replaceAll(path.sep, "/"));
  }
  return out.sort();
}

export function loadAndValidateBrowserManifest() {
  const diskSpecs = walkSpecs(E2E_DIR);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const entries = manifest.specs ?? [];
  const seen = new Set();
  const duplicates = [];
  const invalidClassifications = [];
  const missingMetadata = [];
  const counts = {};

  for (const entry of entries) {
    if (seen.has(entry.path)) duplicates.push(entry.path);
    seen.add(entry.path);
    if (!VALID_CLASSIFICATIONS.has(entry.classification)) {
      invalidClassifications.push({ path: entry.path, classification: entry.classification });
    }
    if (!entry.rationale || !entry.requiredEnvironment || !entry.workflow || !entry.config) {
      missingMetadata.push(entry.path);
    }
    counts[entry.classification] = (counts[entry.classification] || 0) + 1;
  }

  const diskSet = new Set(diskSpecs);
  const missingFromManifest = diskSpecs.filter((p) => !seen.has(p));
  const extraInManifest = [...seen].filter((p) => !diskSet.has(p));
  const valid =
    duplicates.length === 0 &&
    invalidClassifications.length === 0 &&
    missingMetadata.length === 0 &&
    missingFromManifest.length === 0 &&
    extraInManifest.length === 0;

  return {
    valid,
    schemaVersion: manifest.schemaVersion,
    policyStatus: manifest.policyStatus,
    totalDiscoveredSpecs: diskSpecs.length,
    classifiedSpecs: entries.length,
    unclassifiedSpecs: missingFromManifest.length,
    duplicates,
    invalidClassifications,
    missingMetadata,
    missingFromManifest,
    extraInManifest,
    counts,
    productionOnlyPending: entries.filter((e) => e.classification === "REQUIRED_PRODUCTION_ACCEPTANCE").map((e) => e.path),
    deploymentOnlyPending: entries.filter((e) => e.classification === "REQUIRED_DEPLOYMENT_ACCEPTANCE").map((e) => e.path),
    requiredIsolatedSpecs: entries.filter((e) => e.classification === "REQUIRED_ISOLATED_RELEASE"),
  };
}

function runIsolatedRelease() {
  const result = loadAndValidateBrowserManifest();
  if (!result.valid) {
    console.error("BROWSER_RELEASE_MANIFEST_VALIDATED=NO");
    console.error(JSON.stringify(result, null, 2));
    process.exit(1);
  }
  const blockedRequired = result.requiredIsolatedSpecs.filter((s) => s.executionMode === "environment_blocked");
  if (blockedRequired.length > 0) {
    console.error("ENVIRONMENT_BLOCKED_REQUIRED_ISOLATED_SPECS=" + blockedRequired.map((s) => s.path).join(","));
    process.exit(1);
  }
  const unhandledRequired = result.requiredIsolatedSpecs.filter(
    (s) => s.config !== "playwright.config.ts" && s.config !== "tests/e2e/phase07ib.config.ts",
  );
  if (unhandledRequired.length > 0) {
    console.error("UNHANDLED_REQUIRED_ISOLATED_CONFIGS=" + unhandledRequired.map((s) => `${s.path}:${s.config}`).join(","));
    process.exit(1);
  }
  const defaultSpecs = result.requiredIsolatedSpecs
    .filter((s) => s.config === "playwright.config.ts")
    .map((s) => s.path);
  const phase07ibSpecs = result.requiredIsolatedSpecs
    .filter((s) => s.config === "tests/e2e/phase07ib.config.ts");

  const env = { ...process.env };
  const tmpEvidence = fs.mkdtempSync("/tmp/rextora-e2e-isolated-");
  env.PHASE07I_EVIDENCE_DIR = path.join(tmpEvidence, "phase07i");
  fs.mkdirSync(env.PHASE07I_EVIDENCE_DIR, { recursive: true });
  env.REXTORA_E2E_OUTPUT_ROOT = path.join(tmpEvidence, "pw-default");
  fs.mkdirSync(env.REXTORA_E2E_OUTPUT_ROOT, { recursive: true });

  console.log(`RUNNING_DEFAULT_ISOLATED_SPECS=${defaultSpecs.length}`);
  const r1 = spawnSync("npx", ["playwright", "test", ...defaultSpecs, "--reporter=list", "--trace=retain-on-failure"], {
    stdio: "inherit",
    env,
  });
  let exitCode = r1.status ?? 1;

  for (const spec of phase07ibSpecs) {
    const p07Data = path.join(tmpEvidence, "p07ib-data");
    const p07Ev = path.join(tmpEvidence, "p07ib-evidence");
    const p07Out = path.join(tmpEvidence, "p07ib-output");
    fs.mkdirSync(path.join(p07Data, "strategies"), { recursive: true });
    fs.mkdirSync(path.join(p07Data, "strategy-search"), { recursive: true });
    fs.mkdirSync(p07Ev, { recursive: true });
    fs.mkdirSync(p07Out, { recursive: true });
    console.log(`RUNNING_DEDICATED_SPEC=${spec.path}`);
    const r2 = spawnSync("npx", ["playwright", "test", "--config=tests/e2e/phase07ib.config.ts", `--output=${p07Out}`, "--reporter=list"], {
      stdio: "inherit",
      env: {
        ...process.env,
        REXTORA_PHASE07IB_DATA_ROOT: p07Data,
        REXTORA_PHASE07IB_EVIDENCE_DIR: p07Ev,
        REXTORA_PHASE07IB_TELEMETRY_FILE: path.join(p07Ev, "telemetry.jsonl"),
      },
    });
    if ((r2.status ?? 1) !== 0) exitCode = r2.status ?? 1;
  }

  fs.rmSync(tmpEvidence, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "test-results"), { recursive: true, force: true });
  process.exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const cmd = process.argv[2] ?? "inventory";
  if (cmd === "inventory" || cmd === "validate") {
    const res = loadAndValidateBrowserManifest();
    const { requiredIsolatedSpecs, ...summary } = res;
    console.log(JSON.stringify({
      ...summary,
      requiredIsolatedSpecCount: requiredIsolatedSpecs.length,
      requiredIsolatedDefaultCount: requiredIsolatedSpecs.filter((s) => s.config === "playwright.config.ts").length,
      requiredIsolatedDedicatedCount: requiredIsolatedSpecs.filter((s) => s.config !== "playwright.config.ts").length,
    }, null, 2));
    console.log(`BROWSER_RELEASE_MANIFEST_VALIDATED=${res.valid ? "YES" : "NO"}`);
    process.exit(res.valid ? 0 : 1);
  } else if (cmd === "release-isolated") {
    runIsolatedRelease();
  } else {
    console.error(`Unknown command: ${cmd}. Use inventory | validate | release-isolated.`);
    process.exit(2);
  }
}
