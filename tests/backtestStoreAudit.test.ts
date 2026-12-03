import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectBacktestStore } from "../src/lib/rextora/backtest/backtestStoreAudit";

const roots: string[] = [];

function tempStore(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-audit-"));
  roots.push(root);
  return root;
}

function writeRun(root: string, id: string, valid = true): void {
  fs.writeFileSync(
    path.join(root, `${id}.json`),
    valid
      ? JSON.stringify({ id, report: { strategyId: "isolated-strategy" } })
      : "{ malformed",
  );
}

function directoryHash(root: string): string {
  const hash = crypto.createHash("sha256");
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name);
      hash.update(path.relative(root, full));
      if (entry.isDirectory()) visit(full);
      else hash.update(fs.readFileSync(full));
    }
  };
  visit(root);
  return hash.digest("hex");
}

afterEach(() => {
  while (roots.length > 0) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("read-only Backtest store integrity inventory", () => {
  it.skipIf(!process.env.REXTORA_BACKTEST_AUDIT_ROOT)("runs an explicitly requested read-only operator inventory", () => {
    const root = process.env.REXTORA_BACKTEST_AUDIT_ROOT!;
    const before = directoryHash(root);
    const audit = inspectBacktestStore(root);
    expect(directoryHash(root)).toBe(before);
    process.stdout.write(`${JSON.stringify({
      status: audit.status,
      indexStatus: audit.indexStatus,
      indexedCount: audit.indexedCount,
      validIndexedRecordCount: audit.validIndexedRecordCount,
      missingIndexedCount: audit.missingIndexedIds.length,
      malformedIndexedCount: audit.malformedIndexedIds.length,
      duplicateIndexedCount: audit.duplicateIndexedIds.length,
      invalidIndexRowCount: audit.invalidIndexRowCount,
      orphanedValidRecordCount: audit.orphanedValidRecordIds.length,
      malformedOrphanRecordCount: audit.malformedOrphanRecordIds.length,
      pendingSaveCount: audit.pendingSaveIds.length,
      pendingDeleteCount: audit.pendingDeleteIds.length,
    })}\n`);
  });

  it("distinguishes indexed, orphaned, missing, malformed, duplicate, and pending artifacts without writes", () => {
    const root = tempStore();
    writeRun(root, "bt_indexed_1");
    writeRun(root, "bt_bad_indexed_1", false);
    writeRun(root, "bt_orphan_1");
    writeRun(root, "bt_bad_orphan_1", false);
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify([
      { id: "bt_indexed_1" },
      { id: "bt_missing_1" },
      { id: "bt_bad_indexed_1" },
      { id: "bt_indexed_1" },
      { id: "../outside" },
    ]));
    fs.mkdirSync(path.join(root, ".pending-saves"));
    fs.mkdirSync(path.join(root, ".pending-deletes"));
    fs.writeFileSync(path.join(root, ".pending-saves", "bt_pending_save.json"), "{}");
    fs.writeFileSync(path.join(root, ".pending-deletes", "bt_pending_delete.json"), "{}");
    const before = directoryHash(root);

    const audit = inspectBacktestStore(root);

    expect(audit).toMatchObject({
      status: "attention",
      indexStatus: "valid",
      indexedCount: 5,
      validIndexedRecordCount: 1,
      missingIndexedIds: ["bt_missing_1"],
      malformedIndexedIds: ["bt_bad_indexed_1"],
      duplicateIndexedIds: ["bt_indexed_1"],
      invalidIndexRowCount: 1,
      orphanedValidRecordIds: ["bt_orphan_1"],
      malformedOrphanRecordIds: ["bt_bad_orphan_1"],
      pendingSaveIds: ["bt_pending_save"],
      pendingDeleteIds: ["bt_pending_delete"],
    });
    expect(directoryHash(root)).toBe(before);
  });

  it("reports a valid empty store separately from an invalid index", () => {
    const root = tempStore();
    expect(inspectBacktestStore(root)).toMatchObject({
      status: "clean",
      indexStatus: "missing",
      indexedCount: 0,
    });

    fs.writeFileSync(path.join(root, "index.json"), "{ invalid");
    expect(inspectBacktestStore(root)).toMatchObject({
      status: "unavailable",
      indexStatus: "invalid",
    });
  });

  it("does not follow a symlinked Backtest record", () => {
    const root = tempStore();
    const external = path.join(root, "external.json");
    writeRun(root, "bt_real_1");
    fs.writeFileSync(external, JSON.stringify({ id: "bt_link_1", report: { strategyId: "outside" } }));
    fs.symlinkSync(external, path.join(root, "bt_link_1.json"));
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify([{ id: "bt_link_1" }]));

    expect(inspectBacktestStore(root).malformedIndexedIds).toEqual(["bt_link_1"]);
    expect(JSON.parse(fs.readFileSync(external, "utf8")).report.strategyId).toBe("outside");
  });
});
