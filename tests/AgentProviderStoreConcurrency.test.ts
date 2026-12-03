import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const childMode = process.env.REXTORA_PROVIDER_STORE_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("cross-process AI provider persistence", () => {
  if (childMode) {
    it("child provider writer", async () => {
      const barrier = process.env.REXTORA_PROVIDER_STORE_BARRIER;
      const provider = process.env.REXTORA_PROVIDER_STORE_PROVIDER;
      const mode = process.env.REXTORA_PROVIDER_STORE_MODE;
      if (!barrier || !provider || !mode) throw new Error("Provider writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${provider}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Provider write barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      if (mode === "credential") {
        const { saveProviderCredential } = await import("../src/lib/rextora/agent/v2/providers/providerCredentialStore");
        const secret = provider === "openai"
          ? "sk-fixture-openai-provider-store-concurrency-001"
          : "gemini-fixture-provider-store-concurrency-001";
        saveProviderCredential(provider as "openai" | "gemini", secret);
      } else {
        const { saveAiProviderSettings } = await import("../src/lib/rextora/agent/v2/providers/providerSettingsStore");
        saveAiProviderSettings({ [provider]: { enabled: false } });
      }
    });
  } else {
    async function runWriters(input: { root: string; mode: "credential" | "settings" }): Promise<string[]> {
      const barrier = path.join(input.root, "barrier");
      fs.mkdirSync(barrier, { recursive: true });
      const providers = ["openai", "gemini"] as const;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = providers.map((provider) => spawn(
        process.execPath,
        [vitestBin, "run", "tests/AgentProviderStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child provider writer"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_DATA_DIR: input.root,
            REXTORA_PROVIDER_STORE_CHILD: "1",
            REXTORA_PROVIDER_STORE_BARRIER: barrier,
            REXTORA_PROVIDER_STORE_PROVIDER: provider,
            REXTORA_PROVIDER_STORE_MODE: input.mode,
            OPENAI_API_KEY: "",
            GEMINI_API_KEY: "",
            GOOGLE_API_KEY: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ));
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 30_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < providers.length) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Provider writers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual([0, 0]);
      return output;
    }

    it("preserves both concurrently saved encrypted provider credentials", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-credential-race-"));
      roots.push(root);
      await runWriters({ root, mode: "credential" });
      const file = path.join(root, "secrets", "ai-provider-credentials.enc.json");
      const record = JSON.parse(fs.readFileSync(file, "utf8")) as { openai: unknown; gemini: unknown };
      expect(Boolean(record.openai)).toBe(true);
      expect(Boolean(record.gemini)).toBe(true);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      const previous = {
        data: process.env.REXTORA_DATA_DIR,
        openai: process.env.OPENAI_API_KEY,
        gemini: process.env.GEMINI_API_KEY,
        google: process.env.GOOGLE_API_KEY,
      };
      try {
        process.env.REXTORA_DATA_DIR = root;
        process.env.OPENAI_API_KEY = "";
        process.env.GEMINI_API_KEY = "";
        process.env.GOOGLE_API_KEY = "";
        const { resolveProviderApiKey } = await import("../src/lib/rextora/agent/v2/providers/providerCredentialStore");
        expect(Boolean(resolveProviderApiKey("openai"))).toBe(true);
        expect(Boolean(resolveProviderApiKey("gemini"))).toBe(true);
      } finally {
        if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
        else process.env.REXTORA_DATA_DIR = previous.data;
        if (previous.openai === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previous.openai;
        if (previous.gemini === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = previous.gemini;
        if (previous.google === undefined) delete process.env.GOOGLE_API_KEY;
        else process.env.GOOGLE_API_KEY = previous.google;
      }
    }, 60_000);

    it("merges concurrent provider preference patches instead of dropping one", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-settings-race-"));
      roots.push(root);
      await runWriters({ root, mode: "settings" });
      const file = path.join(root, "ai-provider-settings.json");
      const settings = JSON.parse(fs.readFileSync(file, "utf8")) as {
        openai: { enabled: boolean };
        gemini: { enabled: boolean };
      };
      expect(settings.openai.enabled).toBe(false);
      expect(settings.gemini.enabled).toBe(false);
    }, 60_000);
  }
});
