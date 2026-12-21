"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ChartCandlestick, Layers, Sparkles } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  StatusBanner,
} from "@/components/ui/primitives";
import { DemoDataBadge } from "@/components/rextora/DemoDataBadge";
import type {
  FirstRunExperienceLevel,
  FirstRunResearchObjective,
} from "@/src/lib/rextora/firstRun/firstRunStateStore";
import type { FirstRunMode, FirstRunStatus } from "@/src/lib/rextora/firstRun/firstRunStatus";
import styles from "./firstRun.module.css";
import EntryExperience from "./EntryExperience";

type FirstRunPayload = {
  status: FirstRunStatus;
  deepLinks?: {
    results: string | null;
    backtest: string | null;
    paper: string | null;
  };
};

type InitPhase = "idle" | "confirming" | "working" | "done" | "error" | "cancelled";
type ResetPhase = "idle" | "confirming" | "working" | "done" | "error";
type GuidedStep = { id: string; title: string; detail: string; href?: string; action?: string };

const GUIDE_STEPS: GuidedStep[] = [
  {
    id: "welcome",
    title: "어떤 일부터 해볼까요?",
    detail: "작업 공간으로 바로 이동하거나, 다음을 눌러 내게 맞는 안내를 받아보세요.",
  },
  {
    id: "experience",
    title: "어느 정도 익숙하신가요?",
    detail: "선택은 안내 순서를 맞추는 데만 사용됩니다. 계정·거래·위험 설정은 변경하지 않습니다.",
  },
  {
    id: "objective",
    title: "먼저 하고 싶은 일을 골라주세요",
    detail: "선택한 목표는 안내에 반영되며, 이 단계에서는 AI 제공자 호출이나 연구 실행을 하지 않습니다.",
  },
  {
    id: "ai-desk",
    title: "AI Desk — 질문과 저장된 근거",
    detail: "연구 목표를 정리하고 저장된 작업·결과를 확인할 수 있습니다. 외부 AI 호출과 변경 작업은 각 서비스의 현재 권한·승인 흐름을 따릅니다.",
    href: "/ai-desk",
    action: "AI Desk 열기",
  },
  {
    id: "search",
    title: "전략 탐색 — 작업 상태와 후보",
    detail: "탐색 작업을 선택해 진행 기록과 후보를 비교하세요. 검증을 통과한 후보가 없을 수도 있습니다.",
    href: "/strategy-search",
    action: "전략 탐색 열기",
  },
  {
    id: "backtest",
    title: "백테스트 — 실제 결과 검토",
    detail: "기존 백테스트 엔진의 결과, 비용, 낙폭과 거래 내역을 확인합니다. 예시 데이터는 실전 성과 증거가 아닙니다.",
    href: "/backtest",
    action: "백테스트 열기",
  },
  {
    id: "builder",
    title: "전략 빌더 — 기존 조건으로 구성",
    detail: "지원되는 전체 조건과 저장·다시 열기 흐름을 사용합니다. 저장한 전략이 자동으로 실전 실행되지는 않습니다.",
    href: "/strategies?expert=1",
    action: "전략 빌더 열기",
  },
  {
    id: "library",
    title: "연구 라이브러리 — 검증 근거 비교",
    detail: "저장한 결과에서 비용과 낙폭을 비교하고, 검증을 통과하지 못한 후보의 이유도 살펴보세요.",
    href: "/results",
    action: "연구 라이브러리 열기",
  },
  {
    id: "paper",
    title: "Paper — 별도 모의 세션",
    detail: "모의 세션은 명시적으로 준비·승인해야 시작됩니다. 이 안내는 Paper 세션을 만들거나 시작하지 않습니다.",
    href: "/paper-trading",
    action: "Paper 화면 열기",
  },
  {
    id: "arena",
    title: "Arena — 관찰과 수동 조작",
    detail: "Arena는 기존 차트, 관찰 HUD, 보호 상태와 Paper/Live 안전 게이트를 유지합니다. 이 안내는 Live를 활성화하거나 주문을 제출하지 않습니다.",
    href: "/scalp-arena",
    action: "Arena 열기",
  },
] as const;

const EXPERIENCE_CHOICES: Array<{ value: FirstRunExperienceLevel; label: string }> = [
  { value: "new", label: "처음 사용합니다" },
  { value: "familiar", label: "기본 기능은 익숙합니다" },
  { value: "advanced", label: "전략·검증 흐름에 익숙합니다" },
];

const OBJECTIVE_CHOICES: Array<{ value: FirstRunResearchObjective; label: string }> = [
  { value: "explore", label: "시장과 연구 기능 둘러보기" },
  { value: "test_idea", label: "보유한 아이디어 검증하기" },
  { value: "build_strategy", label: "전략을 구성하고 백테스트하기" },
  { value: "improve_process", label: "기존 작업과 위험 관리 확인하기" },
];

function modeLabel(mode: FirstRunMode): string {
  switch (mode) {
    case "UNAVAILABLE":
      return "저장 근거 확인 필요";
    case "EMPTY":
      return "최초 실행";
    case "DEMO_AVAILABLE":
      return "데모 준비됨";
    case "DEMO_ACTIVE":
      return "데모 활성";
    case "REAL_DATA_PRESENT":
      return "실제 데이터";
    case "MIXED":
      return "데모+실제";
    case "SETUP_COMPLETE":
      return "설정 완료";
    default:
      return mode;
  }
}

const QUICK_START = [
  ["AI와 첫 연구", "/ai-desk", Sparkles],
  ["직접 규칙 설계", "/strategies?expert=1", Layers],
  ["거래 화면 체험", "/scalp-arena", ChartCandlestick],
] as const;

const JOURNEY = [
  { label: "목표", detail: "질문과 범위" },
  { label: "구성", detail: "조건과 가정" },
  { label: "검증", detail: "비용·위험 확인" },
  { label: "관찰", detail: "Paper·Arena" },
] as const;

function journeyIndex(stepId: string) {
  if (stepId === "welcome" || stepId === "experience" || stepId === "objective" || stepId === "ai-desk") return 0;
  if (stepId === "builder" || stepId === "search") return 1;
  if (stepId === "backtest" || stepId === "library") return 2;
  return 3;
}

function GuideFrame({ modal, dismiss, children }: { modal: boolean; dismiss: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (element.showModal) element.showModal();
    else element.open = true;
    return () => element.close?.();
  }, [modal]);
  if (!modal) return children;
  return (
    <><div className={styles.entryScene} inert aria-hidden="true"><EntryExperience /></div>
    <dialog ref={dialog} className={styles.dialog} aria-label="Rextora 시작하기"
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      {children}
    </dialog></>
  );
}

export function FirstRunOnboarding({
  forceShow,
}: {
  forceShow?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [payload, setPayload] = useState<FirstRunPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [initPhase, setInitPhase] = useState<InitPhase>("idle");
  const [resetPhase, setResetPhase] = useState<ResetPhase>("idle");
  const [actionError, setActionError] = useState<string | null>(null);
  const [forceOpen, setForceOpen] = useState(false);
  const [guideStep, setGuideStep] = useState(0);
  const [experienceLevel, setExperienceLevel] = useState<FirstRunExperienceLevel | null>(null);
  const [researchObjective, setResearchObjective] = useState<FirstRunResearchObjective | null>(null);
  const [savingPreference, setSavingPreference] = useState(false);
  const [initResult, setInitResult] = useState<{
    resultsDeepLink: string;
    backtestDeepLink: string;
    paperDeepLink: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/rextora/first-run", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) {
        setLoadError(json.error ?? "최초 실행 상태를 불러오지 못했습니다.");
        return;
      }
      setPayload(json.data as FirstRunPayload);
      setExperienceLevel(json.data.status.onboarding?.experienceLevel ?? null);
      setResearchObjective(json.data.status.onboarding?.researchObjective ?? null);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "최초 실행 상태 로드 실패");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(t);
  }, [refresh]);

  const status = payload?.status;
  const urlWantsDemoConfirm = searchParams.get("firstRun") === "demo";
  const demoConfirmOpen =
    initPhase === "confirming" ||
    (urlWantsDemoConfirm &&
      initPhase !== "working" &&
      initPhase !== "done" &&
      initPhase !== "error" &&
      initPhase !== "cancelled");

  const showOnboarding =
    forceShow ||
    forceOpen ||
    (status?.recommendedAction === "show_onboarding" &&
      !status.onboarding?.completedAt &&
      !status.onboarding?.dismissedAt) ||
    searchParams.get("firstRun") === "1" ||
    searchParams.get("firstRun") === "demo";

  const showDemoBanner =
    status?.mode === "DEMO_ACTIVE" || status?.mode === "MIXED";
  const preferred = researchObjective === "test_idea" ? "backtest"
    : researchObjective === "build_strategy" ? "builder"
    : researchObjective === "improve_process" ? "library"
    : experienceLevel === "advanced" ? "search" : "ai-desk";
  const guide = [...GUIDE_STEPS.slice(0, 3), ...GUIDE_STEPS.slice(3).sort(
    (a, b) => Number(b.id === preferred) - Number(a.id === preferred)
  )];
  const activeGuideStep = guide[guideStep];

  async function saveOnboarding(action: "progress" | "dismiss" | "complete"): Promise<boolean> {
    setSavingPreference(true);
    setActionError(null);
    try {
      const res = await fetch("/api/rextora/first-run/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(experienceLevel ? { experienceLevel } : {}),
          ...(researchObjective ? { researchObjective } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setActionError(json.error ?? "시작 안내 설정을 저장하지 못했습니다.");
        return false;
      }
      if (json.data?.status) {
        setPayload((current) => current ? { ...current, status: json.data.status } : current);
      }
      return true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "시작 안내 설정을 저장하지 못했습니다.");
      return false;
    } finally {
      setSavingPreference(false);
    }
  }

  async function advanceGuide() {
    if (guideStep === 1 || guideStep === 2) {
      const saved = await saveOnboarding("progress");
      if (!saved) return;
    }
    setGuideStep((current) => Math.min(current + 1, GUIDE_STEPS.length - 1));
  }

  function closeGuide() {
    setForceOpen(false);
    if (searchParams.has("firstRun")) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("firstRun");
      router.replace(params.size ? `/dashboard?${params}` : "/dashboard", { scroll: false });
    }
  }

  async function completeGuide() {
    if (await saveOnboarding("complete")) closeGuide();
  }

  async function openGuideDestination(href: string, finish = false) {
    if (!status?.onboarding?.completedAt && !(await saveOnboarding(finish ? "complete" : "progress"))) return;
    router.push(href);
  }

  async function confirmInitDemo() {
    setInitPhase("working");
    setActionError(null);
    try {
      const res = await fetch("/api/rextora/first-run/demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const json = await res.json();
      if (!json.ok) {
        setActionError(json.error ?? "데모 초기화 실패");
        setInitPhase("error");
        return;
      }
      const result = json.data?.result as {
        resultsDeepLink: string;
        backtestDeepLink: string;
        paperDeepLink: string;
      };
      setInitResult(result);
      setInitPhase("done");
      await refresh();
      if (result?.resultsDeepLink) {
        router.push(result.resultsDeepLink);
      }
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "데모 초기화 실패");
      setInitPhase("error");
    }
  }

  async function confirmResetDemo() {
    setResetPhase("working");
    setActionError(null);
    try {
      const res = await fetch("/api/rextora/first-run/demo/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const json = await res.json();
      if (!json.ok) {
        setActionError(json.error ?? "데모 초기화 해제 실패");
        setResetPhase("error");
        return;
      }
      setResetPhase("done");
      setInitResult(null);
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "데모 초기화 해제 실패");
      setResetPhase("error");
    }
  }

  async function dismissSetup() {
    if (status?.onboarding?.completedAt || status?.onboarding?.dismissedAt) return closeGuide();
    if (!savingPreference && await saveOnboarding("dismiss")) closeGuide();
  }

  async function leaveDemoToReal() {
    if (!(await saveOnboarding("complete"))) return;
    router.push("/strategy-search");
  }

  if (loading && !status) {
    return (
      <StatusBanner
        status="loading"
        message="최초 실행 상태를 확인하고 있습니다."
        data-testid="first-run-loading"
      />
    );
  }

  if (loadError) {
    return (
      <StatusBanner
        status="error"
        message={loadError}
        data-testid="first-run-load-error"
      />
    );
  }

  if (status?.mode === "UNAVAILABLE") {
    return (
      <StatusBanner
        status="error"
        message={status.messagesKo[0] ?? "저장된 연구 근거를 확인할 수 없습니다. 확인 후 다시 시도하세요."}
        data-testid="first-run-evidence-unavailable"
      />
    );
  }

  return (
    <div className={`space-y-4 v3-oc-firstrun ${styles.guide}`} data-testid="first-run-root">
      {showDemoBanner ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2"
          data-testid="demo-mode-banner"
        >
          <DemoDataBadge />
          <p className="text-sm text-amber-50">
            데모 워크스페이스가 활성입니다. 예시는 실전 증거가 아니며 Paper/Live는
            자동 시작되지 않습니다.
          </p>
          <div className="ml-auto flex flex-wrap gap-2">
            {payload?.deepLinks?.results ? (
              <Link href={payload.deepLinks.results}>
                <Button size="sm" variant="secondary">
                  데모 결과
                </Button>
              </Link>
            ) : null}
            {payload?.deepLinks?.backtest ? (
              <Link href={payload.deepLinks.backtest}>
                <Button size="sm" variant="secondary">
                  데모 백테스트
                </Button>
              </Link>
            ) : null}
            {payload?.deepLinks?.paper ? (
              <Link href={payload.deepLinks.paper}>
                <Button size="sm" variant="secondary">
                  Paper 승인 화면
                </Button>
              </Link>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setResetPhase("confirming")}
              data-testid="first-run-reset-demo"
            >
              데모만 초기화
            </Button>
            <Button
              size="sm"
              onClick={() => void leaveDemoToReal()}
              data-testid="first-run-leave-demo"
            >
              실제 전략 탐색 시작
            </Button>
          </div>
        </div>
      ) : null}

      {showOnboarding && !demoConfirmOpen ? (
        <GuideFrame modal dismiss={() => void dismissSetup()}>
        {guideStep === 0 ? (
          <section className={styles.welcome} data-testid="first-run-onboarding">
            <h2>{activeGuideStep.title}</h2>
            {QUICK_START.map(([label,href,Icon]) => (
              <button key={href} type="button" disabled={savingPreference}
                onClick={() => void openGuideDestination(href, true)}>
                {label}<Icon size={17} aria-hidden="true"/>
              </button>
            ))}
            <div>
              <button type="button" disabled={savingPreference} aria-label="다음 안내" onClick={() => void advanceGuide()}>제품 안내 보기</button>
              <button type="button" disabled={savingPreference} data-testid="first-run-later" onClick={() => void dismissSetup()}>안내 건너뛰기</button>
            </div>
            {actionError && <StatusBanner status="error" message={actionError} data-testid="first-run-action-error"/>}
          </section>
        ) : (
        <Card data-testid="first-run-onboarding" className={`v3-card ${styles.card}`}>
          <div className={styles.stepHeader}>
            <strong>Rextora 시작하기</strong>
            {status && <Badge tone="info" data-testid="first-run-mode-badge">{modeLabel(status.mode)}</Badge>}
          </div>

          <div className="mt-4" aria-label="제품 안내 진행 상황">
            <div className={styles.progressTrack} aria-hidden="true">
              <div className={styles.progressFill} style={{ width: `${((guideStep + 1) / GUIDE_STEPS.length) * 100}%` }} />
            </div>
            <div className={styles.stepHeader}>
              <span className={styles.stepCount} aria-live="polite">{guideStep + 1} / {GUIDE_STEPS.length}</span>
              <button
                type="button"
                className="text-xs text-slate-400 underline decoration-slate-600 underline-offset-4 hover:text-slate-200"
                onClick={() => void dismissSetup()}
                disabled={savingPreference}
                data-testid="first-run-later"
              >
                안내 건너뛰기
              </button>
            </div>
            <ol className={styles.journey} aria-label="Rextora 연구 흐름">
              {JOURNEY.map((item, index) => (
                <li key={item.label} data-active={index === journeyIndex(activeGuideStep.id)} data-complete={index < journeyIndex(activeGuideStep.id)}>
                  <span className={styles.journeyNode} aria-hidden="true">{index < journeyIndex(activeGuideStep.id) ? "✓" : index + 1}</span>
                  <span><strong>{item.label}</strong><small>{item.detail}</small></span>
                </li>
              ))}
            </ol>
          </div>

          <section className={`mt-3 ${styles.content}`} key={activeGuideStep.id} aria-live="polite">
            <h3>{activeGuideStep.title}</h3>
            <p>{activeGuideStep.detail}</p>
            {activeGuideStep.id === "experience" ? (
              <div className={styles.choiceGrid} role="group" aria-label="사용 경험 수준">
                {EXPERIENCE_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    className={styles.choice}
                    data-selected={experienceLevel === choice.value}
                    disabled={savingPreference}
                    aria-pressed={experienceLevel === choice.value}
                    onClick={() => setExperienceLevel(choice.value)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            ) : null}
            {activeGuideStep.id === "objective" ? (
              <div className={styles.choiceGrid} role="group" aria-label="첫 연구 목표">
                {OBJECTIVE_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    className={styles.choice}
                    data-selected={researchObjective === choice.value}
                    disabled={savingPreference}
                    aria-pressed={researchObjective === choice.value}
                    onClick={() => setResearchObjective(choice.value)}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            ) : null}
            {activeGuideStep.href ? (
              <Link
                className={styles.stepLink}
                href={activeGuideStep.href}
                onClick={(event) => {
                  event.preventDefault();
                  void openGuideDestination(activeGuideStep.href!);
                }}
              >
                {activeGuideStep.action}
              </Link>
            ) : null}
            {activeGuideStep.id === "welcome" ? (
              <details className={styles.more}>
                <summary>데모 및 전략 탐색</summary>
                <div className={styles.choiceGrid}>
                <button
                  type="button"
                  className={styles.choice}
                  onClick={() => setInitPhase("confirming")}
                  disabled={initPhase === "working"}
                  data-testid="first-run-demo-cta"
                >
                  데모로 둘러보기 <span className="block text-xs text-slate-400">예시 데이터이며 실전 성과 근거가 아닙니다.</span>
                </button>
                <button
                  type="button"
                  className={styles.choice}
                  onClick={() => void openGuideDestination("/strategy-search", true)}
                  data-testid="first-run-real-cta"
                >
                  전략 탐색으로 이동
                </button>
                </div>
              </details>
            ) : null}
          </section>

          <div className={styles.stepNav}>
            <Button
              variant="secondary"
              size="sm"
              className={styles.navButton}
              onClick={() => setGuideStep((current) => Math.max(0, current - 1))}
              disabled={savingPreference}
              aria-label="이전 안내"
            >
              이전
            </Button>
            <span className={styles.choiceHint}>
              안내 선택은 계정별로 저장됩니다. 거래는 시작되지 않습니다.
            </span>
            {guideStep < GUIDE_STEPS.length - 1 ? (
              <Button
                size="sm"
                className={styles.navButton}
                onClick={() => void advanceGuide()}
                disabled={savingPreference}
                aria-label="다음 안내"
              >
                {savingPreference ? "저장 중…" : "다음"}
              </Button>
            ) : (
              <Button
                size="sm"
                className={styles.navButton}
                onClick={() => void completeGuide()}
                disabled={savingPreference}
                data-testid="first-run-complete"
              >
                {savingPreference ? "저장 중…" : "안내 완료"}
              </Button>
            )}
          </div>

          {initPhase === "working" ? (
            <StatusBanner
              status="loading"
              message="데모 워크스페이스를 준비하는 중…"
              data-testid="first-run-demo-progress"
            />
          ) : null}
          {actionError ? (
            <StatusBanner
              status="error"
              message={actionError}
              data-testid="first-run-action-error"
            />
          ) : null}
          {initPhase === "done" && initResult ? (
            <StatusBanner
              status="success"
              message="데모가 준비되었습니다. 결과 화면으로 이동합니다."
              data-testid="first-run-demo-ready"
            />
          ) : null}
        </Card>
        )}
        </GuideFrame>
      ) : null}

      {!showOnboarding ? (
        <button
          type="button"
          className="text-xs text-slate-400 underline decoration-slate-600 underline-offset-4 hover:text-slate-200"
          onClick={() => {
            setGuideStep(0);
            setForceOpen(true);
          }}
          data-testid="first-run-reopen"
        >
          도움말 · Rextora 시작 안내 다시 보기
        </button>
      ) : null}

      <ConfirmDialog
        open={demoConfirmOpen}
        title="데모 워크스페이스 만들기"
        description="예시 연구·전략·백테스트만 생성합니다. 실전 주문·Paper 자동 시작·SAFE 변경은 없습니다. 계속할까요?"
        confirmLabel="데모 만들기"
        cancelLabel="취소"
        tone="warning"
        loading={initPhase === "working"}
        onConfirm={() => void confirmInitDemo()}
        onCancel={() => setInitPhase("cancelled")}
      />

      <ConfirmDialog
        open={resetPhase === "confirming"}
        title="데모 데이터만 삭제"
        description="예약된 데모 ID 레코드만 삭제합니다. 실제 연구 데이터는 유지됩니다."
        confirmLabel="데모만 삭제"
        cancelLabel="취소"
        tone="danger"
        onConfirm={() => void confirmResetDemo()}
        onCancel={() => setResetPhase("idle")}
      />
    </div>
  );
}
