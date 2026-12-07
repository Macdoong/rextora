import { describe, expect, it } from "vitest";
import { isLocalShadowResearchRequest } from "../src/lib/rextora/scalpArenaResearch/localShadowResearchAccess";

const enabledDevelopment = {
  NODE_ENV: "development",
  REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED: "true",
};

function request(url: string, headers: Record<string, string> = {}) {
  const parsed = new URL(url);
  return new Request(url, { headers: { host: parsed.host, ...headers } });
}

describe("local-only Arena shadow research access", () => {
  it("requires explicit local development configuration and a direct loopback host", () => {
    expect(isLocalShadowResearchRequest(request("http://127.0.0.1:3000/api/research"), enabledDevelopment)).toBe(true);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research"), enabledDevelopment)).toBe(true);
    expect(isLocalShadowResearchRequest(request("http://[::1]:3000/api/research"), enabledDevelopment)).toBe(true);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research"), { ...enabledDevelopment, REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED: "false" })).toBe(false);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research"), { ...enabledDevelopment, NODE_ENV: "production" })).toBe(false);
  });

  it("rejects public, forwarded, mismatched-host, and cross-origin requests", () => {
    expect(isLocalShadowResearchRequest(request("https://research.example/api/research"), enabledDevelopment)).toBe(false);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research", { host: "research.example" }), enabledDevelopment)).toBe(false);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research", { "x-forwarded-for": "127.0.0.1" }), enabledDevelopment)).toBe(false);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research", { "x-forwarded-host": "localhost:3000" }), enabledDevelopment)).toBe(false);
    expect(isLocalShadowResearchRequest(request("http://localhost:3000/api/research", { origin: "https://research.example" }), enabledDevelopment)).toBe(false);
  });
});
