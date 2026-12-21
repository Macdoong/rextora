"use client";

/** A bounded, document-local scheduling gate. No data or credentials are shared. */
export function isDirectStorageEntry(pathname: string, search: string): boolean {
  return pathname === "/results" && new URLSearchParams(search).get("tab") === "advanced";
}

let pending: Promise<void> | null = null;
let release: (() => void) | null = null;
let released = false;

export function waitForStorageEntry(): Promise<void> {
  if (typeof window === "undefined" || !isDirectStorageEntry(window.location.pathname, window.location.search) || released) {
    return Promise.resolve();
  }
  if (!pending) {
    pending = new Promise<void>((resolve) => {
      // A failed or abandoned Storage mount must never strand the Agent or lists.
      const timer = window.setTimeout(() => finishStorageEntry(), 5000);
      release = () => { window.clearTimeout(timer); resolve(); };
    });
  }
  return pending;
}

export function finishStorageEntry(): void {
  if (typeof window === "undefined" || (!pending && !isDirectStorageEntry(window.location.pathname, window.location.search))) return;
  released = true;
  release?.();
  release = null;
}
