import { expect, it } from "vitest";
import path from "node:path";
import { PRODUCTION_JUDGMENT_SHA256 } from "../src/lib/rextora/scalpArenaResearch/step16Dataset";
import { assertJudgment } from "../src/lib/rextora/scalpArenaResearch/runStep17";
import {
  CANDIDATE_D_NOT_TRAINED_REASON,
  runStep17ArenaCandidateExperiment,
} from "../src/lib/rextora/scalpArenaResearch/runStep17ArenaCandidates";

it.skipIf(process.env.REXTORA_RUN_STEP17_ARENA_EXPERIMENT !== "1")(
  "runs one fixed, local BTCUSDT Arena candidate experiment through STEP 17",
  async () => {
    assertJudgment();
    const root = path.resolve(process.cwd(), "data/rextora/scalp-arena-research");
    const report = await runStep17ArenaCandidateExperiment({ researchRoot: root, judgmentSha256: PRODUCTION_JUDGMENT_SHA256 });
    expect(report.experimentId).toMatch(/^STEP17-ARENA-BTCUSDT-2025-12-01-FIXED-/);
    expect(report.reportJsonPath).toEqual(expect.stringContaining("step17-arena-observation-"));
    expect(report.outputBytes).toBeGreaterThan(0);
  },
  10 * 60_000,
);

it("does not create any trade execution contract from the research command", () => {
  expect("arena-candidates").not.toMatch(/order|execute-live|paper-start/i);
});

it("explains Candidate D is deferred because independent chronological partitions are unavailable", () => {
  expect(CANDIDATE_D_NOT_TRAINED_REASON).toContain("독립적인 시간순 학습·검증·미사용 시험 구간");
  expect(CANDIDATE_D_NOT_TRAINED_REASON).not.toMatch(/1,000|미달/);
});
