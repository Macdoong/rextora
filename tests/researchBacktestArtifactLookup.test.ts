import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findResearchBacktestArtifacts,
} from "../src/lib/rextora/backtest/researchBacktestArtifactLookup";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-research-backtest-lookup-"));
  roots.push(root);
  return root;
}

function savedRun(input: {
  id: string;
  strategyId: string;
  ownerUserId: string;
  createdAt: string;
  status?: "completed" | "failed";
}) {
  return {
    id: input.id,
    createdAt: input.createdAt,
    ownerUserId: input.ownerUserId,
    sourceType: "user_backtest_run",
    status: input.status ?? "completed",
    strategyId: input.strategyId,
    strategyHash: `hash-${input.id}`,
    config: {
      strategyId: input.strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: 1,
      toOpenTime: 2,
    },
    report: {
      strategyId: input.strategyId,
      strategyHash: `hash-${input.id}`,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataSource: "binance",
    },
    trades: [],
  };
}

function directoryHash(root: string): string {
  const hash = crypto.createHash("sha256");
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(directory, entry.name);
      hash.update(path.relative(root, fullPath));
      if (entry.isDirectory()) visit(fullPath);
      else hash.update(fs.readFileSync(fullPath));
    }
  };
  visit(root);
  return hash.digest("hex");
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (roots.length > 0) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("research-linked saved Backtest discovery", () => {
  it("finds an older exact-owner research Backtest omitted by the newest-100 global scan", () => {
    const root = makeRoot();
    vi.stubEnv("REXTORA_BACKTESTS_DIR", root);
    const indexRows: Array<{ id: string; strategyId: string; createdAt: string; ownerUserId: string }> = [];
    for (let index = 0; index < 100; index += 1) {
      const id = `bt_unrelated_${String(index).padStart(3, "0")}`;
      const run = savedRun({
        id,
        strategyId: `unrelated_strategy_${index}`,
        ownerUserId: "other-owner",
        createdAt: new Date(Date.UTC(2026, 0, 2, 0, index)).toISOString(),
      });
      fs.writeFileSync(path.join(root, `${id}.json`), JSON.stringify(run));
      indexRows.push({ id, strategyId: run.strategyId, createdAt: run.createdAt, ownerUserId: run.ownerUserId });
    }
    const target = savedRun({
      id: "bt_research_candidate_1",
      strategyId: "research_source_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    fs.writeFileSync(path.join(root, `${target.id}.json`), JSON.stringify(target));
    indexRows.push({ id: target.id, strategyId: target.strategyId, createdAt: target.createdAt, ownerUserId: target.ownerUserId });
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify(indexRows));

    const globalScan = listSavedBacktests(100);
    expect(globalScan).toHaveLength(100);
    expect(globalScan.some((run) => run.id === target.id)).toBe(false);

    const beforeLookup = directoryHash(root);
    const lookup = findResearchBacktestArtifacts({
      rootDir: root,
      strategyIds: ["research_source_strategy"],
      ownerUserId: "research-owner",
      fallbackThreshold: 100,
      limit: 100,
    });

    expect(lookup.usedTargetedLookup).toBe(true);
    expect(lookup.runs.map((run) => run.id)).toEqual([target.id]);
    expect(lookup.limitReached).toBe(false);
    expect(directoryHash(root)).toBe(beforeLookup);
  });

  it("keeps owner, strategy, completion, and pending-delete boundaries fail-closed", () => {
    const root = makeRoot();
    const target = savedRun({
      id: "bt_research_candidate_2",
      strategyId: "research_source_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const foreignOwner = savedRun({
      id: "bt_foreign_owner",
      strategyId: "research_source_strategy",
      ownerUserId: "other-owner",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    const wrongStrategy = savedRun({
      id: "bt_wrong_strategy",
      strategyId: "other_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-04T00:00:00.000Z",
    });
    const failed = savedRun({
      id: "bt_failed",
      strategyId: "research_source_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-05T00:00:00.000Z",
      status: "failed",
    });
    for (const run of [target, foreignOwner, wrongStrategy, failed]) {
      fs.writeFileSync(path.join(root, `${run.id}.json`), JSON.stringify(run));
    }
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify([
      ...Array.from({ length: 100 }, (_, index) => ({ id: `missing_${index}`, strategyId: "noise", createdAt: "2026-01-10T00:00:00.000Z" })),
      { id: target.id, strategyId: target.strategyId, createdAt: target.createdAt, ownerUserId: target.ownerUserId },
    ]));
    fs.mkdirSync(path.join(root, ".pending-deletes"), { recursive: true });
    fs.writeFileSync(path.join(root, ".pending-deletes", `${target.id}.json`), JSON.stringify({ id: target.id }));

    const lookup = findResearchBacktestArtifacts({
      rootDir: root,
      strategyIds: ["research_source_strategy"],
      ownerUserId: "research-owner",
      fallbackThreshold: 100,
      limit: 100,
    });

    expect(lookup.runs).toEqual([]);
  });

  it("reports when the bounded artifact scan reaches its file cap", () => {
    const root = makeRoot();
    const run = savedRun({
      id: "bt_research_candidate_3",
      strategyId: "research_source_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    fs.writeFileSync(path.join(root, `${run.id}.json`), JSON.stringify(run));
    fs.writeFileSync(path.join(root, `${run.id}.chart.json`), JSON.stringify({ schemaVersion: 1 }));
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify(
      Array.from({ length: 101 }, (_, index) => ({ id: `missing_${index}` })),
    ));

    const lookup = findResearchBacktestArtifacts({
      rootDir: root,
      strategyIds: ["research_source_strategy"],
      ownerUserId: "research-owner",
      fallbackThreshold: 100,
      limit: 100,
      maxArtifactFiles: 1,
    });

    expect(lookup.limitReached).toBe(true);
    expect(lookup.runs.map((item) => item.id)).toEqual([run.id]);
  });

  it("fails closed when the authoritative Backtest index is unreadable", () => {
    const root = makeRoot();
    const run = savedRun({
      id: "bt_unindexed_candidate",
      strategyId: "research_source_strategy",
      ownerUserId: "research-owner",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    fs.writeFileSync(path.join(root, `${run.id}.json`), JSON.stringify(run));
    fs.writeFileSync(path.join(root, "index.json"), "{ malformed");

    const lookup = findResearchBacktestArtifacts({
      rootDir: root,
      strategyIds: ["research_source_strategy"],
      ownerUserId: "research-owner",
      fallbackThreshold: 100,
      limit: 100,
    });

    expect(lookup).toMatchObject({
      usedTargetedLookup: true,
      limitReached: true,
      runs: [],
    });
  });
});
