import { NextResponse } from "next/server";
import { getProviderConfig } from "@/src/lib/rextora/agent/providerConfig";
import { getAiProvidersPublic } from "@/src/lib/rextora/agent/v2/providers/providerSettingsService";
import { denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";

/** Read provider configuration and prior explicit test status without billable network probes. */
export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  const config = getProviderConfig();
  const settings = getAiProvidersPublic();
  const checks = (["openai", "gemini"] as const).map((provider) => {
    const health = settings[provider];
    return {
      provider,
      model: health.selectedModel ?? "",
      configured: health.configured,
      ok: health.lastTestOk,
      lastTestAt: health.lastTestAt,
      errorKo: health.lastErrorKo,
      networkProbed: false,
    };
  });

  return NextResponse.json({
    activeProvider: config.provider,
    openaiConfigured: config.openaiConfigured,
    geminiConfigured: config.geminiConfigured,
    checks,
    checkedAt: new Date().toISOString(),
    checkMode: "saved_configuration_and_last_explicit_test",
  });
}
