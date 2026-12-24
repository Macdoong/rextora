"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import {
  useAgentSession,
  type UseAgentSessionResult,
} from "./useAgentSession";
import { emptyMissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";

const AgentSessionContext = createContext<UseAgentSessionResult | null>(null);
const AgentSessionActivationContext = createContext<{ activate: () => void; active: boolean }>({
  activate: () => undefined,
  active: true,
});

const READ_ONLY_AGENT_SESSION: UseAgentSessionResult = {
  turns: [],
  conversationHistory: { totalTurns: 0, hasOlder: false, oldestTurnId: null },
  loadingOlderTurns: false,
  olderTurnsError: false,
  loadOlderTurns: async () => undefined,
  isThinking: false,
  sessionHydrated: false,
  sessionHydrationError: false,
  sessionRecoveryRequired: false,
  sessionSwitchRecoveryRequired: false,
  retrySessionHydration: () => undefined,
  refreshConversationFromServer: async () => false,
  sessionPersistenceError: false,
  retrySessionPersistence: async () => false,
  activeSessionId: null,
  sendQuery: async () => undefined,
  stopResponse: () => undefined,
  clearSession: () => undefined,
  switchSession: async () => false,
  cancelPendingPlan: () => undefined,
  resumeWhereLeftOff: async () => undefined,
  entityMemory: null,
  pendingProposedAction: null,
  pinnedObjective: null,
  workspace: null,
  missionTimeline: emptyMissionTimeline(),
  canResume: false,
  providerSelection: null,
  setProviderSelection: () => undefined,
};

function ActiveAgentSessionProvider({ children }: { children: ReactNode }) {
  const session = useAgentSession();
  return (
    <AgentSessionContext.Provider value={session}>
      {children}
    </AgentSessionContext.Provider>
  );
}

/**
 * Single shared AI Trading Employee session for the whole app shell.
 * Dashboard panel and Global Assistant consume the same conversation.
 * V2: server-authoritative session with client cache fallback.
 */
export function AgentSessionProvider({
  children,
  readOnlyMode = false,
  deferUntilActivated = false,
}: {
  children: ReactNode;
  readOnlyMode?: boolean;
  deferUntilActivated?: boolean;
}) {
  const [activated, setActivated] = useState(!deferUntilActivated);
  const activate = useCallback(() => setActivated(true), []);
  if (readOnlyMode) {
    return (
      <AgentSessionActivationContext.Provider value={{ activate: () => undefined, active: false }}>
        <AgentSessionContext.Provider value={READ_ONLY_AGENT_SESSION}>
          {children}
        </AgentSessionContext.Provider>
      </AgentSessionActivationContext.Provider>
    );
  }
  return (
    <AgentSessionActivationContext.Provider value={{ activate, active: activated }}>
      {activated ? (
        <ActiveAgentSessionProvider>{children}</ActiveAgentSessionProvider>
      ) : (
        <AgentSessionContext.Provider value={READ_ONLY_AGENT_SESSION}>
          {children}
        </AgentSessionContext.Provider>
      )}
    </AgentSessionActivationContext.Provider>
  );
}

export function useActivateAgentSession() {
  return useContext(AgentSessionActivationContext);
}

export function useSharedAgentSession(): UseAgentSessionResult {
  const ctx = useContext(AgentSessionContext);
  if (!ctx) {
    throw new Error(
      "useSharedAgentSession must be used within AgentSessionProvider",
    );
  }
  return ctx;
}
