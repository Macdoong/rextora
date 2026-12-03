import { NextResponse } from "next/server";
import { getApiStatus } from "@/src/lib/rextora/apiStatusService";
import { generateAiBriefing } from "@/src/lib/rextora/aiBriefingService";
import { getAlertHistory, getAlertRules } from "@/src/lib/rextora/alertRuleEngine";
import { dashboardDataSeed } from "@/src/lib/rextora/seedData";
import { getStrategies } from "@/src/lib/rextora/strategyRepository";
import { denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";

export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  return NextResponse.json({
    dataProvenance: {
      source: "demo_seed",
      researchEvidence: "none",
      warningKo: "이 응답의 거래·전략 수치는 예시 시드 데이터이며 실제 계정 상태나 완료된 연구 결과가 아닙니다.",
    },
    ...dashboardDataSeed,
    api: getApiStatus(),
    strategies: getStrategies(),
    alertRules: getAlertRules(),
    alertHistory: getAlertHistory(),
    briefing: generateAiBriefing()
  });
}
