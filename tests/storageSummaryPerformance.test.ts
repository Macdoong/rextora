import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildStorageSummary,
  lastStorageSummaryProfile,
  storageInventorySettled,
  storageSummaryComputeStarts,
  takeTrialFileStatCount,
} from "../src/lib/rextora/strategySearch/storageSummary";
import {
  customerCandidateName,
  customerMddLabel,
  historyDeleteBlockedMessage,
  nextStoragePhase,
} from "../components/rextora/results/resultsCustomerCopy";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-storage-"));
  roots.push(root);
  return root;
}

function writeTrial(root: string, jobDir: string, name: string, bytes: number) {
  const dir = path.join(root, "trials", jobDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), "x".repeat(bytes));
}

describe("storage summary performance contract", () => {
  it("counts trial files exactly and skips a second file walk when mtimes match", async () => {
    const root = makeRoot();
    writeTrial(root, "job_a", "00000001.json", 10);
    writeTrial(root, "job_a", "00000002.json", 5);
    takeTrialFileStatCount();
    const first = await buildStorageSummary({ rootDir: root });
    expect(first.totalTrialFiles).toBe(2);
    expect(first.totalBytes).toBeGreaterThanOrEqual(15);
    expect(takeTrialFileStatCount()).toBe(2);
    const second = await buildStorageSummary({ rootDir: root });
    expect(second.totalTrialFiles).toBe(2);
    expect(second.totalBytes).toBe(first.totalBytes);
    expect(takeTrialFileStatCount()).toBe(0);
  });

  it("shares one in-flight build for the same root", async () => {
    const root = makeRoot();
    writeTrial(root, "job_b", "00000001.json", 4);
    const before = storageSummaryComputeStarts();
    const [left, right] = await Promise.all([
      buildStorageSummary({ rootDir: root }),
      buildStorageSummary({ rootDir: root }),
    ]);
    expect(left).toEqual(right);
    expect(storageSummaryComputeStarts() - before).toBe(1);
  });

  it("returns no trial counts when the request budget cannot scan, then reuses the background cache", async () => {
    const root = makeRoot();
    writeTrial(root, "job_d", "00000001.json", 8);
    writeTrial(root, "job_d", "00000002.json", 4);
    takeTrialFileStatCount();
    const fast = await buildStorageSummary({
      rootDir: root,
      inventoryBudgetMs: 0,
    });
    expect(fast.inventoryComplete).toBe(false);
    expect(fast.totalTrialFiles).toBeNull();
    expect(fast.totalBytes).toBeNull();
    expect(takeTrialFileStatCount()).toBe(0);
    await storageInventorySettled();
    expect(takeTrialFileStatCount()).toBe(2);
    const warm = await buildStorageSummary({
      rootDir: root,
      inventoryBudgetMs: 0,
    });
    expect(warm.inventoryComplete).toBe(true);
    expect(warm.totalTrialFiles).toBe(2);
    expect(warm.totalBytes).toBeGreaterThanOrEqual(12);
    expect(takeTrialFileStatCount()).toBe(0);
    expect(lastStorageSummaryProfile()?.cacheHits).toBeGreaterThan(0);
  });

  it("rescans only after a trial directory changes", async () => {
    const root = makeRoot();
    writeTrial(root, "job_c", "00000001.json", 3);
    await buildStorageSummary({ rootDir: root });
    takeTrialFileStatCount();
    const dir = path.join(root, "trials", "job_c");
    const nextMtime = new Date(fs.statSync(dir).mtimeMs + 5000);
    fs.writeFileSync(path.join(dir, "00000002.json"), "yyyy");
    fs.utimesSync(dir, nextMtime, nextMtime);
    const updated = await buildStorageSummary({ rootDir: root });
    expect(updated.totalTrialFiles).toBe(2);
    expect(takeTrialFileStatCount()).toBe(2);
  });

  it("does not present an exact inventory when a trial artifact cannot be inspected", async () => {
    const root = makeRoot();
    writeTrial(root, "job_unreadable", "00000001.json", 7);
    const dir = path.join(root, "trials", "job_unreadable");
    fs.symlinkSync(
      path.join(root, "missing-target.json"),
      path.join(dir, "00000002.json"),
    );

    const summary = await buildStorageSummary({
      rootDir: root,
      inventoryBudgetMs: Number.POSITIVE_INFINITY,
      fillInBackground: false,
    });

    expect(summary.inventoryComplete).toBe(false);
    expect(summary.totalTrialFiles).toBeNull();
    expect(summary.totalBytes).toBeNull();
  });

  it("withholds total bytes when a job artifact is a symlink", async () => {
    const root = makeRoot();
    writeTrial(root, "job_with_artifact", "00000001.json", 7);
    const jobsDir = path.join(root, "jobs");
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.symlinkSync(
      path.join(root, "outside-artifact.json"),
      path.join(jobsDir, "job_a.json"),
    );
    fs.symlinkSync(
      path.join(root, "outside-top10.json"),
      path.join(jobsDir, "job_a.top10.json"),
    );

    const summary = await buildStorageSummary({
      rootDir: root,
      inventoryBudgetMs: Number.POSITIVE_INFINITY,
      fillInBackground: false,
    });

    expect(summary.inventoryComplete).toBe(true);
    expect(summary.totalTrialFiles).toBe(1);
    expect(summary.totalBytes).toBeNull();
    expect(summary.top10Files).toBeNull();
  });
});

describe("results customer copy", () => {
  it("drops hash suffixes and keeps readable names", () => {
    expect(
      customerCandidateName({
        readableName: "변동성 돌파",
        displayAlias: "변동성 돌파 · C46",
      }),
    ).toBe("변동성 돌파");
    expect(customerCandidateName({ displayAlias: "추세 추종 · O82" })).toBe(
      "추세 추종",
    );
    const internal = "VERIFY_PAPER4_1785644402829";
    const input = {
      name: internal,
      symbol: "BTCUSDT",
      timeframe: "1h",
    };
    expect(customerCandidateName(input)).toBe("BTCUSDT · 1h");
    expect(input.name).toBe(internal);
    expect(
      customerCandidateName({
        readableName: "변동성 돌파",
        name: "VERIFY_PATTERN_CANONICAL1_99",
      }),
    ).toBe("변동성 돌파");
    const rawMdd = -0.1262;
    expect(customerMddLabel(rawMdd)).toBe("12.62%");
    expect(rawMdd).toBe(-0.1262);
  });

  it("uses explicit storage phases and Korean delete protection", () => {
    expect(nextStoragePhase("idle", "start")).toBe("loading");
    expect(nextStoragePhase("loading", "error")).toBe("error");
    expect(nextStoragePhase("error", "start")).toBe("loading");
    expect(nextStoragePhase("loading", "success")).toBe("success");
    expect(historyDeleteBlockedMessage("archive_only")).toBe(
      "연결된 전략이 있어 삭제할 수 없습니다.",
    );
    expect(historyDeleteBlockedMessage("deletable")).toBeNull();
  });

  it("does not leave the customer results UI on a permanent loading sentence", () => {
    const workbench = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/results/ResultsWorkbench.tsx"),
      "utf8",
    );
    const panel = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/results/CurrentResearchResultsPanel.tsx",
      ),
      "utf8",
    );
    expect(workbench).toContain('data-testid="storage-summary-error"');
    expect(workbench).toContain('data-testid="storage-summary-retry"');
    expect(workbench).toContain('data-testid="storage-summary-loading"');
    expect(workbench).not.toContain("저장소 요약을 불러오는 중");
    expect(workbench).not.toContain("keep_30_days");
    expect(workbench).not.toContain("dry-run 실행");
    expect(workbench).not.toContain("출처 · 개발자 정보");
    expect(panel).not.toContain("hash {card.paramsHash}");
    expect(panel).not.toContain("후보 번호");
    expect(panel).not.toContain("strategyId {card.registeredStrategyId}");
    expect(panel).toContain("sourceResearchJobId");
    expect(panel).toContain("registeredStrategyId");
    expect(panel).toContain('data-testid="candidate-action-area"');
  });
});
