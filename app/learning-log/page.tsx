import "./learning-log.css";
import Link from "next/link";
import { LearningLogPanel } from "@/components/rextora/learning/LearningLogPanel";
import { getLearningLogViewModel } from "@/src/lib/rextora/learningLogger";

export default function LearningLogPage() {
  const view = getLearningLogViewModel(50);
  return (
    <div className="rextora-page rx-learning-page space-y-4" data-testid="learning-log-page">
      <header className="studio-row"><h1>학습 기록</h1>
        <nav className="studio-actions"><Link href="/trades">거래 기록</Link><Link href="/ai-reports">AI 분석 보고</Link></nav>
      </header>
        <LearningLogPanel
          recordsAvailable={view.recordsAvailable}
        logs={view.logs}
        showDebugCandidates={view.showDebugCandidates}
        coinRates={view.coinRates}
        signalRates={view.signalRates}
      />
    </div>
  );
}
