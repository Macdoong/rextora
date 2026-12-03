import { PageHeader } from "@/components/ui/primitives";
import { AgentPanel } from "@/components/rextora/agent/AgentPanel";

export default function AiDeskPage() {
  return (
    <main className="rextora-page rextora-ai-desk-page">
      <PageHeader
        title="AI Desk"
        description="연구 목표를 설명하면 실제 저장된 작업과 검증 근거를 함께 살펴봅니다. 최종 결정은 사용자에게 있습니다."
      />
      <section aria-label="AI 연구 워크스페이스" className="rextora-ai-desk-workspace">
        <AgentPanel variant="workspace" shared />
      </section>
    </main>
  );
}
