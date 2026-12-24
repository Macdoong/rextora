import "./alerts-workbench.css";
import { AlertPanel } from "@/components/rextora/AlertPanel";
import { PageHeader } from "@/components/rextora/StatusCards";
import { getAlertSettings, getAssistantStatus, getRecentAlerts } from "@/src/lib/rextora/telegramAssistant";

export default function AlertsPage() {
  const telegramStatus = getAssistantStatus();

  return (
    <div className="rextora-page rx-alerts-page" data-testid="alerts-page">
      <PageHeader
        title="알림 센터"
        description="봇 상태, 진입 후보, 진입/청산, Paper 모니터링 및 위험 상황을 확인하는 알림 센터입니다."
      />
      <AlertPanel
        telegramStatus={telegramStatus}
        settings={getAlertSettings()}
        alerts={getRecentAlerts()}
      />
    </div>
  );
}
