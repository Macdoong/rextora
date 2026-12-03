import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  credentialFingerprint,
  deleteProviderCredential,
  describeProviderCredentialIssue,
  resolveProviderApiKey,
  saveProviderCredential,
} from "@/src/lib/rextora/agent/v2/providers/providerCredentialStore";
import { getAiProvidersPublic } from "@/src/lib/rextora/agent/v2/providers/providerSettingsService";
import { preferDefaultModel } from "@/src/lib/rextora/agent/v2/providers/providerCatalog";
import { OPENAI_RECOMMENDED_MODEL } from "@/src/lib/rextora/agent/v2/providers/providerTypes";
import {
  isProviderRuntimeActive,
  isProviderRuntimeEmergencyDisabled,
  resolveProviderRuntime,
} from "@/src/lib/rextora/agent/v2/providers/providerRuntimeConfig";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";

function credentialFilePath(): string {
  return path.join(rextoraDataRoot(), "secrets", "ai-provider-credentials.enc.json");
}

function secretsDirPath(): string {
  return path.join(rextoraDataRoot(), "secrets");
}

function masterKeyFilePath(): string {
  return path.join(rextoraDataRoot(), "secrets", ".master.key");
}

describe("Agent V2 provider credentials", () => {
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevEmergency = process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;

  beforeEach(() => {
    delete process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;
  });

  afterEach(() => {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevEmergency === undefined) {
      delete process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;
    } else {
      process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = prevEmergency;
    }
    try {
      deleteProviderCredential("openai");
      deleteProviderCredential("gemini");
    } catch {
      /* ignore */
    }
  });

  it("never returns apiKey fields from public GET payload", () => {
    const pub = getAiProvidersPublic() as Record<string, unknown>;
    const raw = JSON.stringify(pub);
    expect(raw).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(pub).not.toHaveProperty("apiKey");
    expect(pub.openai).not.toHaveProperty("apiKey");
    expect(pub.gemini).not.toHaveProperty("apiKey");
  });

  it("persists credentials encrypted and resolves without returning plaintext via public API", () => {
    process.env.OPENAI_API_KEY = "";
    const key = "sk-test-provider-credential-security-key-0001";
    const { fingerprint } = saveProviderCredential("openai", key);
    expect(fingerprint).toBe(credentialFingerprint(key));
    expect(resolveProviderApiKey("openai")).toBe(key);
    const pub = getAiProvidersPublic();
    expect(pub.openai.configured).toBe(true);
    expect(pub.openai.fingerprint).toBe(fingerprint);
    expect(JSON.stringify(pub)).not.toContain(key);
    const credFile = credentialFilePath();
    expect(fs.existsSync(credFile)).toBe(true);
    const disk = fs.readFileSync(credFile, "utf8");
    expect(disk).not.toContain(key);
    expect(disk).toContain("ciphertext");
    const mode = fs.statSync(credFile).mode & 0o777;
    expect(mode).toBe(0o600);
    deleteProviderCredential("openai");
    expect(resolveProviderApiKey("openai")).toBeUndefined();
  });

  it("fails closed without replacing an existing malformed master key", () => {
    const keyPath = masterKeyFilePath();
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, "invalid-key-material", "utf8");
    fs.rmSync(credentialFilePath(), { force: true });

    expect(() => saveProviderCredential("openai", "sk-test-provider-key-for-invalid-master"))
      .toThrow(/SECURE_STORAGE_KEY_INVALID/);
    expect(fs.readFileSync(keyPath, "utf8")).toBe("invalid-key-material");
    expect(fs.existsSync(credentialFilePath())).toBe(false);
  });

  it("does not recreate a missing master key while resolving a stored credential", () => {
    const originalDataRoot = process.env.REXTORA_DATA_DIR;
    const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-readonly-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    try {
      process.env.OPENAI_API_KEY = "";
      const key = "sk-test-provider-credential-with-missing-master-key";
      saveProviderCredential("openai", key);
      const keyPath = masterKeyFilePath();
      const credentialPath = credentialFilePath();
      const credentialBefore = fs.readFileSync(credentialPath);
      fs.rmSync(keyPath, { force: true });

      expect(resolveProviderApiKey("openai")).toBeUndefined();
      const status = getAiProvidersPublic();
      expect(status.openai.configured).toBe(false);
      expect(status.openai.lastErrorKo).toContain("저장된 AI 공급자 인증 정보를 복호화하지 못했습니다");
      expect(fs.existsSync(keyPath)).toBe(false);
      expect(fs.readFileSync(credentialPath).equals(credentialBefore)).toBe(true);
    } finally {
      if (originalDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = originalDataRoot;
      fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
    }
  });

  it("does not create the secrets directory while reading unconfigured provider status", () => {
    const originalDataRoot = process.env.REXTORA_DATA_DIR;
    const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-status-read-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    try {
      process.env.OPENAI_API_KEY = "";
      process.env.GEMINI_API_KEY = "";

      expect(getAiProvidersPublic().openai.configured).toBe(false);
      expect(getAiProvidersPublic().gemini.configured).toBe(false);
      expect(fs.existsSync(secretsDirPath())).toBe(false);
    } finally {
      if (originalDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = originalDataRoot;
      fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
    }
  });

  it("does not create a replacement master key over another provider's encrypted credential", () => {
    const originalDataRoot = process.env.REXTORA_DATA_DIR;
    const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-key-loss-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    try {
      process.env.OPENAI_API_KEY = "";
      process.env.GEMINI_API_KEY = "";
      saveProviderCredential("gemini", "gemini-test-credential-preserved-after-key-loss");
      const keyPath = masterKeyFilePath();
      const credentialPath = credentialFilePath();
      const credentialBefore = fs.readFileSync(credentialPath);
      fs.rmSync(keyPath, { force: true });

      expect(() => saveProviderCredential(
        "openai",
        "sk-test-provider-save-after-master-key-loss",
      )).toThrow(/SECURE_STORAGE_MASTER_KEY_MISSING/);
      expect(fs.existsSync(keyPath)).toBe(false);
      expect(fs.readFileSync(credentialPath).equals(credentialBefore)).toBe(true);
    } finally {
      if (originalDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = originalDataRoot;
      fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
    }
  });

  it("preserves a malformed credential record instead of overwriting it on save", () => {
    const originalDataRoot = process.env.REXTORA_DATA_DIR;
    const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-record-corrupt-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    try {
      process.env.OPENAI_API_KEY = "";
      process.env.GEMINI_API_KEY = "";
      saveProviderCredential("gemini", "gemini-test-credential-before-record-corruption");
      const credentialPath = credentialFilePath();
      const malformed = "{\"schemaVersion\":1,\"openai\":{\"ciphertext\":";
      fs.writeFileSync(credentialPath, malformed, "utf8");

      expect(() => saveProviderCredential(
        "openai",
        "sk-test-provider-save-after-record-corruption",
      )).toThrow(/SECURE_STORAGE_CREDENTIAL_RECORD_INVALID/);
      expect(fs.readFileSync(credentialPath, "utf8")).toBe(malformed);
      expect(() => deleteProviderCredential("gemini"))
        .toThrow(/SECURE_STORAGE_CREDENTIAL_RECORD_INVALID/);
      expect(fs.readFileSync(credentialPath, "utf8")).toBe(malformed);
    } finally {
      if (originalDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = originalDataRoot;
      fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
    }
  });

  it("reports structurally malformed credential data without throwing or altering it", () => {
    const originalDataRoot = process.env.REXTORA_DATA_DIR;
    const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-record-shape-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    try {
      process.env.OPENAI_API_KEY = "";
      process.env.GEMINI_API_KEY = "";
      fs.mkdirSync(secretsDirPath(), { recursive: true });
      fs.writeFileSync(masterKeyFilePath(), "synthetic-isolated-provider-master-key-material-0001", "utf8");
      const credentialPath = credentialFilePath();
      const malformed = JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        openai: "not-an-encrypted-entry",
        gemini: null,
      });
      fs.writeFileSync(credentialPath, malformed, "utf8");

      expect(() => resolveProviderApiKey("openai")).not.toThrow();
      expect(resolveProviderApiKey("openai")).toBeUndefined();
      expect(() => getAiProvidersPublic()).not.toThrow();
      const publicStatus = getAiProvidersPublic();
      expect(publicStatus.openai.configured).toBe(false);
      expect(publicStatus.openai.lastErrorKo).toContain("저장된 AI 공급자 인증 정보를 읽지 못했습니다");
      expect(fs.readFileSync(credentialPath, "utf8")).toBe(malformed);
    } finally {
      if (originalDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = originalDataRoot;
      fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
    }
  });

  it("rejects invalid short keys", () => {
    expect(() => saveProviderCredential("openai", "short")).toThrow(
      /INVALID_API_KEY/,
    );
  });

  it("rejects OpenAI env keys with non-ASCII corruption", () => {
    process.env.OPENAI_API_KEY = "sk-test-bad-\u0441yrillic";
    expect(resolveProviderApiKey("openai")).toBeUndefined();
    expect(describeProviderCredentialIssue("openai")).toMatch(/문자/);
  });

  it("recommends the current OpenAI migration target only when present in catalog", () => {
    expect(
      preferDefaultModel("openai", [
        {
          id: "gpt-4o-mini",
          labelKo: "gpt-4o-mini",
          provider: "openai",
          supportsStructuredOutput: true,
          supportsGenerateContent: true,
          profile: "conversation",
        },
      ]),
    ).toBeNull();
    expect(
      preferDefaultModel("openai", [
        {
          id: OPENAI_RECOMMENDED_MODEL,
          labelKo: "GPT-5 mini",
          provider: "openai",
          supportsStructuredOutput: true,
          supportsGenerateContent: true,
          profile: "conversation",
          recommendedDefault: true,
        },
      ]),
    ).toBe(OPENAI_RECOMMENDED_MODEL);
  });

  it("prefers GPT-5.6 Terra over the deprecated GPT-5 mini when both are listed", () => {
    expect(OPENAI_RECOMMENDED_MODEL).toBe("gpt-5.6-terra");
    expect(
      preferDefaultModel("openai", [
        {
          id: "gpt-5-mini",
          labelKo: "GPT-5 mini (종료 예정)",
          provider: "openai",
          supportsStructuredOutput: true,
          supportsGenerateContent: true,
          profile: "conversation",
        },
        {
          id: "gpt-5.6-terra",
          labelKo: "GPT-5.6 Terra (권장)",
          provider: "openai",
          supportsStructuredOutput: true,
          supportsGenerateContent: true,
          profile: "conversation",
          recommendedDefault: true,
        },
      ]),
    ).toBe("gpt-5.6-terra");
  });

  it("activates runtime from credentials and respects emergency disable", () => {
    process.env.OPENAI_API_KEY = "";
    process.env.GEMINI_API_KEY = "gemini-test-key-for-runtime-activation";
    expect(isProviderRuntimeActive()).toBe(true);
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "true";
    expect(isProviderRuntimeEmergencyDisabled()).toBe(true);
    expect(isProviderRuntimeActive()).toBe(false);
  });

  it("session selection overrides default provider", () => {
    process.env.OPENAI_API_KEY = "sk-test-session-override-openai-key-aaaa";
    process.env.GEMINI_API_KEY = "gemini-test-session-override-key";
    const runtime = resolveProviderRuntime({
      provider: "gemini",
      model: "gemini-2.5-flash",
    });
    expect(runtime.provider).toBe("gemini");
    expect(runtime.model).toBe("gemini-2.5-flash");
    expect(runtime.source).toBe("session");
  });
});
