/** Persisted lifecycle evidence for one bounded reasoning request. */

import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import {
  isReasoningSchemaIssueCode,
  type ReasoningSchemaIssueCode,
} from "./reasoningSchema";
import {
  isReasoningValidationIssueCode,
} from "./reasoningValidator";
import type { ReasoningValidationIssueCode } from "./reasoningTypes";

export interface ReasoningLifecycleAuditRecord {
  at: string;
  phase: "started" | "completed" | "failed";
  reasoningRequestId: string;
  turnId: string | null;
  /** Number of confirmed outbound attempts; null when a failed run cannot prove it. */
  providerAttempt: number | null;
  provider: string | null;
  model: string | null;
  fallbackUsed: boolean | null;
  latencyMs: number | null;
  errorCategory: string | null;
  /** Allowlisted integer response status only; provider body text is never persisted. */
  httpStatus?: number | null;
  /** Fixed schema issue vocabulary only; raw parser/provider text is never persisted. */
  schemaIssueCodes?: ReasoningSchemaIssueCode[];
  /** Fixed semantic validation vocabulary only; provider refs and args are never persisted. */
  validationIssueCodes?: ReasoningValidationIssueCode[];
}

function auditRoot(): string {
  const override = process.env.REXTORA_REASONING_AUDIT_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(rextoraDataRoot(), "reasoning-shadow");
}

export function writeReasoningLifecycleAudit(
  record: ReasoningLifecycleAuditRecord,
): void {
  const root = auditRoot();
  fs.mkdirSync(root, { recursive: true });
  const schemaIssueCodes = [...new Set(
    (record.schemaIssueCodes ?? []).filter(isReasoningSchemaIssueCode),
  )].slice(0, 8);
  const validationIssueCodes = [...new Set(
    (record.validationIssueCodes ?? []).filter(isReasoningValidationIssueCode),
  )].slice(0, 8);
  const {
    schemaIssueCodes: _untrustedSchemaIssueCodes,
    validationIssueCodes: _untrustedValidationIssueCodes,
    ...safeRecord
  } = record;
  fs.appendFileSync(
    path.join(root, "reasoning-requests.jsonl"),
    `${JSON.stringify({
      ...safeRecord,
      ...(schemaIssueCodes.length ? { schemaIssueCodes } : {}),
      ...(validationIssueCodes.length ? { validationIssueCodes } : {}),
    })}\n`,
    "utf8",
  );
}

export function readReasoningLifecycleAudit(
  limit = 100,
): ReasoningLifecycleAuditRecord[] {
  const file = path.join(auditRoot(), "reasoning-requests.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .slice(-limit)
    .map((line) => JSON.parse(line) as ReasoningLifecycleAuditRecord);
}
