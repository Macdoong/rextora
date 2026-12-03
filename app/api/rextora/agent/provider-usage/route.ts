import { NextResponse } from "next/server";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";
import {
  readProviderMonthlySpendBudgetStatus,
  readProviderUsageSummary,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";

/** GET /api/rextora/agent/provider-usage — the caller's own recorded usage only. */
export function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  try {
    return NextResponse.json({
      ok: true,
      data: readProviderUsageSummary(auth.user.userId),
      monthlySpendBudget: readProviderMonthlySpendBudgetStatus(auth.user.userId),
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "AI 사용량 기록을 불러오지 못했습니다." },
      { status: 500 },
    );
  }
}

/** PATCH /api/rextora/agent/provider-usage — set only this owner's estimate ceiling. */
export async function PATCH(request: Request) {
  const denied = await denyUnlessPermitted(request, "agent:operate");
  if (denied) return denied;
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "INVALID_REQUEST" }, { status: 400 });
  }
  if (!Object.prototype.hasOwnProperty.call(body, "monthlyLimitUsd")) {
    return NextResponse.json({ ok: false, error: "INVALID_SPEND_CAP" }, { status: 400 });
  }
  const monthlyLimitUsd = body.monthlyLimitUsd;
  if (monthlyLimitUsd !== null && typeof monthlyLimitUsd !== "number") {
    return NextResponse.json({ ok: false, error: "INVALID_SPEND_CAP" }, { status: 400 });
  }
  const perResearchRunLimitUsd = body.perResearchRunLimitUsd;
  if (
    perResearchRunLimitUsd !== undefined && perResearchRunLimitUsd !== null &&
    typeof perResearchRunLimitUsd !== "number"
  ) return NextResponse.json({ ok: false, error: "INVALID_RESEARCH_SPEND_CAP" }, { status: 400 });

  try {
    setOwnerMonthlyEstimatedSpendCapUsd(
      auth.user.userId,
      monthlyLimitUsd as number | null,
      perResearchRunLimitUsd as number | null | undefined,
    );
    return NextResponse.json({
      ok: true,
      monthlySpendBudget: readProviderMonthlySpendBudgetStatus(auth.user.userId),
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "SPEND_CAP_SAVE_FAILED";
    const status = code === "INVALID_PROVIDER_SPEND_CAP" ||
      code === "PROVIDER_SPEND_CAP_EXCEEDS_OPERATOR_LIMIT" ||
      code === "INVALID_PROVIDER_RESEARCH_SPEND_CAP" ||
      code === "PROVIDER_RESEARCH_SPEND_CAP_EXCEEDS_MONTHLY_LIMIT" ||
      code === "PROVIDER_MONTHLY_SPEND_CAP_REQUIRED_FOR_RESEARCH_CAP"
      ? 400
      : 500;
    return NextResponse.json({ ok: false, error: code }, { status });
  }
}
