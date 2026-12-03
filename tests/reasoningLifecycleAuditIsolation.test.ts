import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readReasoningLifecycleAudit,
  writeReasoningLifecycleAudit,
  type ReasoningLifecycleAuditRecord,
} from "@/src/lib/rextora/agent/v2/reasoning/reasoningLifecycleAudit";
import { safeReasoningValidationIssueCodes } from "@/src/lib/rextora/agent/v2/reasoning/reasoningValidator";

const previousDataDir = process.env.REXTORA_DATA_DIR;
const previousAuditDir = process.env.REXTORA_REASONING_AUDIT_DIR;
let fixtureRoot: string | undefined;

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousDataDir;
  if (previousAuditDir === undefined) delete process.env.REXTORA_REASONING_AUDIT_DIR;
  else process.env.REXTORA_REASONING_AUDIT_DIR = previousAuditDir;
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = undefined;
});

describe("reasoning lifecycle audit isolation", () => {
  it("stores audit records under the configured disposable runtime root by default", () => {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-reasoning-audit-"));
    process.env.REXTORA_DATA_DIR = path.join(fixtureRoot, "runtime");
    delete process.env.REXTORA_REASONING_AUDIT_DIR;

    writeReasoningLifecycleAudit({
      at: "2026-10-14T00:00:00.000Z",
      phase: "completed",
      reasoningRequestId: "test-request",
      turnId: null,
      providerAttempt: 1,
      provider: "test",
      model: "test-model",
      fallbackUsed: false,
      latencyMs: 1,
      errorCategory: null,
    });

    const auditFile = path.join(
      fixtureRoot,
      "runtime",
      "reasoning-shadow",
      "reasoning-requests.jsonl",
    );
    expect(fs.existsSync(auditFile)).toBe(true);
    expect(readReasoningLifecycleAudit()).toHaveLength(1);
  });

  it("continues to honor an explicit audit directory override", () => {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-reasoning-audit-"));
    process.env.REXTORA_DATA_DIR = path.join(fixtureRoot, "runtime");
    process.env.REXTORA_REASONING_AUDIT_DIR = path.join(fixtureRoot, "custom-audit");

    writeReasoningLifecycleAudit({
      at: "2026-10-14T00:00:00.000Z",
      phase: "started",
      reasoningRequestId: "test-request",
      turnId: null,
      providerAttempt: 1,
      provider: null,
      model: null,
      fallbackUsed: null,
      latencyMs: null,
      errorCategory: null,
    });

    expect(
      fs.existsSync(path.join(fixtureRoot, "custom-audit", "reasoning-requests.jsonl")),
    ).toBe(true);
    expect(readReasoningLifecycleAudit()).toHaveLength(1);
  });

  it("persists only bounded allowlisted schema issue codes, never raw diagnostics", () => {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-reasoning-audit-"));
    process.env.REXTORA_REASONING_AUDIT_DIR = path.join(fixtureRoot, "custom-audit");

    writeReasoningLifecycleAudit({
      at: "2026-10-14T00:00:00.000Z",
      phase: "completed",
      reasoningRequestId: "test-request",
      turnId: null,
      providerAttempt: 1,
      provider: "openai",
      model: "gpt-5-mini",
      fallbackUsed: true,
      latencyMs: 1,
      errorCategory: "provider_output_schema_invalid",
      schemaIssueCodes: [
        "missing_goal",
        "research_hypothesis_fields_invalid",
        "raw provider response and credential material",
      ] as unknown as NonNullable<ReasoningLifecycleAuditRecord["schemaIssueCodes"]>,
    });

    const records = readReasoningLifecycleAudit();
    expect(records[0]?.schemaIssueCodes).toEqual([
      "missing_goal",
      "research_hypothesis_fields_invalid",
    ]);
    const auditText = fs.readFileSync(
      path.join(fixtureRoot, "custom-audit", "reasoning-requests.jsonl"),
      "utf8",
    );
    expect(auditText).not.toContain("raw provider response");
    expect(auditText).not.toContain("credential material");
  });

  it("persists semantic validation categories without provider-controlled suffixes", () => {
    fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-reasoning-audit-"));
    process.env.REXTORA_REASONING_AUDIT_DIR = path.join(fixtureRoot, "custom-audit");
    const codes = safeReasoningValidationIssueCodes([
      "fabricated_fact_ref:private user text and credential-like value",
      "invalid_args:search.create:private symbols and config",
      "unknown_tool:untrusted-provider-tool-name",
      "unrecognized raw validation detail",
    ]);

    writeReasoningLifecycleAudit({
      at: "2026-10-14T00:00:00.000Z",
      phase: "completed",
      reasoningRequestId: "test-validation-request",
      turnId: null,
      providerAttempt: 1,
      provider: "local",
      model: "v1_fallback",
      fallbackUsed: true,
      latencyMs: 1,
      errorCategory: "provider_output_validation_failed",
      validationIssueCodes: [
        ...codes,
        "credential material must never be persisted",
      ] as unknown as NonNullable<ReasoningLifecycleAuditRecord["validationIssueCodes"]>,
    });

    expect(readReasoningLifecycleAudit()[0]?.validationIssueCodes).toEqual([
      "fabricated_fact_ref",
      "invalid_args",
      "unknown_tool",
    ]);
    const auditText = fs.readFileSync(
      path.join(fixtureRoot, "custom-audit", "reasoning-requests.jsonl"),
      "utf8",
    );
    expect(auditText).not.toContain("private user text");
    expect(auditText).not.toContain("untrusted-provider-tool-name");
    expect(auditText).not.toContain("credential material");
  });
});
