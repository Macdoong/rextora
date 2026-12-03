import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rextora/strategySearch/jobApiService", () => ({
  getStrategySearchJobApi: vi.fn(),
  resumeStrategySearchJobApi: vi.fn(),
  startStrategySearchJobApi: vi.fn(),
  cancelStrategySearchJobApi: vi.fn(),
  createStrategySearchJobApi: vi.fn(),
  pauseStrategySearchJobApi: vi.fn(),
}));

import {
  getStrategySearchJobApi,
  resumeStrategySearchJobApi,
  startStrategySearchJobApi,
} from "../src/lib/rextora/strategySearch/jobApiService";
import { handleSearchStart } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { DEFAULT_ORPHAN_AUTO_RESUME_LIMIT } from "../src/lib/rextora/strategySearch/orphanJobRecovery";

describe("Agent interrupted Research resume", () => {
  it("resumes interrupted via resumeStrategySearchJobApi, never auto-resumes", async () => {
    expect(DEFAULT_ORPHAN_AUTO_RESUME_LIMIT).toBe(0);
    vi.mocked(getStrategySearchJobApi).mockReturnValue({
      id: "search_interrupted_fixture",
      status: "interrupted",
      ownerUserId: "resume-owner",
      searchName: "fixture",
    } as never);
    vi.mocked(resumeStrategySearchJobApi).mockReturnValue({
      id: "search_interrupted_fixture",
      status: "running",
      searchName: "fixture",
    } as never);

    const result = await handleSearchStart({ jobId: "search_interrupted_fixture" }, {
      sessionId: null,
      userId: "resume-owner",
      userRole: "operator",
      approved: true,
      approvalId: null,
      lifecycleContext: null,
      entityMemory: null,
    });
    expect(resumeStrategySearchJobApi).toHaveBeenCalledWith(
      "search_interrupted_fixture",
    );
    expect(startStrategySearchJobApi).not.toHaveBeenCalled();
    expect(result.status).toBe("running");
  });

  it("still resumes paused via resumeStrategySearchJobApi", async () => {
    vi.mocked(getStrategySearchJobApi).mockReturnValue({
      id: "search_paused_fixture",
      status: "paused",
      ownerUserId: "resume-owner",
      searchName: "fixture",
    } as never);
    vi.mocked(resumeStrategySearchJobApi).mockReturnValue({
      id: "search_paused_fixture",
      status: "running",
      searchName: "fixture",
    } as never);

    await handleSearchStart({ jobId: "search_paused_fixture" }, {
      sessionId: null,
      userId: "resume-owner",
      userRole: "operator",
      approved: true,
      approvalId: null,
      lifecycleContext: null,
      entityMemory: null,
    });
    expect(resumeStrategySearchJobApi).toHaveBeenCalledWith("search_paused_fixture");
    expect(startStrategySearchJobApi).not.toHaveBeenCalled();
  });

  it("explains only allowlisted unmet objective requirements when Search start is blocked", async () => {
    vi.mocked(getStrategySearchJobApi).mockReturnValue({
      id: "search_objective_block_fixture",
      status: "queued",
      ownerUserId: "resume-owner",
      searchName: "objective block fixture",
    } as never);
    const failure = Object.assign(
      new Error("사용자 연구 목표의 필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단했습니다."),
      {
        details: [
          "미적용 요구: 최소 거래 수: 30회",
          "미해결 요구: 샤프 비율 조건",
          "completionReason=completed",
          "/private/internal/path",
        ],
      },
    );
    vi.mocked(startStrategySearchJobApi).mockImplementationOnce(() => {
      throw failure;
    });

    await expect(handleSearchStart({ jobId: "search_objective_block_fixture" }, {
      sessionId: null,
      userId: "resume-owner",
      userRole: "operator",
      approved: true,
      approvalId: null,
      lifecycleContext: null,
      entityMemory: null,
    })).rejects.toThrow(
      "사용자 연구 목표의 필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단했습니다. 미적용 요구: 최소 거래 수: 30회; 미해결 요구: 샤프 비율 조건",
    );
    expect(startStrategySearchJobApi).toHaveBeenCalledWith("search_objective_block_fixture");
  });
});
