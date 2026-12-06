"use client";

import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** Small modal-sheet primitive with Escape dismissal, focus containment and focus restoration. */
export function ArenaV2AccessibleSheet({
  open,
  titleId,
  className,
  panelClassName,
  onClose,
  children,
}: {
  open: boolean;
  titleId: string;
  className: string;
  panelClassName: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const getFocusable = () => [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .filter((item) => item.getClientRects().length > 0 && !item.hasAttribute("aria-hidden"));
    const firstFocus = window.requestAnimationFrame(() => (getFocusable()[0] ?? panel.current)?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = getFocusable();
      if (!focusable.length) { event.preventDefault(); panel.current?.focus(); return; }
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && (document.activeElement === first || !panel.current?.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !panel.current?.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(firstFocus);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      const previousIsVisible = previousFocus?.isConnected && previousFocus.getClientRects().length > 0
        && getComputedStyle(previousFocus).visibility === "visible";
      if (previousIsVisible) previousFocus.focus();
      else {
        const fallback = document.querySelector<HTMLElement>(
          ".arena-v2-primary-nav [aria-current='page'], .arena-v2-mobile-nav [aria-current='page'], .arena-v2-brand",
        );
        fallback?.focus();
      }
    };
  }, [open]);

  if (!open) return null;
  return <div className={className} role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) closeRef.current();
  }}>
    <section ref={panel} className={panelClassName} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      {children}
    </section>
  </div>;
}
