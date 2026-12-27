import { describe, expect, it } from "vitest";
import { loadAndValidateBrowserManifest } from "../scripts/browser-test-groups.mjs";

describe("browser release manifest", () => {
  it("accounts for every discovered tests/e2e spec with zero duplicates or unclassified entries", () => {
    const result = loadAndValidateBrowserManifest();
    expect(result.valid).toBe(true);
    expect(result.unclassifiedSpecs).toBe(0);
    expect(result.duplicates).toEqual([]);
    expect(result.invalidClassifications).toEqual([]);
    expect(result.missingMetadata).toEqual([]);
    expect(result.missingFromManifest).toEqual([]);
    expect(result.extraInManifest).toEqual([]);
    expect(result.policyStatus).toBe("ESTABLISHED");
    expect(result.counts.REQUIRED_ISOLATED_RELEASE).toBeGreaterThanOrEqual(18);
    expect(result.requiredIsolatedSpecs.every((s: { mandatoryReleaseObligation: boolean; executionMode: string }) => s.mandatoryReleaseObligation === true && s.executionMode !== "environment_blocked")).toBe(true);
    expect(result.productionOnlyPending.length).toBeGreaterThan(0);
    expect(result.deploymentOnlyPending.length).toBeGreaterThan(0);
  });
});
