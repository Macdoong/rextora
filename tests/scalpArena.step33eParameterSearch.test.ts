import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import {
  STEP17_ARENA_SEARCH_VERSION,
  generateArenaSearchCandidates,
  readExistingArenaSearchTrials,
} from "../src/lib/rextora/scalpArenaResearch/runStep17ArenaParameterSearch";

describe("STEP 33-E bounded Arena formula search identity", () => {
  it("generates deterministic unique candidates inside the supported horizon and count budget", () => {
    const first = generateArenaSearchCandidates({ count: 16, seed: 330501, jobId: "step33e-test-job" });
    const second = generateArenaSearchCandidates({ count: 16, seed: 330501, jobId: "step33e-test-job" });
    const hashes = new Set(first.map((candidate) => candidate.paramsHash));

    expect(hashes.size).toBe(16);
    expect(second.map((candidate) => candidate.paramsHash)).toEqual(first.map((candidate) => candidate.paramsHash));
    expect(first.every((candidate) => [5, 15, 30, 60, 120].includes(candidate.parameters.momentumHorizonSeconds))).toBe(true);
    expect(() => generateArenaSearchCandidates({ count: 101, seed: 1, jobId: "step33e-test-job" })).toThrow(/between 1 and 100/);
  });

  it("skips parameter hashes recorded in earlier search reports", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "step33e-search-history-"));
    try {
      const prior = generateArenaSearchCandidates({ count: 5, seed: 91, jobId: "step33e-prior-job" });
      fs.writeFileSync(path.join(directory, "step17-arena-parameter-search-prior.json"), JSON.stringify({
        search: { version: STEP17_ARENA_SEARCH_VERSION, candidates: prior.map(({ paramsHash, parameters }) => ({ paramsHash, parameters })) },
      }));
      const history = readExistingArenaSearchTrials(directory);
      const next = generateArenaSearchCandidates({ count: 5, seed: 91, existingHashes: history.hashes, jobId: "step33e-next-job" });

      expect(history.hashes.size).toBe(5);
      expect(next.every((candidate) => !history.hashes.has(candidate.paramsHash))).toBe(true);
      expect(new Set(next.map((candidate) => candidate.paramsHash)).size).toBe(5);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("fails closed if a prior report's parameter hash does not match its definition", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "step33e-search-corrupt-history-"));
    try {
      const candidate = generateArenaSearchCandidates({ count: 1, seed: 19, jobId: "step33e-corrupt-job" })[0]!;
      fs.writeFileSync(path.join(directory, "step17-arena-parameter-search-corrupt.json"), JSON.stringify({
        search: { version: STEP17_ARENA_SEARCH_VERSION, candidates: [{ paramsHash: "000000000000", parameters: candidate.parameters }] },
      }));
      expect(() => readExistingArenaSearchTrials(directory)).toThrow(/HASH_MISMATCH/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses the same canonical parameter hash as Strategy Search identity", () => {
    const candidate = generateArenaSearchCandidates({ count: 1, seed: 5150, jobId: "step33e-hash-job" })[0]!;
    expect(candidate.paramsHash).toBe(computeParamsHash({ version: STEP17_ARENA_SEARCH_VERSION, ...candidate.parameters }));
  });
});
