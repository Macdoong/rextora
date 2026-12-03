import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendAgentResearchReportTurn,
  patchAgentSession,
} from "../src/lib/rextora/agent/v2/session/sessionStore";
import { createSessionOnDisk, loadSessionRecord } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  historicalResearchReportTurns,
  preservePersistedResearchReportTurns,
} from "../src/lib/rextora/agent/v2/session/workspaceMerge";
import type { PersistedConversationTurn } from "../src/lib/rextora/agent/v2/session/sessionTypes";

const sessionId = "agent_reportpersist001";
let root = "";
let priorSessionsDir: string | undefined;

function userTurn(id: string, query: string, timestamp = new Date().toISOString()): PersistedConversationTurn {
  return { id, query, response: null, error: null, timestamp };
}

function researchReportTurn(
  jobId: string,
  outcomeKo = "근거 부족",
  reportId = `report-${jobId}-${outcomeKo}`,
  status = "failed",
): PersistedConversationTurn {
  const timestamp = new Date().toISOString();
  return {
    id: `research-report-snapshot-${reportId}`,
    query: "완료된 탐색의 저장 증거 보고서",
    response: {
      intentType: "research_analysis",
      conclusionKo: outcomeKo,
      explanationKo: "추가 검증이 필요합니다.",
      interpretationKo: outcomeKo,
      interpretationSource: "local",
      facts: [],
      actions: [],
      safetyBlocked: false,
      respondedAt: timestamp,
      scope: { route: "/strategy-search", jobId },
      researchReport: { reportId, source: { status }, outcomeKo } as never,
    } as never,
    error: null,
    timestamp,
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-report-turn-"));
  priorSessionsDir = process.env.REXTORA_AGENT_SESSIONS_DIR;
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
  createSessionOnDisk(sessionId);
});

afterEach(() => {
  if (priorSessionsDir === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
  else process.env.REXTORA_AGENT_SESSIONS_DIR = priorSessionsDir;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("idempotent persisted research report turns", () => {
  it("preserves a normalized failure reason through storage and reload", () => {
    const outcomeKo = "시장 데이터 없음 · 오류 발생 전 결과 보존";
    const report = researchReportTurn("job_report_failed", outcomeKo);

    expect(appendAgentResearchReportTurn(sessionId, "job_report_failed", report).appended).toBe(true);
    const persisted = loadSessionRecord(sessionId)?.conversationTurns[0];
    expect(persisted?.response).toMatchObject({
      conclusionKo: outcomeKo,
      interpretationKo: outcomeKo,
      researchReport: { outcomeKo },
    });
  });

  it("preserves a newer terminal report after a failed Search retry", () => {
    const failure = researchReportTurn(
      "job_retry_report",
      "시장 데이터 없음 · 부분 결과",
      "report-failed-snapshot",
      "failed",
    );
    const recovered = researchReportTurn(
      "job_retry_report",
      "AI 연구 완료 · 최종 결과",
      "report-completed-snapshot",
      "completed",
    );

    expect(appendAgentResearchReportTurn(sessionId, "job_retry_report", failure).appended).toBe(true);
    expect(appendAgentResearchReportTurn(sessionId, "job_retry_report", recovered).appended).toBe(true);
    expect(appendAgentResearchReportTurn(sessionId, "job_retry_report", recovered).appended).toBe(false);
    expect(loadSessionRecord(sessionId)?.conversationTurns.map((turn) => ({
      reportId: turn.response?.researchReport?.reportId,
      outcomeKo: turn.response?.researchReport?.outcomeKo,
    }))).toEqual([
      { reportId: "report-failed-snapshot", outcomeKo: "시장 데이터 없음 · 부분 결과" },
      { reportId: "report-completed-snapshot", outcomeKo: "AI 연구 완료 · 최종 결과" },
    ]);
  });

  it("keeps stored report snapshots immutable during sync and refreshes only the latest on read", () => {
    const failed = researchReportTurn("job_snapshot_history", "Search 실패 결과", "failed-snapshot", "failed");
    const completed = researchReportTurn("job_snapshot_history", "완료 결과", "completed-snapshot", "completed");
    const changedClientCopy = {
      ...failed,
      response: { ...failed.response!, conclusionKo: "오래된 브라우저 값" } as never,
    };
    const preserved = preservePersistedResearchReportTurns(
      [changedClientCopy, completed],
      [failed, completed],
    );

    expect(preserved?.[0]).toEqual(failed);
    expect(historicalResearchReportTurns([failed, completed])).toEqual([failed]);
  });

  it("appends once under the session lock and preserves it across later client patches", () => {
    const original = userTurn("user-turn-1", "조사를 시작해줘");
    patchAgentSession({
      sessionId,
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
      conversationTurns: [original],
    });

    const report = researchReportTurn("job_report_1");
    const results = Array.from({ length: 8 }, () =>
      appendAgentResearchReportTurn(sessionId, "job_report_1", report),
    );
    expect(results.filter((result) => result.appended)).toHaveLength(1);
    expect(results.filter((result) => !result.appended)).toHaveLength(7);
    expect(loadSessionRecord(sessionId)?.conversationTurns).toEqual([original, report]);

    const followUp = userTurn("user-turn-2", "보고서의 한계를 설명해줘", new Date(Date.now() + 2_000).toISOString());
    const patched = patchAgentSession({
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      conversationTurns: [original, followUp],
    });

    expect(patched.applied).toBe(true);
    expect(patched.session.conversationTurns.map((turn) => turn.id)).toEqual([
      original.id,
      report.id,
      followUp.id,
    ]);
  });

  it("rejects a report turn whose embedded job identity does not match the idempotency key", () => {
    expect(() => appendAgentResearchReportTurn(
      sessionId,
      "job_report_1",
      researchReportTurn("different_job"),
    )).toThrow("AGENT_RESEARCH_REPORT_TURN_INVALID");
    expect(loadSessionRecord(sessionId)?.conversationTurns).toEqual([]);
  });

  it("fails rather than creating an unowned or missing session", () => {
    expect(() => appendAgentResearchReportTurn(
      "agent_missingreport001",
      "job_report_1",
      researchReportTurn("job_report_1"),
    )).toThrow("AGENT_SESSION_NOT_FOUND");
  });
});
