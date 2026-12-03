/**
 * Global Vitest isolation for Rextora runtime stores.
 * Runs before every test file. Each Vitest worker gets a unique temp root.
 *
 * Production checkout data/rextora is never the writable default.
 * Specific overrides (REXTORA_STRATEGIES_DIR, etc.) still win when tests set them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

const DATA_KEY = "REXTORA_DATA_DIR";
const STRATEGIES_KEY = "REXTORA_STRATEGIES_DIR";
const originalDataRoot = process.env[DATA_KEY];
const originalStrategiesRoot = process.env[STRATEGIES_KEY];
const explicitRootsAreForIsolatedTest =
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT === "1";

const workerKey =
  process.env.VITEST_POOL_ID ??
  process.env.VITEST_WORKER_ID ??
  `${process.pid}`;

const explicitDataRoot = explicitRootsAreForIsolatedTest
  ? process.env[DATA_KEY]?.trim() || null
  : null;
const explicitStrategiesRoot = explicitRootsAreForIsolatedTest
  ? process.env[STRATEGIES_KEY]?.trim() || null
  : null;
const ownedDataRoot = explicitDataRoot
  ? null
  : fs.mkdtempSync(path.join(os.tmpdir(), `rextora-data-w${workerKey}-`));
const dataRoot = explicitDataRoot ?? ownedDataRoot!;
const strategiesRoot = explicitStrategiesRoot ?? path.join(dataRoot, "strategies");
fs.mkdirSync(strategiesRoot, { recursive: true });

process.env[DATA_KEY] = dataRoot;
process.env[STRATEGIES_KEY] = strategiesRoot;

afterAll(() => {
  try {
    if (process.env[DATA_KEY] === dataRoot) {
      if (originalDataRoot === undefined) delete process.env[DATA_KEY];
      else process.env[DATA_KEY] = originalDataRoot;
    }
    if (process.env[STRATEGIES_KEY] === strategiesRoot) {
      if (originalStrategiesRoot === undefined) delete process.env[STRATEGIES_KEY];
      else process.env[STRATEGIES_KEY] = originalStrategiesRoot;
    }
  } finally {
    if (ownedDataRoot) fs.rmSync(ownedDataRoot, { recursive: true, force: true });
  }
});
