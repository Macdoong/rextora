import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupOwnedE2eDataRoot,
  cleanupOwnedE2eDataRootWithResult,
  createOwnedE2eDataRoot,
} from "./e2e/e2eDataRootLifecycle";

const ownershipMarker = ".rextora-e2e-data-root-owner";
const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Playwright disposable data-root lifecycle", () => {
  it("removes a generated isolated root after the suite completes", () => {
    const generated = createOwnedE2eDataRoot();
    createdRoots.push(generated.root);
    fs.writeFileSync(path.join(generated.root, "ai-provider-credentials.enc.json"), "fixture");

    expect(cleanupOwnedE2eDataRoot(generated)).toBe(true);
    expect(fs.existsSync(generated.root)).toBe(false);
  });

  it("preserves a caller-owned root even when its path resembles a generated store", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-e2e-data-user-owned-"));
    createdRoots.push(root);
    fs.writeFileSync(path.join(root, ownershipMarker), "different-owner-token");

    expect(cleanupOwnedE2eDataRoot({ root, cleanupToken: "a".repeat(64) })).toBe(false);
    expect(fs.existsSync(root)).toBe(true);
  });

  it("refuses cleanup outside the direct system-temp child boundary", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-e2e-parent-"));
    createdRoots.push(parent);
    const root = path.join(parent, "rextora-e2e-data-nested");
    fs.mkdirSync(root);
    const cleanupToken = "b".repeat(64);
    fs.writeFileSync(path.join(root, ownershipMarker), cleanupToken);

    expect(cleanupOwnedE2eDataRoot({ root, cleanupToken })).toBe(false);
    expect(fs.existsSync(root)).toBe(true);
  });

  it("reports a missing marker without deleting the retained root", () => {
    const generated = createOwnedE2eDataRoot();
    createdRoots.push(generated.root);
    fs.unlinkSync(path.join(generated.root, ownershipMarker));

    expect(cleanupOwnedE2eDataRootWithResult(generated)).toEqual({
      removed: false,
      reason: "ownership_marker_missing_or_invalid",
    });
    expect(fs.existsSync(generated.root)).toBe(true);
  });
});
