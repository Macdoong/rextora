/**
 * Dual persistence for the AI Trading Employee session.
 * - localStorage: durable workspace / mission / entity memory (continue where left off)
 * - sessionStorage: hot conversation turns + mirrored memory for same-tab speed
 * Never executes engines.
 */

import type { ConversationEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import type { AgentLifecycleContext } from "@/src/lib/rextora/agent/types";
import type { ResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import type { MissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";

export const MEMORY_KEY = "rextora.agent.entityMemory";
export const TURNS_KEY = "rextora.agent.sessionTurns";
export const WORKSPACE_KEY = "rextora.agent.workspace";
export const OPEN_EVENT = "rextora.agent.open";
export const RESUME_EVENT = "rextora.agent.resume";

function scopedKey(key: string, sessionId: string | null): string | null {
  if (!sessionId) return null;
  return `${key}.${encodeURIComponent(sessionId)}`;
}

export interface AgentSessionTurn {
  id: string;
  query: string;
  response: AgentResponse | null;
  error: string | null;
  isLoading: boolean;
  timestamp: string;
}

export interface PersistedAgentWorkspace {
  entityMemory: ConversationEntityMemory | null;
  workspace: ResearchWorkspaceSummary | null;
  missionTimeline: MissionTimeline | null;
  lastRoute: string | null;
  updatedAt: string;
}

function safeGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // quota / private mode
  }
}

function safeClear(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

export function loadEntityMemory(sessionId: string | null): ConversationEntityMemory | null {
  if (typeof window === "undefined") return null;
  const hotKey = scopedKey(MEMORY_KEY, sessionId);
  const workspaceKey = scopedKey(WORKSPACE_KEY, sessionId);
  if (!hotKey || !workspaceKey) return null;
  try {
    const hot = safeGet(sessionStorage, hotKey);
    if (hot) return JSON.parse(hot) as ConversationEntityMemory;
    const durable = safeGet(localStorage, workspaceKey);
    if (!durable) return null;
    const parsed = JSON.parse(durable) as PersistedAgentWorkspace;
    return parsed.entityMemory ?? null;
  } catch {
    return null;
  }
}

export function loadSessionTurns(sessionId: string | null): AgentSessionTurn[] {
  if (typeof window === "undefined") return [];
  const key = scopedKey(TURNS_KEY, sessionId);
  if (!key) return [];
  try {
    const hot = safeGet(sessionStorage, key);
    if (hot) {
      const parsed = JSON.parse(hot) as AgentSessionTurn[];
      return Array.isArray(parsed)
        ? parsed.filter((t) => t && typeof t.query === "string").slice(-20)
        : [];
    }
    const durable = safeGet(localStorage, key);
    if (!durable) return [];
    const parsed = JSON.parse(durable) as AgentSessionTurn[];
    return Array.isArray(parsed)
      ? parsed.filter((t) => t && typeof t.query === "string").slice(-20)
      : [];
  } catch {
    return [];
  }
}

export function loadPersistedWorkspace(sessionId: string | null): PersistedAgentWorkspace | null {
  if (typeof window === "undefined") return null;
  const key = scopedKey(WORKSPACE_KEY, sessionId);
  if (!key) return null;
  try {
    const durable = safeGet(localStorage, key);
    if (!durable) return null;
    return JSON.parse(durable) as PersistedAgentWorkspace;
  } catch {
    return null;
  }
}

export function persistTurns(turns: AgentSessionTurn[], sessionId: string | null): void {
  if (typeof window === "undefined") return;
  const key = scopedKey(TURNS_KEY, sessionId);
  if (!key) return;
  const payload = JSON.stringify(
    turns
      .filter((t) => !t.isLoading)
      .map((t) => ({ ...t, isLoading: false }))
      .slice(-20),
  );
  safeSet(sessionStorage, key, payload);
  safeSet(localStorage, key, payload);
}

export function persistEntityMemory(
  memory: ConversationEntityMemory | null,
  sessionId: string | null,
): void {
  if (typeof window === "undefined") return;
  const key = scopedKey(MEMORY_KEY, sessionId);
  if (!key) return;
  if (memory) {
    const json = JSON.stringify(memory);
    safeSet(sessionStorage, key, json);
  } else {
    safeClear(sessionStorage, key);
  }
}

export function persistWorkspaceBundle(
  bundle: PersistedAgentWorkspace,
  sessionId: string | null,
): void {
  if (typeof window === "undefined") return;
  const key = scopedKey(WORKSPACE_KEY, sessionId);
  if (!key) return;
  safeSet(localStorage, key, JSON.stringify(bundle));
  if (bundle.entityMemory) {
    const memoryKey = scopedKey(MEMORY_KEY, sessionId);
    if (memoryKey) safeSet(sessionStorage, memoryKey, JSON.stringify(bundle.entityMemory));
  }
}

export function clearAgentPersistence(sessionId: string | null): void {
  if (typeof window === "undefined") return;
  const memoryKey = scopedKey(MEMORY_KEY, sessionId);
  const turnsKey = scopedKey(TURNS_KEY, sessionId);
  const workspaceKey = scopedKey(WORKSPACE_KEY, sessionId);
  if (!memoryKey || !turnsKey || !workspaceKey) return;
  safeClear(sessionStorage, memoryKey);
  safeClear(sessionStorage, turnsKey);
  safeClear(localStorage, turnsKey);
  safeClear(localStorage, workspaceKey);
}

export function requestOpenAssistant(opts?: {
  resume?: boolean;
  query?: string;
  context?: Partial<AgentLifecycleContext>;
}): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(OPEN_EVENT, {
      detail: {
        resume: Boolean(opts?.resume),
        query: opts?.query ?? null,
        context: opts?.context ?? null,
      },
    }),
  );
}

export function hasResumableSession(sessionId: string | null): boolean {
  const turns = loadSessionTurns(sessionId);
  const memory = loadEntityMemory(sessionId);
  return turns.length > 0 || Boolean(memory?.pinnedObjectiveKo || memory?.pendingProposedAction);
}
