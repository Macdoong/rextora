"use client";

import "./strategy-search-v5.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { AgentContextStrip } from "@/components/rextora/agent/AgentContextStrip";
import { isDemoJobId, isDemoSearchName } from "@/src/lib/rextora/firstRun/demoIdentity";
import { invalidateUserJsonCache } from "@/src/lib/rextora/client/requestCache";
import type { DataLoadState } from "@/src/lib/rextora/ui/dataState";
import {
  cancelStrategySearchJob,
  createStrategySearchJob,
  fetchResearchResultsSummary,
  fetchStrategySearchRecoveryStatus,
  getStrategySearchJobWithRetry,
  isOperationallyActiveStatus,
  listStrategySearchJobs,
  listStrategySearchTrials,
  pauseStrategySearchJob,
  promoteStrategySearchTrials,
  reserveWalkForwardProtocol,
  resumeStrategySearchJob,
  startStrategySearchJob,
  startWalkForwardResearch,
  strategySearchJobsListUrl,
} from "../apiClient";
import { isValidCompletedBacktestHref } from "../completionCustomerView";
import { parseStrategySearchDraftQuery } from "../draftQuery";
import { formatErrorDetails, mapStrategySearchErrorCode } from "../errorMessages";
import {
  buildWalkForwardProtocolRequest,
  createDefaultOperatorFormState,
  resolveSymbols,
  type StrategySearchOperatorFormState as FormState,
} from "../formDefaults";
import { buildCreateBodyIfValid, type FormFieldError } from "../formValidation";
import { completionReasonLabelKo, historyStatusLabelKo, researchStatusLabelKo } from "../formatters";
import {
  releaseSubmitLock,
  strategySearchStartedDetail,
  tryAcquireSubmitLock,
} from "../guided/strategySearchStartFeedback";
import {
  fetchHeldOutValidationState,
  runHeldOutValidationRequest,
} from "../heldOutValidationApi";
import { discoverInterruptedRecoveryJobs, RECOVERY_VISIBLE_PAGE_SIZE } from "../interruptedRecoveryDiscovery";
import { InterruptedRecoverySection, RECOVERY_COLLAPSED_PREVIEW_COUNT } from "../InterruptedRecoverySection";
import { displayJobSearchTitle } from "../jobDisplayName";
import {
  loadOperatorFormSession,
  saveOperatorFormSession,
} from "../operatorFormSession";
import {
  StrategySearchClientError,
  type HeldOutValidationState,
  type ResearchResultsSummaryView,
  type StrategySearchJobDetail,
  type StrategySearchJobSummary,
  type StrategySearchTrialRow,
  type StrategySearchTrialsPage,
} from "../types";
import { shouldRenderRunningVisual } from "../visual/runningVisualModel";
import { StrategySearchV5Builder } from "./StrategySearchV5Builder";
import {
  StrategySearchV5Overlays,
  type ActiveModalState,
  type StorageSummarySnapshot,
} from "./StrategySearchV5Overlays";
import { StrategySearchV5Terminal } from "./StrategySearchV5Terminal";
import type { V5BuilderStepId } from "./v5Constants";

const DETAIL_POLL_MS = 2000;
const DETAIL_POLL_CANCEL_MS = 400;
const LIST_POLL_MS = 8000;
const LIST_POLL_IDLE_MS = 30_000;
const SELECTED_JOB_LS_KEY = "rextora.strategySearch.selectedJobId";

function syncJobIdToUrl(jobId: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (jobId) url.searchParams.set("jobId", jobId);
  else url.searchParams.delete("jobId");
  window.history.replaceState(null, "", url.toString());
}

function persistSelectedJobId(jobId: string | null) {
  if (typeof window === "undefined") return;
  if (jobId) localStorage.setItem(SELECTED_JOB_LS_KEY, jobId);
  else localStorage.removeItem(SELECTED_JOB_LS_KEY);
}

function readInitialJobId(bootJobId: string | null): string | null {
  if (bootJobId) return bootJobId;
  if (typeof window === "undefined") return null;
  return localStorage.getItem(SELECTED_JOB_LS_KEY);
}

function toUserError(err: unknown): { message: string; detail: string | null } {
  if (err instanceof StrategySearchClientError) {
    return {
      message: mapStrategySearchErrorCode(err.code, err.message),
      detail: formatErrorDetails(err.code, err.details),
    };
  }
  return {
    message: err instanceof Error ? err.message : "알 수 없는 오류",
    detail: null,
  };
}

function readSearchQueryBootstrap(): {
  jobId: string | null;
  formPatch: Partial<FormState> | null;
  draftIssues: string[];
} {
  if (typeof window === "undefined") {
    return { jobId: null, formPatch: null, draftIssues: [] };
  }
  const params = new URLSearchParams(window.location.search);
  const draft = parseStrategySearchDraftQuery(window.location.search);
  const jobId = params.get("jobId");
  const patch: Partial<FormState> = {};
  if (draft.formPatch) Object.assign(patch, draft.formPatch);
  return {
    jobId,
    formPatch: Object.keys(patch).length ? patch : null,
    draftIssues: draft.issues,
  };
}

export function StrategySearchV5Workbench() {
  const { can, user } = useAuth();
  const canRunResearch = can("research:run");
  const ownerScope = user?.userId ?? "";

  const [clientReady, setClientReady] = useState(false);
  const [form, setForm] = useState<FormState>(() =>
    createDefaultOperatorFormState(),
  );
  const [formErrors, setFormErrors] = useState<FormFieldError[]>([]);
  const [modifiedFields, setModifiedFields] = useState<Set<string>>(() => new Set());
  const [creating, setCreating] = useState(false);
  const startSearchLockRef = useRef(false);
  const bootDoneRef = useRef(false);

  const [experienceMode, setExperienceMode] = useState<"guided" | "expert">("guided");
  const [step, setStep] = useState<V5BuilderStepId>("market");
  const [workspaceView, setWorkspaceView] = useState<"builder" | "terminal">("builder");

  const [jobs, setJobs] = useState<StrategySearchJobSummary[]>([]);
  const [archivedJobs, setArchivedJobs] = useState<StrategySearchJobSummary[]>([]);
  const [recoveryJobs, setRecoveryJobs] = useState<StrategySearchJobSummary[]>([]);
  const [recoveryExpanded, setRecoveryExpanded] = useState(false);
  const [recoveryVisible, setRecoveryVisible] = useState(RECOVERY_VISIBLE_PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const detailReadVersion = useRef(0);
  const summaryRequestRef = useRef<{ key: string } | null>(null);
  const trialsRequestRef = useRef<{ key: string; promise: Promise<StrategySearchTrialsPage | null> } | null>(null);
  const trialsCompletedKeyRef = useRef<string | null>(null);
  const lifecycleActionLock = useRef(false);

  const [detail, setDetail] = useState<StrategySearchJobDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailConnectionLost, setDetailConnectionLost] = useState(false);
  const [detailReceivedAt, setDetailReceivedAt] = useState<string | null>(null);
  const [trials, setTrials] = useState<StrategySearchTrialsPage | null>(null);
  const [resultsSummary, setResultsSummary] = useState<ResearchResultsSummaryView | null>(null);
  const [heldOutState, setHeldOutState] = useState<HeldOutValidationState | null>(null);
  const [jobMissing, setJobMissing] = useState(false);
  const [missingJobId, setMissingJobId] = useState<string | null>(null);
  const [recoveryBanner, setRecoveryBanner] = useState<string | null>(null);

  const [actionPending, setActionPending] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [selectedScatterPointId, setSelectedScatterPointId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    detail: string | null;
    tone: "error" | "info" | "success";
  } | null>(null);
  const detailReadFeedback = useRef<typeof feedback>(null);
  const [strategiesSavedHint, setStrategiesSavedHint] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [modal, setModal] = useState<ActiveModalState>(null);
  const [helpTopicKey, setHelpTopicKey] = useState<string | null>(null);

  const [storageSummary, setStorageSummary] = useState<StorageSummarySnapshot | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [, setArchivedLoadState] = useState<DataLoadState>("LOADING");
  const [, setArchivedLoadError] = useState<string | null>(null);
  const [generationMeta, setGenerationMeta] = useState<{
    generationCount: number;
    latestWeaknessKo: string | null;
    latestAdjustmentKo: string | null;
  } | null>(null);

  const openToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  useEffect(() => {
    if (!clientReady) return;
    const t = window.setTimeout(() => {
      saveOperatorFormSession(form, user?.userId);
    }, 300);
    return () => window.clearTimeout(t);
  }, [form, clientReady, user?.userId]);

  const refreshList = useCallback(
    async (forceFresh = false) => {
      try {
        if (forceFresh && ownerScope) {
          [
            strategySearchJobsListUrl({ limit: 40, offset: 0 }),
            "/api/rextora/strategy-search?limit=100",
            "/api/rextora/strategy-search?limit=40&archivedOnly=true",
          ].forEach((url) => invalidateUserJsonCache(ownerScope, url));
        }
        const data = await listStrategySearchJobs({
          limit: 40,
          offset: 0,
          ownerScope,
        });
        setJobs(data);
      } catch {
        /* retain previous list cleanly */
      }
    },
    [ownerScope],
  );

  const refreshArchived = useCallback(async () => {
    try {
      const res = await fetch("/api/rextora/strategy-search?limit=40&archivedOnly=true", {
        cache: "no-store",
      });
      if (!res.ok) {
        setArchivedLoadState("UNAVAILABLE");
        setArchivedLoadError(`보관 탐색 목록을 불러오지 못했습니다 (${res.status}).`);
        return;
      }
      const json = await res.json();
      if (json?.ok && Array.isArray(json.data)) {
        setArchivedJobs(json.data);
        setArchivedLoadState(json.data.length === 0 ? "EMPTY" : "AVAILABLE");
        setArchivedLoadError(null);
      } else {
        setArchivedLoadState("UNAVAILABLE");
        setArchivedLoadError("보관 탐색 목록 응답을 확인하지 못했습니다.");
      }
    } catch {
      setArchivedLoadState("UNAVAILABLE");
      setArchivedLoadError("보관 탐색 목록을 불러오지 못했습니다.");
    }
  }, []);

  const refreshRecovery = useCallback(async (signal?: AbortSignal) => {
    try {
      const rows = await discoverInterruptedRecoveryJobs(listStrategySearchJobs, signal);
      if (!signal?.aborted) setRecoveryJobs(rows);
    } catch {
      // Failed discovery is not evidence of zero interrupted jobs; preserve the last verified snapshot.
    }
  }, []);

  const refreshStorageSummary = useCallback(async () => {
    try {
      const res = await fetch("/api/rextora/strategy-search/storage-summary", {
        cache: "no-store",
      });
      if (res.status === 401 || res.status === 403) {
        setStorageError("저장소 용량 진단은 관리자 권한 계정에서만 조회할 수 있습니다.");
        setStorageSummary(null);
        return;
      }
      const json = await res.json();
      if (json?.ok && json.data) {
        setStorageSummary(json.data as StorageSummarySnapshot);
        setStorageError(null);
      } else {
        setStorageError("저장소 요약을 조회하지 못했습니다.");
      }
    } catch {
      setStorageError("저장소 요약을 조회하지 못했습니다.");
    }
  }, []);

  const refreshTrials = useCallback((jobId: string, revision?: string): Promise<StrategySearchTrialsPage | null> => {
    const key = `${jobId}:${revision ?? "manual"}`;
    if (revision && trialsCompletedKeyRef.current === key) return Promise.resolve(null);
    if (trialsRequestRef.current?.key === key) return trialsRequestRef.current.promise;
    const promise: Promise<StrategySearchTrialsPage | null> = listStrategySearchTrials(jobId, { limit: 200, offset: 0 })
      .then((page) => {
        if (selectedIdRef.current === jobId && trialsRequestRef.current?.promise === promise) {
          setTrials(page);
          trialsCompletedKeyRef.current = revision ? key : null;
        }
        return page;
      })
      // A failed read is not evidence of zero trials. Preserve the last good snapshot.
      .catch(() => null)
      .finally(() => { if (trialsRequestRef.current?.promise === promise) trialsRequestRef.current = null; });
    trialsRequestRef.current = { key, promise };
    return promise;
  }, []);

  const refreshDetail = useCallback(
    async (jobId: string, opts?: { retryNotFound?: boolean }) => {
      if (selectedIdRef.current !== jobId || lifecycleActionLock.current) return null;
      const version = ++detailReadVersion.current;
      const isCurrent = () => selectedIdRef.current === jobId && detailReadVersion.current === version;
      setDetailLoading(true);
      try {
        const data = await getStrategySearchJobWithRetry(jobId, {
          retryNotFound: opts?.retryNotFound,
        });
        if (!isCurrent()) return null;
        setJobMissing(false);
        setMissingJobId(null);
        setDetail(data);
        setDetailConnectionLost(false);
        setDetailReceivedAt(new Date().toISOString());
        const previousReadError = detailReadFeedback.current;
        if (previousReadError) {
          setFeedback(current => current === previousReadError ? null : current);
          detailReadFeedback.current = null;
        }
        void refreshTrials(jobId, `${data.status}:${data.completedIterations}`);

        if (data.status === "completed" || (data.qualifiedCount ?? 0) > 0) {
          // Summary reads can outlast the detail polling interval. Do not tie
          // them to the detail version, which would discard every slow result.
          const key = `${jobId}:${data.status}:${data.qualifiedCount ?? 0}`;
          if (summaryRequestRef.current?.key !== key) {
            const request = { key };
            summaryRequestRef.current = request;
            void fetchResearchResultsSummary(jobId)
              .then((sum) => {
                if (selectedIdRef.current === jobId && summaryRequestRef.current === request) setResultsSummary(sum);
              })
              .catch(() => { if (summaryRequestRef.current === request) summaryRequestRef.current = null; });
          }
          void fetchHeldOutValidationState(jobId)
            .then((ho) => {
              if (isCurrent()) setHeldOutState(ho);
            })
            .catch(() => {});
        } else {
          summaryRequestRef.current = null;
          setResultsSummary(null);
          setHeldOutState(null);
        }

        void fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/generations`)
          .then((r) => r.json())
          .then((gJson) => {
            if (isCurrent() && gJson?.data) {
              const latest = gJson.data.latestWeakness;
              setGenerationMeta({
                generationCount: gJson.data.generationCount ?? 0,
                latestWeaknessKo: latest?.findings?.[0]?.messageKo ?? null,
                latestAdjustmentKo:
                  latest?.adjustment?.actions?.[0]?.reasonKo ??
                  gJson.data.latest?.adjustmentPlan?.actions?.[0]?.reasonKo ??
                  null,
              });
            }
          })
          .catch(() => {});

        return data;
      } catch (err) {
        if (!isCurrent()) return null;
        setDetailConnectionLost(true);
        const isNotFound =
          err instanceof StrategySearchClientError &&
          (err.code === "JOB_NOT_FOUND" ||
            err.httpStatus === 404);
        if (isNotFound) {
          summaryRequestRef.current = null;
          trialsRequestRef.current = null;
          trialsCompletedKeyRef.current = null;
          selectedIdRef.current = null;
          setSelectedId(null);
          setDetail(null);
          setTrials(null);
          setJobMissing(true);
          setMissingJobId(jobId);
          setDetailLoading(false);
          persistSelectedJobId(null);
          syncJobIdToUrl(null);
          return null;
        }
        const mapped = toUserError(err);
        const readError = { ...mapped, tone: "error" as const };
        detailReadFeedback.current = readError;
        setFeedback(readError);
        return null;
      } finally {
        if (isCurrent()) setDetailLoading(false);
      }
    },
    [refreshTrials],
  );

  const handleSelectJob = useCallback(
    (jobId: string, opts?: { switchToTerminal?: boolean }) => {
      if (lifecycleActionLock.current || startSearchLockRef.current) return;
      selectedIdRef.current = jobId;
      summaryRequestRef.current = null;
      trialsRequestRef.current = null;
      trialsCompletedKeyRef.current = null;
      setSelectedId(jobId);
      setJobMissing(false);
      setMissingJobId(null);
      setFeedback(null);
      setStrategiesSavedHint(false);
      setTrials(null);
      setResultsSummary(null);
      setHeldOutState(null);
      setDetail(null);
      setDetailReceivedAt(null);
      setDetailConnectionLost(false);
      setGenerationMeta(null);
      setSelectedScatterPointId(null);
      persistSelectedJobId(jobId);
      syncJobIdToUrl(jobId);
      if (opts?.switchToTerminal !== false) {
        setWorkspaceView("terminal");
      }
      void refreshDetail(jobId);
    },
    [refreshDetail],
  );

  // Client-only bootstrap
  useEffect(() => {
    if (bootDoneRef.current) return;
    bootDoneRef.current = true;
    const boot = readSearchQueryBootstrap();
    const stored = loadOperatorFormSession(user?.userId);
    setForm({
      ...createDefaultOperatorFormState(),
      ...(stored ?? {}),
      ...(boot.formPatch ?? {}),
    });
    if (boot.draftIssues.length > 0) {
      window.setTimeout(() => {
        setFeedback({
          message: "AI 탐색 초안을 완전히 불러오지 못했습니다.",
          detail: `확인할 항목: ${boot.draftIssues.join(" · ")}`,
          tone: "error",
        });
      }, 0);
    }
    setClientReady(true);
    const initialJobId = readInitialJobId(boot.jobId);
    if (initialJobId) {
      window.setTimeout(() => {
        handleSelectJob(initialJobId, {
          switchToTerminal: Boolean(boot.jobId),
        });
      }, 0);
    }
  }, [handleSelectJob, user?.userId]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => isOperationallyActiveStatus(j.status, j.executionActive)),
    [jobs],
  );

  // Polling list & recovery
  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    let timer: number | undefined;
    const schedule = (ms: number) => {
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (typeof document !== "undefined" && document.hidden) {
          schedule(ms);
          return;
        }
        await refreshList();
        if (cancelled) return;
        await refreshRecovery(ac.signal);
        if (cancelled) return;
        schedule(hasActiveJobs ? LIST_POLL_MS : LIST_POLL_IDLE_MS);
      }, ms);
    };
    const boot = window.setTimeout(() => {
      void refreshList()
        .then(() => (cancelled ? undefined : refreshRecovery(ac.signal)))
        .then(() => {
          if (!cancelled) schedule(hasActiveJobs ? LIST_POLL_MS : LIST_POLL_IDLE_MS);
        });
    }, 0);
    return () => {
      cancelled = true;
      ac.abort();
      window.clearTimeout(boot);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [refreshList, refreshRecovery, hasActiveJobs]);

  // Initial storage & recovery banners
  useEffect(() => {
    let cancelled = false;
    const t = window.setTimeout(() => {
      if (cancelled) return;
      void refreshStorageSummary();
      void fetchStrategySearchRecoveryStatus()
        .then((data) => {
          if (cancelled) return;
          const rec = data.recordRecovered ?? [];
          if (rec.length > 0) {
            setRecoveryBanner(
              `서버 재시작 후 ${rec.length}건의 탐색 기록을 복구했습니다. 일시정지 상태로 복원되었으니 재개 여부를 확인하세요.`,
            );
          }
        })
        .catch(() => {});
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [refreshStorageSummary]);

  // Load archived list when drawer opens
  useEffect(() => {
    if (!historyOpen) return;
    const t = window.setTimeout(() => {
      void refreshArchived();
    }, 0);
    return () => window.clearTimeout(t);
  }, [historyOpen, refreshArchived]);

  // Detail live polling when job is active
  const pollActive =
    Boolean(selectedId) &&
    Boolean(detail) &&
    isOperationallyActiveStatus(detail!.status, detail!.executionActive);

  useEffect(() => {
    if (!pollActive || !selectedId) return;
    const jobId = selectedId;
    let disposed = false;
    let timer: number;
    const cancelTransition =
      detail?.status === "cancel_requested" || detail?.status === "cancelling";
    const pollMs = cancelTransition ? DETAIL_POLL_CANCEL_MS : DETAIL_POLL_MS;
    const tick = async () => {
      try {
        if (disposed || lifecycleActionLock.current) return;
        if (typeof document !== "undefined" && document.hidden) return;
        const data = await refreshDetail(jobId);
        if (disposed || !data || selectedIdRef.current !== jobId) return;
        if (
          data.status === "completed" ||
          data.status === "cancelled" ||
          data.status === "failed"
        ) {
          const reason = completionReasonLabelKo(data.completionReason ?? null);
          if (data.status === "completed") {
            setFeedback({
              message: reason ? `AI 연구 완료 · ${reason}` : "AI 연구 완료",
              detail:
                data.qualifiedCount == null
                  ? "탐색 조건 충족 집계는 결과 근거에서 확인하세요."
                  : data.qualifiedCount > 0
                  ? "탐색 조건 충족 후보의 최종 추천 근거를 별도로 확인하세요."
                  : "목표를 충족한 전략이 없습니다. 탐색 설정을 조정해 보세요.",
              tone: "info",
            });
          } else if (data.status === "cancelled") {
            setFeedback({
              message: researchStatusLabelKo("cancelled"),
              detail: null,
              tone: "info",
            });
          }
          await refreshList(true);
        }
      } finally {
        if (!disposed) timer = window.setTimeout(tick, pollMs);
      }
    };
    // Let selection perform the initial read; subsequent polls never overlap.
    timer = window.setTimeout(tick, pollMs);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [pollActive, selectedId, detail?.status, refreshDetail, refreshList]);

  async function handleStartSearch() {
    const validated = buildCreateBodyIfValid(form);
    if (!validated.ok) {
      setFormErrors(validated.errors);
      setFeedback({
        message: "입력값을 확인하세요.",
        detail: validated.errors.map((e) => e.message).join(" · "),
        tone: "error",
      });
      return;
    }
    if (!tryAcquireSubmitLock(startSearchLockRef)) return;
    setCreating(true);
    setFeedback(null);
    setFormErrors([]);
    setStrategiesSavedHint(false);
    try {
      const wfReq = form.walkForwardEnabled
        ? buildWalkForwardProtocolRequest(form, new Date().toISOString())
        : null;
      const created = await createStrategySearchJob(validated.body);
      detailReadVersion.current += 1;
      selectedIdRef.current = created.id;
      summaryRequestRef.current = null;
      trialsRequestRef.current = null;
      trialsCompletedKeyRef.current = null;
      setSelectedId(created.id);
      setJobMissing(false);
      setMissingJobId(null);
      persistSelectedJobId(created.id);
      syncJobIdToUrl(created.id);
      setDetail(created);
      setDetailConnectionLost(false);
      setDetailReceivedAt(new Date().toISOString());
      setTrials(null);
      setResultsSummary(null);
      setHeldOutState(null);
      setGenerationMeta(null);
      setSelectedScatterPointId(null);
      setWorkspaceView("terminal");

      if (wfReq) {
        const protocol = await reserveWalkForwardProtocol(created.id, wfReq);
        await startWalkForwardResearch(created.id, protocol.protocolId);
      } else {
        await startStrategySearchJob(created.id);
      }
      const started = await getStrategySearchJobWithRetry(created.id);
      setDetail(started);
      setDetailConnectionLost(false);
      setDetailReceivedAt(new Date().toISOString());
      await refreshList(true);
      setFeedback({
        message: form.walkForwardEnabled
          ? "탐색과 워크포워드 검증을 시작했습니다."
          : "탐색을 시작했습니다.",
        detail: strategySearchStartedDetail(
          form,
          created.searchName || form.searchName,
        ),
        tone: "info",
      });
      openToast("전략 탐색을 시작했습니다.");
    } catch (err) {
      const mapped = toUserError(err);
      setFeedback({ ...mapped, tone: "error" });
    } finally {
      setCreating(false);
      releaseSubmitLock(startSearchLockRef);
    }
  }

  async function runAction(
    action: "start" | "pause" | "resume" | "cancel",
    explicitJobId?: string,
  ) {
    const jobId = explicitJobId ?? selectedId;
    if (!jobId || !canRunResearch || !tryAcquireSubmitLock(lifecycleActionLock)) return;
    detailReadVersion.current += 1;
    setDetailLoading(false);
    setActionPending(true);
    setFeedback(null);
    try {
      const fn =
        action === "start"
          ? startStrategySearchJob
          : action === "pause"
            ? pauseStrategySearchJob
            : action === "resume"
              ? resumeStrategySearchJob
              : cancelStrategySearchJob;
      const next = await fn(jobId);
      if (selectedIdRef.current === jobId) {
        setDetail(next);
        setDetailConnectionLost(false);
        setDetailReceivedAt(new Date().toISOString());
      }
      await refreshList(true);
      await refreshRecovery();
      openToast(
        action === "pause"
          ? "탐색을 일시정지했습니다."
          : action === "resume"
            ? "탐색을 재개했습니다."
            : action === "cancel"
              ? "탐색 중지를 요청했습니다."
              : "탐색을 시작했습니다.",
      );
    } catch (err) {
      const mapped = toUserError(err);
      setFeedback({ ...mapped, tone: "error" });
    } finally {
      setActionPending(false);
      releaseSubmitLock(lifecycleActionLock);
    }
  }

  async function handleConfirmPromote(trial: StrategySearchTrialRow) {
    if (!selectedId || registering) return;
    if (detail && detail.symbols.length > 1) {
      setFeedback({
        message: "여러 시장 후보는 아직 전략 등록을 지원하지 않습니다.",
        detail: "단일 시장을 선택해 별도로 탐색하고 다시 검증하세요.",
        tone: "info",
      });
      setModal(null);
      return;
    }
    setRegistering(true);
    setFeedback(null);
    try {
      const res = await promoteStrategySearchTrials(selectedId, {
        iterations: [trial.iteration],
      });
      const firstState =
        res.promoted?.[0]?.registrationState ??
        res.registrationState ??
        (res.alreadyExists ? "duplicate" : "registered");
      if (firstState === "duplicate" || res.alreadyExists) {
        setFeedback({
          message: "이미 등록된 전략입니다.",
          detail: "전략 관리에서 기존 전략을 확인할 수 있습니다.",
          tone: "info",
        });
      } else {
        setStrategiesSavedHint(true);
        setFeedback({
          message: "등록 완료 · 전략 1건 (Paper/실전 미승인)",
          detail: "전략 관리(/results?tab=library)에서 이어서 확인할 수 있습니다.",
          tone: "success",
        });
      }
      setModal(null);
      await refreshTrials(selectedId);
    } catch (err) {
      const mapped = toUserError(err);
      setFeedback({ ...mapped, tone: "error" });
    } finally {
      setRegistering(false);
    }
  }

  async function handleRegisterForBacktest(iteration: number) {
    if (!selectedId || registering) return;
    setRegistering(true);
    setFeedback(null);
    try {
      const res = await promoteStrategySearchTrials(selectedId, {
        mode: "register_for_backtest",
        iteration,
      });
      const strategyId = (res.strategyId ?? "").trim();
      const href =
        isValidCompletedBacktestHref(res.backtestHref) && res.backtestHref
          ? res.backtestHref
          : null;
      if (strategyId && href) {
        window.location.assign(href);
        return;
      }
      setFeedback({
        message: "백테스트로 이동하지 못했습니다.",
        detail: "등록 결과에서 유효한 전략 ID를 찾지 못했습니다.",
        tone: "error",
      });
    } catch (err) {
      const mapped = toUserError(err);
      setFeedback({ ...mapped, tone: "error" });
    } finally {
      setRegistering(false);
    }
  }

  async function handleArchiveJob(jobId: string) {
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/archive`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "operator_archive" }),
        },
      );
      if (res.ok) {
        openToast("탐색을 보관함으로 이동했습니다.");
        await refreshList(true);
        await refreshArchived();
      }
    } catch {
      openToast("보관 처리에 실패했습니다.");
    }
  }

  async function handleRestoreJob(jobId: string) {
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/restore`,
        { method: "POST" },
      );
      if (res.ok) {
        openToast("보관된 탐색을 복원했습니다.");
        await refreshList(true);
        await refreshArchived();
      }
    } catch {
      openToast("복원 처리에 실패했습니다.");
    }
  }

  async function handleRunHoldout(trial: StrategySearchTrialRow) {
    if (!selectedId) return;
    try {
      await runHeldOutValidationRequest(selectedId, {
        candidateId: trial.candidateId,
        iteration: trial.iteration,
      });
      openToast("Holdout 독립 검증을 요청했습니다.");
      await refreshDetail(selectedId);
    } catch (err) {
      const mapped = toUserError(err);
      setFeedback({ ...mapped, tone: "error" });
    }
  }

  const selectedSymbols = useMemo(() => resolveSymbols(form), [form]);
  const selectedIsDemo = Boolean(
    detail && (isDemoJobId(detail.id) || isDemoSearchName(detail.searchName)),
  );
  const storageHeaderBadge = storageSummary
    ? storageSummary.totalJobs != null
      ? `저장소: ${storageSummary.totalJobs.toLocaleString("ko-KR")}개 작업${storageSummary.inventoryComplete && storageSummary.totalBytes != null ? ` · ${(storageSummary.totalBytes / (1024 * 1024)).toFixed(1)}MB` : " · 용량 집계 중"}`
      : "저장소: 미집계"
    : storageError
      ? "저장소: 진단 권한 제한"
      : "저장소 확인 중";

  return (
    <div
      className="rx-ss-v5"
      data-testid="strategy-search-workbench"
      data-v5-view={workspaceView}
      data-v5-running={detail && shouldRenderRunningVisual(detail.status) ? "true" : "false"}
    >
      <div className="ss-atmosphere" aria-hidden="true" />

      {/* Studio Quick Action Bar inside GlobalShell */}
      <div className="ss-studio-bar">
        <div className="ss-studio-bar-left">
          <div className="ss-studio-title">
            {workspaceView === "terminal" && <span>RESEARCH / 01</span>}
            <h1>전략 탐색</h1>
          </div>
          <span
            className="ss-safety-marker"
            style={{ paddingLeft: 0, borderLeft: 0 }}
            title="전략 탐색 화면에서는 실제 거래소 주문을 실행하지 않습니다."
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            <span>연구 · 검증 전용 (실주문 차단)</span>
          </span>
        </div>

        <div className="ss-studio-bar-right">
          <details className="ss-ai-context">
            <summary className="top-btn">AI 작업 · 대화</summary>
            <AgentContextStrip pageLabelKo="전략 탐색" />
          </details>
          <button
            type="button"
            className={`top-btn ${historyOpen ? "is-active" : ""}`}
            aria-expanded={historyOpen}
            onClick={() => {
              setInspectorOpen(false);
              setHistoryOpen((v) => !v);
            }}
          >
            탐색 이력 ({jobs.length})
          </button>
          <details className="ss-tools-menu">
            <summary className="top-btn">연구 도구</summary>
            <div className="ss-tool-items" onClick={(event) => {
              const item = event.target as HTMLElement;
              if (item.closest("button, a")) item.closest("details")?.removeAttribute("open");
            }}>
          <button
            type="button"
            className={`top-btn ${inspectorOpen ? "is-active" : ""}`}
            aria-expanded={inspectorOpen}
            onClick={() => {
              setHistoryOpen(false);
              setInspectorOpen((v) => !v);
              void refreshStorageSummary();
            }}
          >
            근거 · 저장소
          </button>
          <button
            type="button"
            className="top-btn"
            onClick={() => setModal({ kind: "configs" })}
          >
            프리셋
          </button>
          <button
            type="button"
            className="top-btn"
            onClick={() => setModal({ kind: "compare" })}
          >
            비교
          </button>
          <Link href="/strategy-search/advanced" className="top-btn">
            고급 ↗
          </Link>
            </div>
          </details>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="ss-open-new-search"
            onClick={() => {
              setForm((current) => ({ ...current, parentSearchJobId: undefined }));
              setWorkspaceView("builder");
              setExperienceMode("guided");
              setStep("market");
              openToast("새 탐색 초안을 열었습니다.");
            }}
          >
            + 새 탐색
          </button>
        </div>
      {/* One compact command header; the same controls remain available in both views. */}
            <div className="ss-header">
              <div className="ss-head-left">
                <div className="ss-head-meta">
                  <span className="tnum" style={{ color: "var(--ss-ink-2)" }}>
                    {workspaceView === "builder"
                      ? `초안 · ${selectedSymbols.join(", ")} · ${form.timeframe}`
                      : detail
                        ? `작업 · ${detail.symbols.join(", ")} · ${detail.timeframe}`
                        : "작업 미선택"}
                  </span>
                  <span className="tnum">{storageHeaderBadge}</span>
                </div>
              </div>

              <details key={workspaceView} className={workspaceView === "terminal" ? "ss-terminal-nav" : "ss-builder-nav"} open={workspaceView !== "terminal" ? true : undefined}>
                {workspaceView === "terminal" ? <summary className="top-btn">작업 전환</summary> : <summary className="ss-builder-nav-hidden" aria-hidden="true">작업 전환</summary>}
              <div className="ss-head-controls">
                <div className="segmented" role="tablist" aria-label="구성 경험 전환">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={experienceMode === "guided"}
                    className={`seg-btn ${experienceMode === "guided" ? "is-mode-active" : ""}`}
                    onClick={() => {
                      setExperienceMode("guided");
                      setWorkspaceView("builder");
                    }}
                  >
                    간편 탐색
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={experienceMode === "expert"}
                    className={`seg-btn ${experienceMode === "expert" ? "is-mode-active" : ""}`}
                    onClick={() => {
                      setExperienceMode("expert");
                      setWorkspaceView("builder");
                    }}
                  >
                    전문가 탐색
                  </button>
                </div>

                <select
                  className="campaign-select tnum"
                  data-testid="ss-recent-job-select"
                  aria-label="초안 또는 저장 작업 선택"
                  value={workspaceView === "builder" ? "__active_draft__" : selectedId ?? ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "__active_draft__") {
                      setWorkspaceView("builder");
                    } else if (val) {
                      handleSelectJob(val, { switchToTerminal: true });
                    }
                  }}
                >
                  <option value="__active_draft__">
                    편집 중인 초안 · {selectedSymbols.join("+")} · {form.timeframe}
                  </option>
                  {jobs.slice(0, 15).map((j) => (
                    <option key={j.id} value={j.id}>
                      저장 작업: {displayJobSearchTitle(j)} ·{" "}
                      {historyStatusLabelKo(j.status, {
                        completionReason: j.completionReason,
                        preservedCandidateCount: j.preservedCandidateCount,
                      })}
                    </option>
                  ))}
                </select>

                <div className="segmented" role="tablist" aria-label="작업 화면 전환">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={workspaceView === "builder"}
                    className={`seg-btn ${workspaceView === "builder" ? "is-active" : ""}`}
                    onClick={() => setWorkspaceView("builder")}
                  >
                    탐색 구성
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={workspaceView === "terminal"}
                    className={`seg-btn ${workspaceView === "terminal" ? "is-active" : ""}`}
                    onClick={() => setWorkspaceView("terminal")}
                  >
                    실행 · 평가
                  </button>
                </div>
              </div>
              </details>
            </div>
      </div>

      <div className="stage-shell">
        <main className="workspace-canvas">
          <div className="canvas-inner">

            {/* Real Operational Notices */}
            <div style={{ display: "grid", gap: 8 }}>
              {workspaceView === "builder" && form.parentSearchJobId ? (
                <div className="notice-strip" role="status">
                  <div><strong>완료 탐색의 후속 초안</strong>
                    <span>시장·기간을 복사했습니다. 나머지 설정은 시작 전에 확인하세요. 원본: {form.parentSearchJobId}</span></div>
                  <button type="button" className="top-btn" onClick={() => setForm((current) => ({ ...current, parentSearchJobId: undefined }))}>원본 연결 해제</button>
                </div>
              ) : null}
              {!canRunResearch ? (
                <div className="notice-strip is-warn" role="status">
                  <div>
                    <strong>읽기 전용 계정</strong>
                    <span>
                      실행 권한(<code>research:run</code>)이 없어 탐색 시작·일시정지·등록 버튼이 비활성화되었습니다.
                    </span>
                  </div>
                </div>
              ) : null}

              {selectedIsDemo ? (
                <div className="notice-strip is-warn" role="note" data-testid="strategy-search-demo-banner">
                  <div>
                    <strong>데모 데이터 안내</strong>
                    <span>
                      표시된 수치는 화면 흐름을 위한 예시이며 실제 연구 결과나 시장 성과가 아닙니다.
                    </span>
                  </div>
                </div>
              ) : null}

              {recoveryBanner ? (
                <div className="notice-strip is-warn" role="status" data-testid="ss-recovery-banner">
                  <div>
                    <strong>복구 알림</strong>
                    <span>{recoveryBanner}</span>
                  </div>
                </div>
              ) : null}

              {recoveryJobs.length > 0 && workspaceView === "builder" ? (
                <details className="ss-recovery-disclosure">
                  <summary className="top-btn">복구 필요 {recoveryJobs.length}건 · 목록 열기</summary>
                  <InterruptedRecoverySection
                    jobs={recoveryJobs}
                    visibleCount={recoveryVisible}
                    collapsedPreviewCount={RECOVERY_COLLAPSED_PREVIEW_COUNT}
                    expanded={recoveryExpanded}
                    allowResume={canRunResearch}
                    onToggleExpanded={() => setRecoveryExpanded((expanded) => !expanded)}
                    onLoadMore={() => setRecoveryVisible((count) => count + RECOVERY_VISIBLE_PAGE_SIZE)}
                    onOpen={(jobId) => handleSelectJob(jobId)}
                    onResume={(jobId) => {
                      if (!canRunResearch || lifecycleActionLock.current || startSearchLockRef.current) return;
                      handleSelectJob(jobId);
                      void runAction("resume", jobId);
                    }}
                  />
                </details>
              ) : null}

              {feedback ? (
                <div
                  className={`notice-strip ${
                    feedback.tone === "error"
                      ? "is-danger"
                      : feedback.tone === "success"
                        ? "is-success"
                        : ""
                  }`}
                  role={feedback.tone === "error" ? "alert" : "status"}
                  data-testid="ss-feedback"
                >
                  <div>
                    <strong>{feedback.message}</strong>
                    {feedback.detail ? <span>{feedback.detail}</span> : null}
                  </div>
                  {strategiesSavedHint ? (
                    <Link
                      href="/results?tab=library"
                      className="inline-link"
                      data-testid="ss-strategies-link"
                    >
                      전략 관리 열기 →
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>

            {!clientReady ? (
              <div className="notice-strip" data-testid="ss-form-hydrating">
                <span>탐색 설정을 준비하는 중…</span>
              </div>
            ) : workspaceView === "builder" ? (
              <StrategySearchV5Builder
                form={form}
                experienceMode={experienceMode}
                step={step}
                canRunResearch={canRunResearch}
                submitting={creating}
                serverErrors={formErrors}
                modifiedFields={modifiedFields}
                onExperienceModeChange={(m) => setExperienceMode(m)}
                onStepChange={(s) => setStep(s)}
                onChange={(next, modKey) => {
                  setForm(next);
                  if (modKey) {
                    setModifiedFields((prev) => {
                      const s = new Set(prev);
                      s.add(modKey);
                      return s;
                    });
                  }
                }}
                onSubmit={() => void handleStartSearch()}
                onOpenConfigs={() => setModal({ kind: "configs" })}
                onOpenHelp={(topic) => setHelpTopicKey(topic)}
                onToast={openToast}
              />
            ) : (
              <StrategySearchV5Terminal
                key={selectedId ?? missingJobId ?? "empty"}
                detail={detail}
                detailLoading={detailLoading}
                connectionLost={detailConnectionLost}
                receivedAt={detailReceivedAt}
                jobMissing={jobMissing}
                missingJobId={missingJobId}
                trials={trials}
                resultsSummary={resultsSummary}
                heldOutState={heldOutState}
                canRunResearch={canRunResearch}
                actionPending={actionPending}
                selectedScatterPointId={selectedScatterPointId}
                onSelectScatterPointId={setSelectedScatterPointId}
                onRunAction={(act) => void runAction(act)}
                onOpenCandidateModal={(trial) => setModal({ kind: "candidate", trial })}
                onRequestPrint={() => setModal({ kind: "print" })}
                onOpenBuilderForNew={() => {
                  setForm(createDefaultOperatorFormState());
                  setWorkspaceView("builder");
                  setStep("market");
                }}
                onOpenBuilderWithCurrent={() => {
                  if (!detail) return;
                  if (detail.status === "completed") {
                    const defaults = createDefaultOperatorFormState();
                    setForm({ ...defaults, parentSearchJobId: detail.id,
                      symbol: detail.symbols[0] ?? defaults.symbol,
                      symbols: detail.symbols.join(","), timeframe: detail.timeframe,
                      marketMode: "manual", periodPreset: "custom",
                      availableFromDate: detail.analysisStartUtc?.slice(0, 10) ?? defaults.availableFromDate,
                      availableToDate: detail.analysisEndUtc?.slice(0, 10) ?? defaults.availableToDate,
                    });
                  } else {
                    setForm((current) => ({ ...current, parentSearchJobId: undefined }));
                  }
                  setWorkspaceView("builder");
                  setStep("market");
                }}
                onRunHoldout={(trial) => void handleRunHoldout(trial)}
                onSelectNewestJob={() => {
                  if (jobs[0]) handleSelectJob(jobs[0].id);
                }}
                onRetryMissingJob={() => {
                  if (missingJobId) void refreshDetail(missingJobId, { retryNotFound: true });
                }}
              />
            )}
          </div>
        </main>
      </div>

      <StrategySearchV5Overlays
        historyOpen={historyOpen}
        inspectorOpen={inspectorOpen}
        modal={modal}
        helpTopicKey={helpTopicKey}
        jobs={jobs}
        archivedJobs={archivedJobs}
        selectedJobId={selectedId}
        detail={detail}
        form={form}
        sessionUserId={user?.userId}
        canRunResearch={canRunResearch}
        registering={registering}
        storageSummary={storageSummary}
        storageError={storageError}
        generationMeta={generationMeta}
        onCloseDrawers={() => {
          setHistoryOpen(false);
          setInspectorOpen(false);
        }}
        onCloseModal={() => setModal(null)}
        onCloseHelp={() => setHelpTopicKey(null)}
        onSelectJob={(jobId) => handleSelectJob(jobId, { switchToTerminal: true })}
        onFormChange={(next) => setForm(next)}
        onArchiveJob={(jobId) => void handleArchiveJob(jobId)}
        onRestoreJob={(jobId) => void handleRestoreJob(jobId)}
        onOpenDelete={(jobId, title) => setModal({ kind: "delete", jobId, title })}
        onDeleted={(jobId, warning) => {
          setModal(null);
          if (selectedIdRef.current === jobId) {
            summaryRequestRef.current = null;
            trialsRequestRef.current = null;
            trialsCompletedKeyRef.current = null;
            selectedIdRef.current = null;
            setSelectedId(null);
            setDetail(null);
            setTrials(null);
            setResultsSummary(null);
            setHeldOutState(null);
            setGenerationMeta(null);
            persistSelectedJobId(null);
            syncJobIdToUrl(null);
            setWorkspaceView("builder");
          }
          openToast(warning ?? "탐색 작업을 영구 삭제했습니다.");
          void refreshList(true);
          void refreshArchived();
          void refreshRecovery();
        }}
        onOpenPromoteConfirm={(trial) => setModal({ kind: "promoteConfirm", trial })}
        onConfirmPromote={(trial) => void handleConfirmPromote(trial)}
        onRegisterForBacktest={(iter) => void handleRegisterForBacktest(iter)}
        onToast={openToast}
      />

      {toastMsg ? (
        <div className="toast-banner" role="status" aria-live="polite">
          {toastMsg}
        </div>
      ) : null}
    </div>
  );
}
