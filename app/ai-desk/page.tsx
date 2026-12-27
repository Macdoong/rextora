import { AgentPanel } from "@/components/rextora/agent/AgentPanel";

export default async function AiDeskPage({
  searchParams,
}: {
  searchParams?: Promise<{ jobId?: string | string[] }>;
}) {
  const params = await searchParams;
  const requestedJobId = Array.isArray(params?.jobId) ? params.jobId[0] : params?.jobId;
  const jobId = requestedJobId?.trim() || null;
  return (
    <div className="rextora-page rextora-ai-desk-page">
      <section aria-label="AI 연구 워크스페이스" className="rextora-ai-desk-workspace">
        <AgentPanel variant="workspace" shared initialResearchJobId={jobId} />
      </section>
      <footer><small>저장된 작업과 검증 근거를 확인하세요. 최종 결정은 사용자에게 있습니다.</small></footer>
    </div>
  );
}
