import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasBinanceCredentials, hasTelegramCredentials } from "../src/lib/rextora/env";
import {
  evaluateExternalSideEffectPolicy,
  getExternalIsolationTelemetry,
  resetExternalIsolationTelemetryForTests,
} from "../src/lib/rextora/storage/externalSideEffectGuard";
import {
  getTelegramStatus,
  sendTelegramMessage,
  sendTestMessage,
} from "../src/lib/rextora/telegramService";
import { OpenAIAdapter } from "../src/lib/rextora/agent/providers/openaiAdapter";
import { GeminiAdapter } from "../src/lib/rextora/agent/providers/geminiAdapter";

const ORIG_ENV = { ...process.env };

describe("PHASE 14-D External Side-Effect Isolation Guard (12 scenarios)", () => {
  beforeEach(() => {
    resetExternalIsolationTelemetryForTests();
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rx-ext-iso-"));
    delete process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY;
    delete process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS;
  });

  afterEach(() => {
    const tmp = process.env.REXTORA_DATA_DIR;
    for (const k of Object.keys(process.env)) {
      if (!(k in ORIG_ENV)) delete process.env[k];
      else process.env[k] = ORIG_ENV[k];
    }
    if (tmp && tmp.includes("rx-ext-iso-")) fs.rmSync(tmp, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("1. isolated runtime without credentials blocks telegram & returns isolated-blocked", async () => {
    delete process.env.TG_TOKEN;
    delete process.env.TG_CHAT_ID;
    const status = getTelegramStatus();
    expect(status.configured).toBe(false);
    expect(status.serviceState).toBe("isolated-blocked");
    const res = await sendTestMessage();
    expect(res.ok).toBe(false);
    expect("blocked" in res && res.blocked).toBe(true);
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
  });

  it("2. synthetic inherited TG_TOKEN/TG_CHAT_ID & BINANCE_* cannot enable delivery in isolation", async () => {
    process.env.TG_TOKEN = "synthetic-do-not-send-token";
    process.env.TG_CHAT_ID = "999999999";
    process.env.BINANCE_API_KEY = "synthetic-binance-key";
    process.env.BINANCE_API_SECRET = "synthetic-binance-secret";
    expect(hasTelegramCredentials()).toBe(false);
    expect(hasBinanceCredentials()).toBe(false);
    const res = await sendTelegramMessage("synthetic warning");
    expect(res.ok).toBe(false);
    expect("code" in res && res.code).toBe("EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION");
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
  });

  it("3. conflicting policy flags fail closed", () => {
    process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY = "allow";
    process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS = "1";
    const d = evaluateExternalSideEffectPolicy("telegram");
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("EXTERNAL_SIDE_EFFECT_POLICY_INVALID");
  });

  it("4. REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY=allow cannot override isolated runtime", async () => {
    process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY = "allow";
    process.env.TG_TOKEN = "synthetic-token";
    process.env.TG_CHAT_ID = "12345";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await sendTestMessage();
    expect(res.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
  });

  it("5. invalid policy string fails closed", () => {
    process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY = "maybe";
    const d = evaluateExternalSideEffectPolicy("webhook");
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("EXTERNAL_SIDE_EFFECT_POLICY_INVALID");
  });

  it("6. direct AI provider adapters block outbound fetch in isolation", async () => {
    process.env.OPENAI_API_KEY = "sk-synthetic-never-sent";
    process.env.GEMINI_API_KEY = "gm-synthetic-never-sent";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const oa = await new OpenAIAdapter("gpt-4o-mini").call({} as never, new AbortController().signal);
    const gm = await new GeminiAdapter("gemini-2.5-flash").call({} as never, new AbortController().signal);
    expect(oa.ok).toBe(false);
    expect(gm.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
    expect(getExternalIsolationTelemetry().byTransportBlocked.ai_provider).toBeGreaterThanOrEqual(2);
  });

  it("7. child OS process inherits REXTORA_ISOLATED_RUNTIME=1 and blocks telegram", async () => {
    const code = `
      import { createServer } from "vite";
      const srv = await createServer({ root: process.cwd(), configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", resolve: { alias: { "@": process.cwd() } } });
      try {
        const g = await srv.ssrLoadModule("/src/lib/rextora/storage/externalSideEffectGuard.ts");
        const tg = await srv.ssrLoadModule("/src/lib/rextora/telegramService.ts");
        const d = g.evaluateExternalSideEffectPolicy("telegram");
        const res = await tg.sendTestMessage();
        console.log(JSON.stringify({ d, res, tel: g.getExternalIsolationTelemetry() }));
      } finally {
        await srv.close();
      }
    `;
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
        cwd: process.cwd(),
        env: { ...process.env, REXTORA_ISOLATED_RUNTIME: "1", TG_TOKEN: "synthetic", TG_CHAT_ID: "123" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += d.toString(); });
      child.stderr.on("data", (d) => { stderr += d.toString(); });
      child.on("close", (c) => resolve({ code: c, stdout, stderr }));
    });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout.trim().split("\n").pop()!);
    expect(parsed.d.allowed).toBe(false);
    expect(parsed.d.code).toBe("EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION");
    expect(parsed.res.ok).toBe(false);
    expect(parsed.tel.actualOutboundTransportInvocations).toBe(0);
  });

  it("8. explicit deny policy blocks non-isolated runtime without invoking fetch", () => {
    delete process.env.REXTORA_ISOLATED_RUNTIME;
    delete process.env.REXTORA_DATA_DIR;
    delete process.env.VITEST;
    delete process.env.VITEST_WORKER_ID;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.REXTORA_EXTERNAL_SIDE_EFFECTS_POLICY = "deny";
    const d = evaluateExternalSideEffectPolicy("email");
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.code).toBe("EXTERNAL_SIDE_EFFECT_POLICY_DENIED");
  });

  it("9. false success response prevented: blocked telegram never returns ok=true", async () => {
    const res = await sendTestMessage();
    expect(res.ok).toBe(false);
    expect(res.message).not.toContain("전송됨");
    expect(res.message).not.toContain("mock 테스트 메시지가 기록되었습니다");
  });

  it("10. Binance outbound HTTP client blocks publicGet and signedGet in isolation with zero fetch calls", async () => {
    process.env.BINANCE_API_KEY = "synthetic-binance-key";
    process.env.BINANCE_API_SECRET = "synthetic-binance-secret";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { publicGet, signedGet } = await import("../src/lib/rextora/binance/binanceHttpClient");
    await expect(publicGet("/fapi/v1/time")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION/);
    await expect(signedGet("/fapi/v2/account")).rejects.toThrow(/EXTERNAL_SIDE_EFFECT_BLOCKED_IN_ISOLATION/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getExternalIsolationTelemetry().actualOutboundTransportInvocations).toBe(0);
    expect(getExternalIsolationTelemetry().byTransportBlocked.public_market_data).toBeGreaterThanOrEqual(1);
    expect(getExternalIsolationTelemetry().byTransportBlocked.exchange_api).toBeGreaterThanOrEqual(1);
  });
});
