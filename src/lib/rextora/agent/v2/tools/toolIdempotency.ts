import crypto from "node:crypto";
import fs from "node:fs";

import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";

interface ToolIdempotencyReceipt {
  toolId: string;
  sessionId: string | null;
  idempotencyKeyHash: string;
  inputHash: string;
  state?: "in_flight" | "completed";
  claimedAt?: string;
  completedAt: string;
  data: unknown;
}

export type ToolIdempotencyClaim =
  | { kind: "claimed" }
  | { kind: "in_flight" }
  | { kind: "completed"; data: unknown };

function root(): string {
  const override = process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR?.trim();
  return override
    ? path.resolve(override)
    : path.join(rextoraDataRoot(), "agent-tool-idempotency");
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function receiptPath(toolId: string, sessionId: string | null, idempotencyKey: string): string {
  const scope = digest(`${sessionId ?? "global"}:${toolId}:${idempotencyKey}`);
  return path.join(root(), `${scope}.json`);
}

function lockPath(receiptFile: string): string {
  return `${receiptFile}.lock`;
}

function readReceipt(file: string): ToolIdempotencyReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const receipt = JSON.parse(fs.readFileSync(file, "utf8")) as ToolIdempotencyReceipt;
    if (
      !receipt ||
      typeof receipt.toolId !== "string" ||
      typeof receipt.inputHash !== "string" ||
      typeof receipt.idempotencyKeyHash !== "string" ||
      (receipt.state != null && receipt.state !== "in_flight" && receipt.state !== "completed")
    ) {
      throw new Error("invalid receipt shape");
    }
    return receipt;
  } catch {
    throw new Error("TOOL_IDEMPOTENCY_RECEIPT_UNREADABLE");
  }
}

function validateReceiptInput(
  receipt: ToolIdempotencyReceipt,
  input: {
    toolId: string;
    sessionId: string | null;
    idempotencyKey: string;
    arguments: Record<string, unknown>;
  },
): void {
  const inputHash = digest(stable(input.arguments));
  if (
    receipt.toolId !== input.toolId ||
    receipt.sessionId !== input.sessionId ||
    receipt.idempotencyKeyHash !== digest(input.idempotencyKey) ||
    receipt.inputHash !== inputHash
  ) {
    throw new Error("IDEMPOTENCY_KEY_CONFLICT");
  }
}

function writeReceiptAtomically(file: string, receipt: ToolIdempotencyReceipt): void {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(receipt), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

/** Atomically reserve an idempotency key before the write handler runs. */
export function claimToolIdempotency(input: {
  toolId: string;
  sessionId: string | null;
  idempotencyKey: string;
  arguments: Record<string, unknown>;
}): ToolIdempotencyClaim {
  const directory = root();
  fs.mkdirSync(directory, { recursive: true });
  const file = receiptPath(input.toolId, input.sessionId, input.idempotencyKey);
  const existing = readReceipt(file);
  if (existing) {
    validateReceiptInput(existing, input);
    if (!existing.state || existing.state === "completed") {
      return { kind: "completed", data: existing.data };
    }
    return { kind: "in_flight" };
  }

  const lock = lockPath(file);
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = readReceipt(file);
    if (raced) {
      validateReceiptInput(raced, input);
      if (!raced.state || raced.state === "completed") {
        return { kind: "completed", data: raced.data };
      }
    }
    return { kind: "in_flight" };
  }

  const inFlight: ToolIdempotencyReceipt = {
    toolId: input.toolId,
    sessionId: input.sessionId,
    idempotencyKeyHash: digest(input.idempotencyKey),
    inputHash: digest(stable(input.arguments)),
    state: "in_flight",
    claimedAt: new Date().toISOString(),
    completedAt: "",
    data: null,
  };
  try {
    writeReceiptAtomically(file, inFlight);
  } catch (error) {
    fs.rmSync(lock, { recursive: true, force: true });
    throw error;
  }
  return { kind: "claimed" };
}

export function writeToolIdempotency(input: {
  toolId: string;
  sessionId: string | null;
  idempotencyKey: string;
  arguments: Record<string, unknown>;
  data: unknown;
}): void {
  const directory = root();
  fs.mkdirSync(directory, { recursive: true });
  const file = receiptPath(input.toolId, input.sessionId, input.idempotencyKey);
  const existing = readReceipt(file);
  if (!existing) throw new Error("TOOL_IDEMPOTENCY_CLAIM_MISSING");
  validateReceiptInput(existing, input);
  if (existing.state === "completed" || existing.state == null) return;
  const receipt: ToolIdempotencyReceipt = {
    toolId: input.toolId,
    sessionId: input.sessionId,
    idempotencyKeyHash: digest(input.idempotencyKey),
    inputHash: digest(stable(input.arguments)),
    state: "completed",
    completedAt: new Date().toISOString(),
    data: input.data,
  };
  writeReceiptAtomically(file, receipt);
  // Keep the claim directory as a permanent tombstone. A waiter may have read
  // "no receipt" just before completion; removing this marker would let it
  // create a fresh claim after the completed receipt is later unavailable.
}
