import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { buildStorageSummary, lastStorageSummaryProfile, storageInventorySettled, takeTrialFileStatCount } from "../src/lib/rextora/strategySearch/storageSummary";

it("measures isolated cold and warm storage summaries", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "results-v6-storage-"));
  try {
    const dir = path.join(root, "trials", "fixture");
    fs.mkdirSync(dir, { recursive: true });
    for (let i=0; i<100; i++) fs.writeFileSync(path.join(dir, `trial-${i}.json`), "{}");
    takeTrialFileStatCount();
    const results = [];
    for (const phase of ["cold", "warm"]) {
      const start = performance.now();
      const summary = await buildStorageSummary({ rootDir: root, fillInBackground: false });
      results.push({ phase, ms: +(performance.now()-start).toFixed(2), stats: takeTrialFileStatCount(), profile: lastStorageSummaryProfile() });
      expect(summary.totalJobs).toBeGreaterThanOrEqual(0);
    }
    console.info("isolated storage timings", JSON.stringify(results));
  } finally {
    await storageInventorySettled();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
