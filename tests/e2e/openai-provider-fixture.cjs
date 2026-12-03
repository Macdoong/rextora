/* Test-only OpenAI fixture. Loaded only by playwright.provider-fixture.config.ts. */
const fs = require("node:fs");

const apiKey = "rextora-openai-fixture-key-not-a-secret";
const logPath = process.env.REXTORA_PROVIDER_FIXTURE_LOG;
if (!logPath) throw new Error("REXTORA_PROVIDER_FIXTURE_LOG is required");

const originalFetch = globalThis.fetch;
globalThis.fetch = async function fixtureFetch(input, init) {
  const requestUrl = typeof input === "string" || input instanceof URL ? input : input.url;
  const url = new URL(requestUrl);
  if (url.hostname !== "api.openai.com") return originalFetch(input, init);

  const request = new Request(input, init);
  const method = request.method.toUpperCase();
  const authorizationMatched = request.headers.get("authorization") === `Bearer ${apiKey}`;
  const bodyText = method === "GET" ? "" : await request.clone().text();
  const isReadinessCheck = bodyText.includes("Confirm readiness with the required JSON.");
  const kind = url.pathname === "/v1/models"
    ? "model_catalog"
    : url.pathname === "/v1/chat/completions"
      ? isReadinessCheck ? "provider_test" : "reasoning"
      : "unexpected_endpoint";

  fs.appendFileSync(logPath, `${JSON.stringify({ method, path: url.pathname, kind, authorizationMatched })}\n`);

  if (!authorizationMatched) {
    return Response.json({ error: { message: "Fixture authorization did not match.", type: "invalid_api_key" } }, { status: 401 });
  }
  if (method === "GET" && url.pathname === "/v1/models") {
    return Response.json({ data: [{ id: "gpt-5-mini" }] });
  }
  if (method === "POST" && url.pathname === "/v1/chat/completions") {
    const content = isReadinessCheck
      ? JSON.stringify({ ok: true, summary: "read-only canary" })
      : JSON.stringify({
          goal: "prepare_search_plan",
          decision: "BTCUSDT 15분봉 공급·수요 가설을 검증 계획으로 정리합니다.",
          decisionReason: "후보는 실제 과거 데이터에서 검증하기 전까지 성과가 확인되지 않은 가설입니다.",
          recommendedAction: "범위와 실행 한도를 검토한 뒤 승인하세요.",
          researchHypotheses: [{
            titleKo: "공급·수요 구간 재진입 가설",
            hypothesisKo: "명시된 공급·수요 구간 재진입 뒤의 가격 반응을 검증합니다.",
            rationaleKo: "이는 검증 전 가설이며 수익성 주장이 아닙니다.",
            testablePredictionKo: "저장된 BTCUSDT 15분봉 실험의 실제 결과를 사전 기준과 비교합니다.",
            falsificationCriteriaKo: "사전 통과 기준을 충족하지 못하면 가설을 기각합니다.",
            assumptionsKo: ["거래 비용과 실제 저장 데이터만 판정에 사용합니다."],
            patternSpaceId: "supply_demand",
          }],
        });
    return Response.json({
      id: "chatcmpl_rextora_fixture",
      choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 160, completion_tokens: 120, total_tokens: 280 },
    });
  }
  return Response.json({ error: { message: "Endpoint not enabled in the local fixture.", type: "fixture_endpoint_denied" } }, { status: 404 });
};
