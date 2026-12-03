import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readProviderMonthlySpendBudgetStatus,
  recordProviderUsage,
  reserveProviderSpend,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";

let root = "";
let previousRoot: string | undefined;
let previousCap: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-ledger-corruption-"));
  previousRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  previousCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = root;
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousRoot;
  if (previousCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousCap;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("provider spend ledger corruption", () => {
  it("must not let a negative persisted estimate reduce committed spend", () => {
    const ownerUserId = "corrupted-ledger-owner";
    const now = new Date("2026-10-20T12:00:00.000Z");
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "historical-priced-request",
      turnId: "historical-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10_000,
      outputTokens: 1_000,
      totalTokens: 11_000,
      observedAt: now.toISOString(),
    });

    const digest = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const file = path.join(root, `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as {
      schemaVersion: number;
      records: Array<{ priceSnapshot?: { estimatedCostUsd?: number | null } | null }>;
    };
    ledger.records[0]!.priceSnapshot!.estimatedCostUsd = -1;
    fs.writeFileSync(file, JSON.stringify(ledger), "utf8");

    expect(() => reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "must-not-be-reserved",
      turnId: "new-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");

    expect(() => readProviderMonthlySpendBudgetStatus(ownerUserId, now))
      .toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    const after = JSON.parse(fs.readFileSync(file, "utf8")) as { records: unknown[] };
    expect(after.records).toHaveLength(1);
  });

  it("rejects a persisted estimate that does not reconcile to its token evidence", () => {
    const ownerUserId = "inconsistent-ledger-owner";
    const now = new Date("2026-10-20T12:00:00.000Z");
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "priced-request-with-tampered-cost",
      turnId: "tampered-cost-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10_000,
      outputTokens: 1_000,
      totalTokens: 11_000,
      observedAt: now.toISOString(),
    });

    const digest = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const file = path.join(root, `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as {
      schemaVersion: number;
      records: Array<{ priceSnapshot?: { estimatedCostUsd?: number | null } | null }>;
    };
    ledger.records[0]!.priceSnapshot!.estimatedCostUsd = 0;
    fs.writeFileSync(file, JSON.stringify(ledger), "utf8");

    expect(() => reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "must-not-be-reserved",
      turnId: "new-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    expect(() => readProviderMonthlySpendBudgetStatus(ownerUserId, now))
      .toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
  });

  it("rejects a self-consistent estimate built from tampered provider price rates", () => {
    const ownerUserId = "tampered-price-snapshot-owner";
    const now = new Date("2026-10-20T12:00:00.000Z");
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "priced-request-with-forged-rates",
      turnId: "forged-rate-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 100_000,
      outputTokens: 10_000,
      totalTokens: 110_000,
      observedAt: now.toISOString(),
    });

    const digest = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const file = path.join(root, `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as {
      schemaVersion: number;
      records: Array<{ priceSnapshot?: {
        inputUsdPerMillionTokens: number;
        cachedInputUsdPerMillionTokens?: number;
        outputUsdPerMillionTokens: number;
        estimatedCostUsd: number | null;
      } | null }>;
    };
    const snapshot = ledger.records[0]!.priceSnapshot!;
    snapshot.inputUsdPerMillionTokens = 0;
    snapshot.cachedInputUsdPerMillionTokens = 0;
    snapshot.outputUsdPerMillionTokens = 0;
    snapshot.estimatedCostUsd = 0;
    fs.writeFileSync(file, JSON.stringify(ledger), "utf8");

    expect(() => reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "must-not-be-reserved-after-price-tampering",
      turnId: "next-turn-after-price-tampering",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    expect(() => readProviderMonthlySpendBudgetStatus(ownerUserId, now))
      .toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    const after = JSON.parse(fs.readFileSync(file, "utf8")) as { records: unknown[] };
    expect(after.records).toHaveLength(1);
  });

  it("rejects a persisted cached-input count larger than its prompt-token total", () => {
    const ownerUserId = "impossible-cached-input-ledger-owner";
    const now = new Date("2026-10-20T12:00:00.000Z");
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "valid-cached-request",
      turnId: "valid-cached-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10,
      cachedInputTokens: 5,
      outputTokens: 2,
      totalTokens: 12,
      observedAt: now.toISOString(),
    });

    const digest = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const file = path.join(root, `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as {
      records: Array<{
        cachedInputTokens?: number | null;
        priceSnapshot?: { estimatedCostUsd?: number | null } | null;
      }>;
    };
    ledger.records[0]!.cachedInputTokens = 11;
    // A null estimate otherwise reconciles with the pricing calculator's
    // unavailable result for the impossible cached-token subset.
    ledger.records[0]!.priceSnapshot!.estimatedCostUsd = null;
    fs.writeFileSync(file, JSON.stringify(ledger), "utf8");

    expect(() => readProviderMonthlySpendBudgetStatus(ownerUserId, now))
      .toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    expect(() => reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "must-not-use-impossible-cached-count",
      turnId: "next-turn-after-impossible-cache-count",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
  });
});
