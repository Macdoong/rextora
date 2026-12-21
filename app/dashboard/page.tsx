
import { LifecycleDashboard } from "@/components/rextora/dashboard/LifecycleDashboard";
import { AgentPanel } from "@/components/rextora/agent/AgentPanel";
import { ClientHydrated } from "@/components/rextora/ClientHydrated";
import "@/components/rextora/dashboard/workspace-v3.css";

export default function DashboardPage() {
  return (
    <div className="rextora-page rextora-dashboard-page op-page v3-oc-page ws-v3">
      <div role="region" title="운영센터" aria-label="운영센터"><LifecycleDashboard /></div>
      <section
        className="rextora-dashboard-agent-section op-ai-panel v3-oc-agent-legacy"
        aria-label="AI 트레이딩 직원"
      >
        <div className="rextora-dashboard-agent-head">
          <h2 className="rextora-dashboard-section-title">AI 트레이딩 직원</h2>
          <p className="rextora-dashboard-section-desc">
            연구·검증 질문은 여기서 이어갈 수 있습니다. 전역 AI를 열면 이 영역은
            자동으로 숨겨집니다.
          </p>
        </div>
        <ClientHydrated
          fallback={
            <div
              className="rextora-dashboard-agent-fallback"
              aria-label="AI 직원 대화 준비 중"
            />
          }
        >
          <AgentPanel shared />
        </ClientHydrated>
      </section>
    </div>
  );
}
