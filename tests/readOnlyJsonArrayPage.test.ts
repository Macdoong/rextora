import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOnlyJsonArrayPage,
  ReadOnlyArrayPageError,
} from "../src/lib/rextora/storage/readOnlyJsonArrayPage";

const roots: string[] = [];

function fixtureFile(value: unknown): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-readonly-page-"));
  roots.push(root);
  const filePath = path.join(root, "index.json");
  fs.writeFileSync(filePath, JSON.stringify(value), { mode: 0o600 });
  return filePath;
}

function fileSnapshot(filePath: string) {
  const stat = fs.statSync(filePath);
  return {
    bytes: fs.readFileSync(filePath),
    mtimeMs: stat.mtimeMs,
    mode: stat.mode,
    names: fs.readdirSync(path.dirname(filePath)).sort(),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("readOnlyJsonArrayPage", () => {
  it("reads bounded cursor pages without changing the index or creating files", () => {
    const rows = Array.from({ length: 300 }, (_, index) => ({
      id: `row-${index}`,
      payload: "x".repeat(2048),
    }));
    const filePath = fixtureFile({ version: 1, updatedAt: "fixture", jobs: rows });
    const before = fileSnapshot(filePath);

    const first = readOnlyJsonArrayPage<typeof rows[number]>({
      filePath,
      arrayKey: "jobs",
      expectedVersion: 1,
      maxItems: 20,
    });
    expect(first.entries.map((entry) => entry.value.id)).toEqual(
      rows.slice(0, 20).map((row) => row.id),
    );
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    expect(first.bytesRead).toBeLessThan(fs.statSync(filePath).size);

    const second = readOnlyJsonArrayPage<typeof rows[number]>({
      filePath,
      arrayKey: "jobs",
      cursor: first.nextCursor,
      expectedVersion: 1,
      maxItems: 20,
    });
    expect(second.entries.map((entry) => entry.value.id)).toEqual(
      rows.slice(20, 40).map((row) => row.id),
    );
    expect(second.entries.some((entry) => first.entries.some((prior) => prior.value.id === entry.value.id))).toBe(false);
    expect(first.recordsInspected).toBe(20);
    expect(first.readOperations).toBeGreaterThan(0);
    expect(first.bytesRead).toBeLessThanOrEqual(first.readOperations * 16 * 1024);
    expect(fileSnapshot(filePath)).toEqual(before);
  });

  it("keeps first and later page work bounded as the fixture index grows", () => {
    const readPage = (count: number, cursor?: string | null) => {
      const filePath = fixtureFile({
        version: 1,
        jobs: Array.from({ length: count }, (_, index) => ({ id: `row-${index}`, name: `fixture-${index}` })),
      });
      const first = readOnlyJsonArrayPage<{ id: string }>({
        filePath,
        arrayKey: "jobs",
        expectedVersion: 1,
        maxItems: 25,
      });
      const later = readOnlyJsonArrayPage<{ id: string }>({
        filePath,
        arrayKey: "jobs",
        expectedVersion: 1,
        maxItems: 25,
        cursor: cursor ?? first.nextCursor,
      });
      return { totalBytes: fs.statSync(filePath).size, first, later };
    };

    const small = readPage(100);
    const large = readPage(5_000);
    expect(small.first.recordsInspected).toBe(25);
    expect(large.first.recordsInspected).toBe(25);
    expect(small.later.recordsInspected).toBe(25);
    expect(large.later.recordsInspected).toBe(25);
    expect(large.first.bytesRead).toBeLessThan(64 * 1024);
    expect(large.later.bytesRead).toBeLessThan(64 * 1024);
    expect(large.first.bytesRead).toBeLessThan(large.totalBytes);
    expect(large.later.bytesRead).toBeLessThan(large.totalBytes);
  });

  it("rejects invalid and stale cursors and out-of-range limits without repair", () => {
    const filePath = fixtureFile({ version: 1, jobs: [{ id: "one" }, { id: "two" }] });
    const first = readOnlyJsonArrayPage<{ id: string }>({
      filePath,
      arrayKey: "jobs",
      expectedVersion: 1,
      maxItems: 1,
    });
    const before = fileSnapshot(filePath);

    expect(() => readOnlyJsonArrayPage({ filePath, arrayKey: "jobs", cursor: "bad", maxItems: 1 }))
      .toThrow(ReadOnlyArrayPageError);
    expect(() => readOnlyJsonArrayPage({ filePath, arrayKey: "jobs", cursor: first.nextCursor, maxItems: 0 }))
      .toThrow(ReadOnlyArrayPageError);
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, jobs: [{ id: "changed" }] }));
    expect(() => readOnlyJsonArrayPage({ filePath, arrayKey: "jobs", cursor: first.nextCursor, expectedVersion: 1, maxItems: 1 }))
      .toThrow(expect.objectContaining({ status: 409 }));
    expect(before.names).toEqual(["index.json"]);
  });

  it("reports malformed and oversized entries without rewriting the fixture", () => {
    const malformed = fixtureFile('{"version":1,"jobs":[{"id":]}');
    const malformedBefore = fileSnapshot(malformed);
    expect(() => readOnlyJsonArrayPage({ filePath: malformed, arrayKey: "jobs", expectedVersion: 1, maxItems: 1 }))
      .toThrow(ReadOnlyArrayPageError);
    expect(fileSnapshot(malformed)).toEqual(malformedBefore);

    const oversized = fixtureFile({ version: 1, jobs: [{ payload: "x".repeat(260 * 1024) }] });
    expect(() => readOnlyJsonArrayPage({ filePath: oversized, arrayKey: "jobs", expectedVersion: 1, maxItems: 1 }))
      .toThrow(ReadOnlyArrayPageError);
  });

  it("fails closed when a requested page would exceed the enforced index byte budget", () => {
    const oversizedPage = fixtureFile({
      version: 1,
      jobs: Array.from({ length: 8 }, (_, index) => ({ id: `row-${index}`, payload: "x".repeat(16 * 1024) })),
    });
    const before = fileSnapshot(oversizedPage);
    expect(() => readOnlyJsonArrayPage({
      filePath: oversizedPage,
      arrayKey: "jobs",
      expectedVersion: 1,
      maxItems: 8,
      maxBytes: 32 * 1024,
    })).toThrow(expect.objectContaining({ status: 413 }));
    expect(fileSnapshot(oversizedPage)).toEqual(before);
  });
});
