/**
 * Persist typed agent commands for idempotency and audit.
 * Files under data/rextora/agent-commands/ — never Live / exchange.
 */

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "@/src/lib/rextora/storage/atomicJsonWrite";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { hashRequest, type TypedCommand } from "./typedCommand";
import { withAgentSessionWriteLock } from "./v2/session/sessionPersistence";

type StoredTypedCommand = TypedCommand & { ownerUserId?: string | null };

const EXECUTION_RESULT_PARAMETER_KEYS = new Set([
  "paperStatus",
  "exchangeCalled",
  "executorStarted",
  "paperApprovalDeepLink",
]);

function requestHashForStoredCommand(command: TypedCommand): string | null {
  const requestParameters = Object.fromEntries(
    Object.entries(command.parameters).filter(
      ([key]) => !EXECUTION_RESULT_PARAMETER_KEYS.has(key),
    ),
  );
  try {
    return hashRequest(requestParameters, command.commandType);
  } catch {
    return null;
  }
}

function commandLockId(commandId: string): string {
  return `agent_command_${crypto.createHash("sha256").update(commandId).digest("hex").slice(0, 24)}`;
}

function commandsRoot(): string {
  const override = process.env.REXTORA_AGENT_COMMANDS_DIR;
  if (override && override.trim()) return path.resolve(override);
  return path.join(rextoraDataRoot(), "agent-commands");
}

function ensureDir(): void {
  fs.mkdirSync(commandsRoot(), { recursive: true });
}

function fileFor(commandId: string): string {
  if (!/^cmd_[a-f0-9]{16}$/i.test(commandId)) {
    throw new Error("INVALID_COMMAND_ID");
  }
  return path.join(commandsRoot(), `${commandId}.json`);
}

function readStoredCommand(commandId: string): StoredTypedCommand | null {
  try {
    const file = fileFor(commandId);
    recoverAtomicJsonFile(file);
    return JSON.parse(fs.readFileSync(file, "utf8")) as StoredTypedCommand;
  } catch {
    return null;
  }
}

export function saveCommand(
  command: TypedCommand,
  ownerUserId?: string | null,
): TypedCommand {
  const file = fileFor(command.commandId);
  const root = commandsRoot();
  const owner = ownerUserId?.trim() || null;
  return withAgentSessionWriteLock(commandLockId(command.commandId), () => {
    ensureDir();
    if (fs.existsSync(file)) {
      const previous = readStoredCommand(command.commandId);
      if (!previous) throw new Error("AGENT_COMMAND_RECORD_UNREADABLE");
      if ((previous.ownerUserId?.trim() || null) !== owner) {
        throw new Error("AGENT_COMMAND_OWNER_CONFLICT");
      }
      if (
        previous.commandType !== command.commandType ||
        previous.requestHash !== command.requestHash ||
        previous.idempotencyKey !== command.idempotencyKey ||
        previous.parentCommandId !== command.parentCommandId ||
        previous.strategyId !== command.strategyId ||
        (previous.commandType === "prepare_paper_session" &&
          previous.strategyHash !== command.strategyHash) ||
        previous.createdAt !== command.createdAt ||
        requestHashForStoredCommand(command) !== command.requestHash
      ) {
        throw new Error("AGENT_COMMAND_IDENTITY_CONFLICT");
      }
    } else {
      let initialRequestHash: string | null = null;
      try {
        initialRequestHash = hashRequest(command.parameters, command.commandType);
      } catch {
        initialRequestHash = null;
      }
      if (initialRequestHash !== command.requestHash) {
        throw new Error("AGENT_COMMAND_IDENTITY_CONFLICT");
      }
    }
    writeAtomicJsonFile(
      file,
      JSON.stringify({ ...command, ownerUserId: owner }, null, 2),
    );
    return command;
  }, root);
}

/** Cancel only an unexecuted, owner-scoped typed command under its record lock. */
export function cancelPendingCommand(
  commandId: string,
  ownerUserId: string,
): TypedCommand | null {
  const owner = ownerUserId.trim();
  if (!owner || !/^cmd_[a-f0-9]{16}$/i.test(commandId)) return null;
  const root = commandsRoot();
  return withAgentSessionWriteLock(commandLockId(commandId), () => {
    const command = getCommand(commandId, owner);
    if (
      !command ||
      command.approvalStatus !== "pending_approval" ||
      command.executionStatus !== "not_started"
    ) return null;
    return saveCommand({
      ...command,
      approvalStatus: "cancelled",
      errorCode: "USER_CANCELLED",
      errorMessage: "사용자가 실행 전에 승인을 취소했습니다.",
    }, owner);
  }, root);
}

export function getCommand(
  commandId: string,
  ownerUserId?: string | null,
): TypedCommand | null {
  if (typeof commandId !== "string" || !/^cmd_[a-f0-9]{16}$/i.test(commandId)) return null;
  const command = readStoredCommand(commandId);
  if (!command) return null;
  if (ownerUserId != null && command.ownerUserId !== ownerUserId) return null;
  return command;
}

export function findByIdempotencyKey(
  idempotencyKey: string,
  ownerUserId?: string | null,
): TypedCommand | null {
  ensureDir();
  const root = commandsRoot();
  const files = fs.readdirSync(root).filter((f) => f.endsWith(".json"));
  let best: TypedCommand | null = null;
  for (const file of files) {
    try {
      const cmd = JSON.parse(
        fs.readFileSync(path.join(root, file), "utf8"),
      ) as StoredTypedCommand;
      if (cmd.idempotencyKey !== idempotencyKey) continue;
      if (ownerUserId != null && cmd.ownerUserId !== ownerUserId) continue;
      if (
        cmd.executionStatus === "succeeded" ||
        cmd.executionStatus === "skipped_idempotent"
      ) {
        return cmd;
      }
      if (
        !best ||
        Date.parse(cmd.createdAt) > Date.parse(best.createdAt)
      ) {
        best = cmd;
      }
    } catch {
      // skip corrupt
    }
  }
  return best;
}
