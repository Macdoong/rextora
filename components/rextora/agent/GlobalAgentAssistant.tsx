"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BrainCircuit, X, Play } from "lucide-react";
import { usePathname } from "next/navigation";
import { useActivateAgentSession, useSharedAgentSession } from "./AgentSessionProvider";
import { useGlobalAgentPresentation } from "./GlobalAgentPresentationContext";
import { AgentPanel, type AgentPanelVariant } from "./AgentPanel";
import { OPEN_EVENT } from "./agentPersistence";
import { useAgentPresentationSurface } from "@/components/rextora/shell/ShellAgentWorkspace";
import { finishStorageEntry } from "@/src/lib/rextora/client/storageEntryPriority";

/** Shared bottom slot so FAB never covers sticky primary CTAs. */
export const REXTORA_FAB_OFFSET_VAR = "--rextora-fab-offset";
export const REXTORA_FAB_OFFSET_DEFAULT = "5.5rem";

function panelVariantForSurface(
  surface: ReturnType<typeof useAgentPresentationSurface>,
): AgentPanelVariant {
  if (surface === "mobile") return "mobile-sheet";
  return "drawer";
}

/**
 * Global AI Trading Employee host.
 * Open/close chrome and a single shared AgentPanel instance.
 * Shell placement is owned by ShellAgentWorkspace + globals.css.
 */
export function GlobalAgentAssistant() {
  const session = useSharedAgentSession();
  const agentSessionActivation = useActivateAgentSession();
  const pathname = usePathname() ?? "";
  const surface = useAgentPresentationSurface();
  const { open, setOpen } = useGlobalAgentPresentation();
  useEffect(() => { if (open) finishStorageEntry(); }, [open]);
  const fabRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pendingOpenDetailRef = useRef<{
    resume?: boolean;
    query?: string | null;
    context?: Parameters<typeof session.sendQuery>[1];
  } | null>(null);
  const pendingCount = session.missionTimeline.pendingApprovals.length;
  const showResume =
    session.canResume && session.turns.length > 0 && !session.isThinking;

  const hasStickyPrimary =
    pathname.startsWith("/strategy-search") ||
    pathname.startsWith("/backtest") ||
    pathname.startsWith("/paper-trading") ||
    pathname.startsWith("/live-trading");

  const closeAgent = () => {
    setOpen(false);
    requestAnimationFrame(() => {
      fabRef.current?.focus();
    });
  };

  const openAgent = () => {
    agentSessionActivation.activate();
    setOpen(true);
  };

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          resume?: boolean;
          query?: string | null;
          context?: Parameters<typeof session.sendQuery>[1];
        }>
      ).detail;
      setOpen(true);
      if (!agentSessionActivation.active) {
        pendingOpenDetailRef.current = detail ?? {};
        agentSessionActivation.activate();
        return;
      }
      agentSessionActivation.activate();
      if (detail?.resume) {
        void session.resumeWhereLeftOff();
      } else if (detail?.query) {
        void session.sendQuery(detail.query, detail.context ?? undefined);
      }
    };
    window.addEventListener(OPEN_EVENT, onOpen as EventListener);
    return () => window.removeEventListener(OPEN_EVENT, onOpen as EventListener);
  }, [agentSessionActivation, session, setOpen]);

  useEffect(() => {
    if (open) agentSessionActivation.activate();
  }, [agentSessionActivation, open]);

  useEffect(() => {
    if (!agentSessionActivation.active || !pendingOpenDetailRef.current) return;
    const detail = pendingOpenDetailRef.current;
    pendingOpenDetailRef.current = null;
    if (detail.resume) void session.resumeWhereLeftOff();
    else if (detail.query) void session.sendQuery(detail.query, detail.context ?? undefined);
  }, [agentSessionActivation.active, session]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        requestAnimationFrame(() => {
          fabRef.current?.focus();
        });
        return;
      }
      if (e.key !== "Tab" || surface === "desktop") return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) =>
        element.tabIndex >= 0 &&
        element.getAttribute("aria-hidden") !== "true" &&
        element.getClientRects().length > 0,
      );
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen, surface]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      closeRef.current?.focus();
    });
  }, [open]);

  useEffect(() => {
    if (!open || surface === "desktop") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open, surface]);

  const fabMode = hasStickyPrimary ? "raised" : "default";
  const panelVariant = panelVariantForSurface(surface);

  const hideFabOnDesk =
    pathname === "/ai-desk" ||
    pathname.startsWith("/ai-desk/") ||
    pathname === "/dashboard";

  return (
    <div
      className="rextora-agent-root"
      data-agent-open={open ? "true" : "false"}
      data-agent-surface={surface}
      data-agent-expanded="false"
      data-agent-host="global"
      data-agent-backtest={pathname === "/backtest" || pathname.startsWith("/backtest/") ? "true" : "false"}
    >
      {!open && !hideFabOnDesk ? (
        <button
          ref={fabRef}
          type="button"
          onClick={openAgent}
          className={`rextora-agent-fab rextora-agent-fab--${fabMode}${session.isThinking ? " is-working" : ""}`}
          style={
            hasStickyPrimary
              ? ({
                  [REXTORA_FAB_OFFSET_VAR]: REXTORA_FAB_OFFSET_DEFAULT,
                } as CSSProperties)
              : undefined
          }
          data-testid="global-agent-fab"
          data-fab-mode={fabMode}
          aria-label="AI 트레이딩 직원 열기"
        >
          <BrainCircuit className="rextora-agent-fab-icon" aria-hidden="true" />
          <span className="rextora-agent-fab-label">AI</span>
          {pendingCount > 0 ? (
            <span
              className="rextora-agent-fab-badge"
              data-testid="global-agent-pending-badge"
            >
              {pendingCount}
            </span>
          ) : null}
        </button>
      ) : null}

      {open ? (
        <div
          ref={dialogRef}
          className={`rextora-agent-host rextora-agent-host--open rextora-agent-host--${surface}`}
          data-testid="global-agent-overlay"
          role="dialog"
          aria-modal={surface !== "desktop" ? "true" : "false"}
          aria-label="AI 트레이딩 직원"
        >
          <button
            type="button"
            className="rextora-agent-host-dismiss"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeAgent}
          />
          <aside
            className={`rextora-agent-drawer rextora-agent-workspace rextora-agent-workspace--${surface}`}
            data-testid="global-agent-drawer"
            data-agent-surface={surface}
          >
            <header className="rextora-agent-drawer-header">
              <div className="rextora-agent-drawer-heading">
                <p className="rextora-agent-drawer-title">AI 트레이딩 직원</p>
                <p className="rextora-agent-drawer-subtitle">
                  승인 후에만 실행 · Live/실주문 없음
                </p>
              </div>
              <div className="rextora-agent-drawer-actions">
                {showResume ? (
                  <button
                    type="button"
                    onClick={() => void session.resumeWhereLeftOff()}
                    className="rextora-agent-drawer-resume"
                    data-testid="global-agent-resume"
                  >
                    <Play className="size-3.5" aria-hidden="true" />
                    이어서
                  </button>
                ) : null}
                <button
                  ref={closeRef}
                  type="button"
                  onClick={closeAgent}
                  className="rextora-agent-drawer-close"
                  aria-label="닫기"
                  data-testid="global-agent-close"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="rextora-agent-drawer-body">
              <AgentPanel variant={panelVariant} shared />
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
