import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning, getSearchJob } from "../src/lib/rextora/strategySearch/jobStore";
import { previewResearchJobDeletion } from "../src/lib/rextora/strategySearch/deletionSafety";
import { deriveAuthoritativeLifecycle } from "../components/rextora/strategySearch/v5/v5Constants";
import type { StrategySearchJobDetail } from "../components/rextora/strategySearch/types";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

it("persists only an owned completed search as follow-up provenance", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-h04-lineage-"));
  roots.push(rootDir);
  const store = { rootDir, ownerUserId: "h04-owner" };
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  const parent = createStrategySearchJobApi(body, store);
  expect(() => createStrategySearchJobApi({ ...body, parentSearchJobId: parent.id }, store)).toThrow();
  markSearchJobRunning(parent.id, store);
  markSearchJobCompleted(parent.id, store);
  expect(() => createStrategySearchJobApi({ ...body, parentSearchJobId: parent.id }, { ...store, ownerUserId: "other" })).toThrow();
  const child = createStrategySearchJobApi({ ...body, parentSearchJobId: parent.id }, store);
  expect(child.config.parentSearchJobId).toBe(parent.id);
  expect(getSearchJob(child.id, store)?.config.parentSearchJobId).toBe(parent.id);
  expect(previewResearchJobDeletion(parent.id, store).classification).toBe("archive_only");
});

it("does not infer an unobserved preparation or validation stage", () => {
  const job = { status: "running", executionActive: true, evaluatedCount: 0 } as StrategySearchJobDetail;
  const state = deriveAuthoritativeLifecycle(job, null);
  expect(state.activeStage).toBe(0);
  expect(state.stageSentence).toContain("세부 준비 단계는 확인되지 않았습니다");
});
