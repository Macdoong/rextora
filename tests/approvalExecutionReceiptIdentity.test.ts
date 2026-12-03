import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claimApprovalExecution,
  readApprovalExecutionReceipt,
  writeApprovalExecutionReceipt,
  type ApprovalExecutionReceipt,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";

const requestedSessionId = "agent_receiptidentity0001";
const requestedApprovalId = "approval_receipt_identity_0001";
let root = "";
let previousRoot: string | undefined;

function scopedReceiptPath() {
  return path.join(root, `${requestedSessionId}__${requestedApprovalId}.json`);
}

function mismatchedReceipt(): ApprovalExecutionReceipt {
  return {
    approvalId: "approval_other_identity_0001",
    sessionId: "agent_otheridentity0001",
    planId: "plan_other_identity_0001",
    ok: true,
    jobId: "job_other_identity_0001",
    runId: null,
    paperSessionId: null,
    summaryKo: "다른 승인 실행 결과",
    executedAt: "2026-11-10T00:00:00.000Z",
    stepToolIds: ["search.start"],
    inFlight: false,
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-approval-receipt-identity-"));
  previousRoot = process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
  process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = root;
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR;
  else process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("approval execution receipt identity integrity", () => {
  it("does not treat a receipt with another embedded identity as a completed duplicate", () => {
    const original = JSON.stringify(mismatchedReceipt());
    fs.writeFileSync(scopedReceiptPath(), original, "utf8");

    expect(readApprovalExecutionReceipt({
      sessionId: requestedSessionId,
      approvalId: requestedApprovalId,
    })).toBeNull();
    expect(() => claimApprovalExecution({
      sessionId: requestedSessionId,
      approvalId: requestedApprovalId,
      planId: "plan_requested_identity_0001",
    })).toThrow("APPROVAL_RECEIPT_UNREADABLE");
    expect(fs.readFileSync(scopedReceiptPath(), "utf8")).toBe(original);
  });

  it("refuses to overwrite a receipt whose embedded approval and session do not match its path", () => {
    const original = JSON.stringify(mismatchedReceipt());
    fs.writeFileSync(scopedReceiptPath(), original, "utf8");

    expect(() => writeApprovalExecutionReceipt({
      approvalId: requestedApprovalId,
      sessionId: requestedSessionId,
      planId: "plan_requested_identity_0001",
      ok: true,
      jobId: "job_requested_identity_0001",
      runId: null,
      paperSessionId: null,
      summaryKo: "완료",
      executedAt: "2026-11-10T00:01:00.000Z",
      stepToolIds: ["search.start"],
      inFlight: false,
    })).toThrow("APPROVAL_RECEIPT_UNREADABLE");
    expect(fs.readFileSync(scopedReceiptPath(), "utf8")).toBe(original);
  });
});
