/** Owner-scoped token usage evidence; monetary cost stays unknown without a price source. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { writeAtomicJsonFile } from "@/src/lib/rextora/storage/atomicJsonWrite";
import { withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { ProviderSpendBudgetEstimate } from "../../types";
import type { AiProviderId } from "./providerTypes";
import {
  calculateEstimatedProviderUsageCost,
  isAuthenticProviderUsagePriceSnapshot,
  snapshotProviderUsagePrice,
  type ProviderUsagePriceSnapshot,
} from "./providerUsagePricing";

export interface ProviderUsageRecordInput {
  ownerUserId: string;
  reasoningRequestId: string;
  turnId: string | null;
  /** Server-resolved AI session for owner-scoped usage auditing. */
  sessionId?: string | null;
  provider: AiProviderId;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** Provider-reported cache-read input tokens; absent when the API omits it. */
  cachedInputTokens?: number | null;
  observedAt?: string;
}

interface ProviderUsageRecord {
  reasoningRequestId: string;
  turnId: string | null;
  /** Optional for compatibility with historical schema-v1 records. */
  sessionId?: string | null;
  /** Linked only after the matching server-persisted approved plan exists. */
  planId?: string | null;
  /** Linked only after the terminal receipt contains this session/plan/job tuple. */
  researchJobId?: string | null;
  /** Initial request id retained as the stable budget scope across plan revisions. */
  researchSpendScopeId?: string | null;
  /** Frozen owner-selected per-research-run cap; null means monthly cap only. */
  researchSpendLimitUsd?: number | null;
  provider: AiProviderId;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** Optional for compatibility with older ledger records/providers. */
  cachedInputTokens?: number | null;
  observedAt: string;
  priceSnapshot?: ProviderUsagePriceSnapshot | null;
  /** Conservative preflight estimate retained when provider usage is unavailable. */
  reservedUsd?: number | null;
  reservedMonth?: string | null;
  reservationState?: "pending" | "usage_unknown" | "settled";
}

interface ProviderUsageLedger {
  schemaVersion: 1;
  records: ProviderUsageRecord[];
}

export interface ProviderUsageSummary {
  requestCount: number;
  usageReportedCount: number;
  usageUnavailableCount: number;
  /** Number of requests with an explicitly reported input-token count. */
  inputTokenReportedCount?: number;
  /** Number of requests with an explicitly reported output-token count. */
  outputTokenReportedCount?: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Sum of provider-reported cached input tokens; unavailable records are excluded. */
  cachedInputTokens?: number;
  /** Requests whose provider response included a valid cached-input count. */
  cachedInputTokenReportedCount?: number;
  actualCostUsd: null;
  costStatus: "not_priced";
  estimatedCostUsd: number | null;
  estimatedCostStatus: "no_usage" | "complete" | "partial" | "unavailable";
  estimatedCostRequestCount: number;
  estimateUnavailableRequestCount: number;
  estimatedPricingAsOf: string | null;
  estimatedPricingSources: string[];
}

export interface ProviderMonthlySpendBudgetStatus {
  monthUtc: string;
  /** Owner-selected cap. Null means inherit the operator ceiling. */
  ownerLimitUsd: number | null;
  /** Optional owner-selected cap shared by all provider requests in one research plan. */
  perResearchRunLimitUsd?: number | null;
  /** Operator ceiling; customer settings may never raise it. */
  operatorLimitUsd: number | null;
  limitUsd: number | null;
  estimatedUsedUsd: number | null;
  reservedUsd: number;
  estimatedRemainingUsd: number | null;
  status: "disabled" | "available" | "limit_reached" | "usage_unavailable";
}

export interface ProviderUsageResearchJobSummary extends ProviderUsageSummary {
  /** Missing attribution is not proof that the job incurred zero provider usage. */
  attributionStatus: "linked" | "no_linked_requests" | "unavailable";
}

export function unavailableProviderUsageResearchJobSummary(): ProviderUsageResearchJobSummary {
  return {
    ...summarizeRecords([]),
    attributionStatus: "unavailable",
  };
}

export type ProviderUsageAssociationResult =
  | "linked"
  | "already_linked"
  | "not_found";

export type ProviderSpendReservationResult =
  | {
      allowed: true;
      reservedUsd: number;
      month: string;
      budgetEstimate: ProviderSpendBudgetEstimate;
    }
  | {
      allowed: false;
      reason: "budget_not_configured" | "budget_exceeded" | "research_budget_exceeded" | "usage_unavailable" | "pricing_unavailable";
      budgetEstimate?: ProviderSpendBudgetEstimate;
    };

function usageRoot(): string {
  const override = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR?.trim();
  return override ? path.resolve(override) : path.join(rextoraDataRoot(), "agent-provider-usage");
}

function ownerDigest(ownerUserId: string): string {
  const owner = ownerUserId.trim();
  if (!owner || owner.length > 200) throw new Error("INVALID_USAGE_OWNER");
  return crypto.createHash("sha256").update(owner).digest("hex");
}

function ledgerFile(ownerUserId: string): string {
  return path.join(usageRoot(), `${ownerDigest(ownerUserId)}.json`);
}

function ownerBudgetFile(ownerUserId: string): string {
  return path.join(usageRoot(), `${ownerDigest(ownerUserId)}.budget.json`);
}

interface OwnerSpendBudget {
  schemaVersion: 1;
  monthlyLimitUsd: number | null;
  /** Optional for schema-v1 compatibility. */
  perResearchRunLimitUsd?: number | null;
}

function readOwnerSpendBudget(ownerUserId: string): OwnerSpendBudget {
  const file = ownerBudgetFile(ownerUserId);
  if (!fs.existsSync(file)) return { schemaVersion: 1, monthlyLimitUsd: null, perResearchRunLimitUsd: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as OwnerSpendBudget;
    if (
      parsed.schemaVersion === 1 &&
      (parsed.monthlyLimitUsd === null || isValidSpendCap(parsed.monthlyLimitUsd)) &&
      (parsed.perResearchRunLimitUsd === undefined || parsed.perResearchRunLimitUsd === null ||
        isValidSpendCap(parsed.perResearchRunLimitUsd))
    ) return { ...parsed, perResearchRunLimitUsd: parsed.perResearchRunLimitUsd ?? null };
  } catch {
    // Corrupt budget configuration must not silently disable the cap.
  }
  throw new Error("PROVIDER_SPEND_BUDGET_CORRUPT");
}

function emptyLedger(): ProviderUsageLedger {
  return { schemaVersion: 1, records: [] };
}

function readLedger(ownerUserId: string): ProviderUsageLedger {
  const file = ledgerFile(ownerUserId);
  if (!fs.existsSync(file)) return emptyLedger();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (
      isObject(parsed) &&
      parsed.schemaVersion === 1 &&
      Array.isArray(parsed.records) &&
      parsed.records.every(isValidProviderUsageRecord) &&
      new Set(parsed.records.map((record) => record.reasoningRequestId)).size ===
        parsed.records.length
    ) {
      return {
        schemaVersion: 1,
        records: parsed.records as ProviderUsageRecord[],
      };
    }
  } catch {
    // Corrupt accounting state must not be treated as a fresh zero-usage ledger.
  }
  throw new Error("PROVIDER_USAGE_LEDGER_CORRUPT");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoundedOptionalString(
  value: unknown,
  maxLength: number,
): value is string | null | undefined {
  return value == null || (typeof value === "string" && value.length <= maxLength);
}

function isValidProviderPriceSnapshot(value: unknown): value is ProviderUsagePriceSnapshot | null | undefined {
  if (value == null) return true;
  if (!isObject(value)) return false;
  return typeof value.pricingId === "string" && value.pricingId.length > 0 &&
    value.pricingId.length <= 200 &&
    typeof value.pricingAsOf === "string" && Number.isFinite(Date.parse(value.pricingAsOf)) &&
    typeof value.pricingSourceUrl === "string" && value.pricingSourceUrl.length > 0 &&
    value.pricingSourceUrl.length <= 2_000 &&
    Number.isFinite(value.inputUsdPerMillionTokens) &&
    (value.inputUsdPerMillionTokens as number) >= 0 &&
    (value.cachedInputUsdPerMillionTokens === undefined ||
      (Number.isFinite(value.cachedInputUsdPerMillionTokens) &&
        (value.cachedInputUsdPerMillionTokens as number) >= 0)) &&
    Number.isFinite(value.outputUsdPerMillionTokens) &&
    (value.outputUsdPerMillionTokens as number) >= 0 &&
    (value.estimatedCostUsd === null ||
      (Number.isFinite(value.estimatedCostUsd) && (value.estimatedCostUsd as number) >= 0));
}

function hasConsistentEstimatedCost(
  provider: unknown,
  inputTokens: unknown,
  outputTokens: unknown,
  totalTokens: unknown,
  cachedInputTokens: unknown,
  priceSnapshot: unknown,
): boolean {
  if (priceSnapshot == null) return true;
  if (!isObject(priceSnapshot)) return false;
  const geminiTotalOutputBasis =
    typeof priceSnapshot.pricingId === "string" &&
    priceSnapshot.pricingId.endsWith(":gemini-total-output-v1");
  if (
    !Number.isSafeInteger(inputTokens) || (inputTokens as number) < 0 ||
    !Number.isSafeInteger(outputTokens) || (outputTokens as number) < 0 ||
    (cachedInputTokens !== undefined && cachedInputTokens !== null &&
      (!Number.isSafeInteger(cachedInputTokens) || (cachedInputTokens as number) < 0))
  ) return inputTokens === null || outputTokens === null
    ? priceSnapshot.estimatedCostUsd === null
    : false;
  const rounded = calculateEstimatedProviderUsageCost({
    provider: provider === "openai" || (provider === "gemini" && geminiTotalOutputBasis)
      ? provider
      : undefined,
    inputTokens: inputTokens as number,
    outputTokens: outputTokens as number,
    ...(provider === "gemini" && geminiTotalOutputBasis
      ? { totalTokens: totalTokens as number | null }
      : {}),
    cachedInputTokens: typeof cachedInputTokens === "number" ? cachedInputTokens : null,
    inputUsdPerMillionTokens: Number(priceSnapshot.inputUsdPerMillionTokens),
    ...(typeof priceSnapshot.cachedInputUsdPerMillionTokens === "number"
      ? { cachedInputUsdPerMillionTokens: priceSnapshot.cachedInputUsdPerMillionTokens }
      : {}),
    outputUsdPerMillionTokens: Number(priceSnapshot.outputUsdPerMillionTokens),
  });
  return priceSnapshot.estimatedCostUsd === rounded;
}

function isValidProviderUsageRecord(value: unknown): value is ProviderUsageRecord {
  if (!isObject(value)) return false;
  const validReservationState = value.reservationState === undefined ||
    value.reservationState === "pending" ||
    value.reservationState === "usage_unknown" ||
    value.reservationState === "settled";
  const validReservedUsd = value.reservedUsd === undefined || value.reservedUsd === null ||
    (Number.isFinite(value.reservedUsd) && (value.reservedUsd as number) >= 0);
  const validReservedMonth = value.reservedMonth === undefined || value.reservedMonth === null ||
    (typeof value.reservedMonth === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value.reservedMonth));
  const requiresReservation = value.reservationState === "pending" ||
    value.reservationState === "usage_unknown";
  return typeof value.reasoningRequestId === "string" &&
    value.reasoningRequestId.length > 0 && value.reasoningRequestId.length <= 160 &&
    (value.turnId === null ||
      (typeof value.turnId === "string" && value.turnId.length <= 200)) &&
    isBoundedOptionalString(value.sessionId, 200) &&
    isBoundedOptionalString(value.planId, 160) &&
    isBoundedOptionalString(value.researchJobId, 200) &&
    isBoundedOptionalString(value.researchSpendScopeId, 160) &&
    (value.researchSpendLimitUsd === undefined || value.researchSpendLimitUsd === null ||
      (Number.isFinite(value.researchSpendLimitUsd) && (value.researchSpendLimitUsd as number) >= 0)) &&
    (value.provider === "openai" || value.provider === "gemini") &&
    typeof value.model === "string" && value.model.length > 0 && value.model.length <= 160 &&
    validateTokenCount(value.inputTokens) &&
    validateTokenCount(value.outputTokens) &&
    validateTokenCount(value.totalTokens) &&
    (value.cachedInputTokens === undefined || validateTokenCount(value.cachedInputTokens)) &&
    hasConsistentCachedInputTokens(value.inputTokens, value.cachedInputTokens) &&
    typeof value.observedAt === "string" && Number.isFinite(Date.parse(value.observedAt)) &&
    isValidProviderPriceSnapshot(value.priceSnapshot) &&
    (value.priceSnapshot == null || isAuthenticProviderUsagePriceSnapshot({
      provider: value.provider,
      model: value.model,
      inputTokens: value.inputTokens,
      snapshot: value.priceSnapshot,
    })) &&
    hasConsistentEstimatedCost(
      value.provider,
      value.inputTokens,
      value.outputTokens,
      value.totalTokens,
      value.cachedInputTokens,
      value.priceSnapshot,
    ) &&
    validReservationState && validReservedUsd && validReservedMonth &&
    (!requiresReservation ||
      (typeof value.reservedUsd === "number" && value.reservedUsd >= 0 &&
        typeof value.reservedMonth === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value.reservedMonth)));
}

function validateTokenCount(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 0);
}

function hasConsistentCachedInputTokens(
  inputTokens: unknown,
  cachedInputTokens: unknown,
): boolean {
  return cachedInputTokens == null || inputTokens == null ||
    (Number.isSafeInteger(inputTokens) && Number.isSafeInteger(cachedInputTokens) &&
      (cachedInputTokens as number) <= (inputTokens as number));
}

function sameUsage(a: ProviderUsageRecord, b: ProviderUsageRecord): boolean {
  return a.reasoningRequestId === b.reasoningRequestId &&
    a.turnId === b.turnId &&
    (a.sessionId ?? null) === (b.sessionId ?? null) &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.totalTokens === b.totalTokens &&
    (a.cachedInputTokens ?? null) === (b.cachedInputTokens ?? null);
}

function currentUtcMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function configuredMonthlyEstimatedSpendLimit(): number | null {
  const raw = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD?.trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!isValidSpendCap(value)) {
    throw new Error("INVALID_PROVIDER_SPEND_CAP_CONFIGURATION");
  }
  return value;
}

function isValidSpendCap(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    value <= 1_000_000 && Math.round(value * 100) === value * 100;
}

/** Save an owner-scoped monthly estimated-spend ceiling without changing operator policy. */
export function setOwnerMonthlyEstimatedSpendCapUsd(
  ownerUserId: string,
  monthlyLimitUsd: number | null,
  perResearchRunLimitUsd?: number | null,
): number | null {
  if (monthlyLimitUsd !== null && !isValidSpendCap(monthlyLimitUsd)) {
    throw new Error("INVALID_PROVIDER_SPEND_CAP");
  }
  const operatorLimitUsd = configuredMonthlyEstimatedSpendLimit();
  if (monthlyLimitUsd !== null && operatorLimitUsd !== null && monthlyLimitUsd > operatorLimitUsd) {
    throw new Error("PROVIDER_SPEND_CAP_EXCEEDS_OPERATOR_LIMIT");
  }
  const digest = ownerDigest(ownerUserId);
  const root = usageRoot();
  return withAgentSessionWriteLock(`agent_provider_usage_${digest.slice(0, 40)}`, () => {
    const existingBudget = readOwnerSpendBudget(ownerUserId);
    const nextPerResearchRunLimitUsd = perResearchRunLimitUsd === undefined
      ? existingBudget.perResearchRunLimitUsd ?? null
      : perResearchRunLimitUsd;
    if (nextPerResearchRunLimitUsd !== null && !isValidSpendCap(nextPerResearchRunLimitUsd)) {
      throw new Error("INVALID_PROVIDER_RESEARCH_SPEND_CAP");
    }
    const effectiveMonthlyLimitUsd = operatorLimitUsd === null
      ? monthlyLimitUsd
      : monthlyLimitUsd === null
        ? operatorLimitUsd
        : Math.min(operatorLimitUsd, monthlyLimitUsd);
    if (nextPerResearchRunLimitUsd !== null && effectiveMonthlyLimitUsd === null) {
      throw new Error("PROVIDER_MONTHLY_SPEND_CAP_REQUIRED_FOR_RESEARCH_CAP");
    }
    if (
      nextPerResearchRunLimitUsd !== null && effectiveMonthlyLimitUsd !== null &&
      nextPerResearchRunLimitUsd > effectiveMonthlyLimitUsd
    ) throw new Error("PROVIDER_RESEARCH_SPEND_CAP_EXCEEDS_MONTHLY_LIMIT");
    fs.mkdirSync(root, { recursive: true });
    writeAtomicJsonFile(ownerBudgetFile(ownerUserId), JSON.stringify({
      schemaVersion: 1,
      monthlyLimitUsd,
      perResearchRunLimitUsd: nextPerResearchRunLimitUsd,
    } satisfies OwnerSpendBudget, null, 2));
    return monthlyLimitUsd;
  }, root);
}

export function getMonthlyEstimatedSpendCapUsd(): number | null {
  return configuredMonthlyEstimatedSpendLimit();
}

/** True when either the operator ceiling or this owner's monthly cap is set. */
export function hasProviderSpendLimitConfigured(ownerUserId: string): boolean {
  return configuredMonthlyEstimatedSpendLimit() !== null ||
    readOwnerSpendBudget(ownerUserId).monthlyLimitUsd !== null;
}

/**
 * Atomically reserve the conservative maximum cost of one bounded request.
 * The cap applies to one authenticated owner's UTC calendar month. Historical
 * usage without a known estimate blocks new capped requests rather than being
 * treated as free. A reservation with unavailable provider usage remains held
 * until the UTC month changes.
 */
export function reserveProviderSpend(input: {
  ownerUserId: string;
  reasoningRequestId: string;
  turnId: string | null;
  sessionId?: string | null;
  /** Server-generated scope id for a new plan, or persisted inherited scope id for a revision. */
  researchSpendScopeId?: string | null;
  /** Present only when the server resolved a revision against its current persisted plan. */
  researchPlanId?: string | null;
  provider: AiProviderId;
  model: string;
  maximumInputTokens: number;
  maximumOutputTokens: number;
  now?: Date;
}): ProviderSpendReservationResult {
  const operatorLimitUsd = configuredMonthlyEstimatedSpendLimit();
  const month = currentUtcMonth(input.now);
  const digest = ownerDigest(input.ownerUserId);
  const observedAt = (input.now ?? new Date()).toISOString();
  if (
    !input.reasoningRequestId.trim() || input.reasoningRequestId.length > 160 ||
    (input.turnId !== null && input.turnId.length > 200) ||
    (input.sessionId != null && input.sessionId.length > 200) ||
    !Number.isSafeInteger(input.maximumInputTokens) || input.maximumInputTokens < 0 ||
    !Number.isSafeInteger(input.maximumOutputTokens) || input.maximumOutputTokens < 0
  ) throw new Error("INVALID_PROVIDER_SPEND_RESERVATION");
  const priceSnapshot = snapshotProviderUsagePrice({
    provider: input.provider,
    model: input.model,
    inputTokens: input.maximumInputTokens,
    outputTokens: input.maximumOutputTokens,
  });
  const quotedMaximumUsd = priceSnapshot?.estimatedCostUsd;
  const reservedUsd = quotedMaximumUsd == null
    ? null
    : Math.ceil((quotedMaximumUsd - Number.EPSILON) * 100_000_000) / 100_000_000;
  if (priceSnapshot === null || reservedUsd === null || reservedUsd === undefined) {
    return { allowed: false, reason: "pricing_unavailable" };
  }
  const root = usageRoot();
  const file = ledgerFile(input.ownerUserId);
  return withAgentSessionWriteLock(`agent_provider_usage_${digest.slice(0, 40)}`, () => {
    const ownerBudget = readOwnerSpendBudget(input.ownerUserId);
    const configuredOwnerLimitUsd = ownerBudget.monthlyLimitUsd;
    const capUsd = operatorLimitUsd === null
      ? configuredOwnerLimitUsd
      : configuredOwnerLimitUsd === null
        ? operatorLimitUsd
        : Math.min(operatorLimitUsd, configuredOwnerLimitUsd);
    if (capUsd === null) {
      return {
        allowed: false as const,
        reason: "budget_not_configured" as const,
        budgetEstimate: {
          requestMaximumUsd: reservedUsd,
          monthUtc: month,
          configuredLimitUsd: null,
          monthlyEstimatedCommittedUsd: null,
          minimumLimitUsd: null,
        },
      };
    }
    const current = readLedger(input.ownerUserId);
    const existing = current.records.find((record) =>
      record.reasoningRequestId === input.reasoningRequestId,
    );
    if (existing) {
      // A retried/restarted turn must not repeat a provider request whose
      // execution may already have incurred cost.
      return { allowed: false as const, reason: "usage_unavailable" as const };
    }
    const turnId = input.turnId?.trim() || null;
    const sessionId = input.sessionId?.trim() || null;
    if (turnId && current.records.some((record) =>
      record.turnId === turnId && (record.sessionId ?? null) === sessionId,
    )) {
      // reasoningRequestId is generated per server attempt, so it cannot by
      // itself stop a client retry after process loss. Within this owner-scoped
      // ledger, the persisted session+turn (or owner+turn when no session has
      // been established yet) is the durable idempotency identity.
      return { allowed: false as const, reason: "usage_unavailable" as const };
    }
    const monthRecords = current.records.filter((record) =>
      (record.reservedMonth ?? record.observedAt.slice(0, 7)) === month,
    );
    if (monthRecords.some((record) => !hasAuthoritativeProviderSpend(record, month))) {
      return { allowed: false as const, reason: "usage_unavailable" as const };
    }
    const committed = monthRecords.reduce((sum, record) => {
      if (record.reservedMonth === month && record.reservationState !== "settled") {
        return sum + record.reservedUsd!;
      }
      return sum + record.priceSnapshot!.estimatedCostUsd!;
    }, 0);
    const spendScopeId = input.researchSpendScopeId?.trim() || null;
    if (spendScopeId && spendScopeId.length > 160) {
      throw new Error("INVALID_PROVIDER_RESEARCH_SPEND_SCOPE");
    }
    const researchPlanId = input.researchPlanId
      ? validateAssociationId(input.researchPlanId, 160)
      : null;
    if (researchPlanId && !input.sessionId?.trim()) {
      throw new Error("INVALID_PROVIDER_RESEARCH_PLAN_SCOPE");
    }
    const scopedRecords = spendScopeId
      ? current.records.filter((record) => record.researchSpendScopeId === spendScopeId)
      : [];
    const frozenScopeLimit = scopedRecords.length
      ? scopedRecords[0]?.researchSpendLimitUsd ?? null
      : ownerBudget.perResearchRunLimitUsd ?? null;
    if (scopedRecords.some((record) =>
      (record.researchSpendLimitUsd ?? null) !== frozenScopeLimit
    )) return { allowed: false as const, reason: "usage_unavailable" as const };
    if (scopedRecords.some((record) => !hasAuthoritativeResearchSpend(record))) {
      return { allowed: false as const, reason: "usage_unavailable" as const };
    }
    const scopedCommitted = scopedRecords.reduce((sum, record) => {
      if (record.reservationState === "pending" || record.reservationState === "usage_unknown") {
        return sum + record.reservedUsd!;
      }
      return sum + record.priceSnapshot!.estimatedCostUsd!;
    }, 0);
    if (
      frozenScopeLimit !== null &&
      scopedCommitted + reservedUsd > frozenScopeLimit + Number.EPSILON
    ) {
      return {
        allowed: false as const,
        reason: "research_budget_exceeded" as const,
        budgetEstimate: {
          requestMaximumUsd: reservedUsd,
          monthUtc: month,
          configuredLimitUsd: capUsd,
          monthlyEstimatedCommittedUsd: committed,
          minimumLimitUsd: Math.ceil((committed + reservedUsd - Number.EPSILON) * 100_000_000) / 100_000_000,
          researchRunLimitUsd: frozenScopeLimit,
          researchRunCommittedUsd: scopedCommitted,
          researchRunMinimumLimitUsd: Math.ceil((scopedCommitted + reservedUsd - Number.EPSILON) * 100_000_000) / 100_000_000,
        },
      };
    }
    if (committed + reservedUsd > capUsd + Number.EPSILON) {
      return {
        allowed: false as const,
        reason: "budget_exceeded" as const,
        budgetEstimate: {
          requestMaximumUsd: reservedUsd,
          monthUtc: month,
          configuredLimitUsd: capUsd,
          monthlyEstimatedCommittedUsd: committed,
          minimumLimitUsd:
            Math.ceil((committed + reservedUsd - Number.EPSILON) * 100_000_000) /
            100_000_000,
        },
      };
    }
    const reservation: ProviderUsageRecord = {
      reasoningRequestId: input.reasoningRequestId,
      turnId: input.turnId,
      sessionId: input.sessionId?.trim() || null,
      provider: input.provider,
      model: input.model,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      observedAt,
      priceSnapshot: { ...priceSnapshot, estimatedCostUsd: null },
      reservedUsd,
      reservedMonth: month,
      reservationState: "pending",
      ...(spendScopeId ? {
        researchSpendScopeId: spendScopeId,
        researchSpendLimitUsd: frozenScopeLimit,
      } : {}),
    };
    fs.mkdirSync(root, { recursive: true });
    writeAtomicJsonFile(file, JSON.stringify({
      ...current,
      records: [...current.records, reservation],
    }, null, 2));
    return {
      allowed: true as const,
      reservedUsd,
      month,
      budgetEstimate: {
        requestMaximumUsd: reservedUsd,
        monthUtc: month,
        configuredLimitUsd: capUsd,
        monthlyEstimatedCommittedUsd: roundEstimateUsd(committed),
        minimumLimitUsd: roundEstimateUsd(committed + reservedUsd),
        ...(spendScopeId
          ? {
              researchRunLimitUsd: frozenScopeLimit,
              researchRunCommittedUsd: roundEstimateUsd(scopedCommitted),
              researchRunMinimumLimitUsd: frozenScopeLimit === null
                ? null
                : roundEstimateUsd(scopedCommitted + reservedUsd),
            }
          : {}),
      },
    };
  }, root);
}

export function recordProviderUsage(input: ProviderUsageRecordInput): boolean {
  const digest = ownerDigest(input.ownerUserId);
  if (
    !input.reasoningRequestId.trim() || input.reasoningRequestId.length > 160 ||
    (input.turnId !== null && input.turnId.length > 200) ||
    (input.sessionId != null && input.sessionId.length > 200) ||
    !["openai", "gemini"].includes(input.provider) ||
    !input.model.trim() || input.model.length > 160 ||
    !validateTokenCount(input.inputTokens) ||
    !validateTokenCount(input.outputTokens) ||
    !validateTokenCount(input.totalTokens) ||
    (input.cachedInputTokens !== undefined && !validateTokenCount(input.cachedInputTokens)) ||
    !hasConsistentCachedInputTokens(input.inputTokens, input.cachedInputTokens)
  ) throw new Error("INVALID_PROVIDER_USAGE");

  const observedAt = input.observedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(observedAt))) throw new Error("INVALID_PROVIDER_USAGE");
  const nextRecord: ProviderUsageRecord = {
    reasoningRequestId: input.reasoningRequestId,
    turnId: input.turnId,
    sessionId: input.sessionId?.trim() || null,
    provider: input.provider,
    model: input.model,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    totalTokens: input.totalTokens,
    ...(input.cachedInputTokens !== undefined ? { cachedInputTokens: input.cachedInputTokens } : {}),
    observedAt,
    priceSnapshot: snapshotProviderUsagePrice({
      provider: input.provider,
      model: input.model,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      totalTokens: input.totalTokens,
      cachedInputTokens: input.cachedInputTokens,
    }),
  };
  const root = usageRoot();
  const file = ledgerFile(input.ownerUserId);
  return withAgentSessionWriteLock(`agent_provider_usage_${digest.slice(0, 40)}`, () => {
    const current = readLedger(input.ownerUserId);
    const existing = current.records.find((record) =>
      record.reasoningRequestId === nextRecord.reasoningRequestId,
    );
    if (existing) {
      if (existing.reservationState === "pending" || existing.reservationState === "usage_unknown") {
        if (
          existing.provider !== nextRecord.provider || existing.model !== nextRecord.model ||
          existing.turnId !== nextRecord.turnId ||
          (existing.sessionId ?? null) !== (nextRecord.sessionId ?? null)
        ) throw new Error("PROVIDER_USAGE_IDEMPOTENCY_CONFLICT");
        // Partial token counts are not enough to release a preflight hold.
        // In particular, Gemini's billed output includes thinking tokens and
        // cannot be priced authoritatively when totalTokens is absent.
        const usageAvailable = nextRecord.priceSnapshot?.estimatedCostUsd != null;
        const settled: ProviderUsageRecord = {
          ...existing,
          ...nextRecord,
          reservedUsd: existing.reservedUsd ?? null,
          reservedMonth: existing.reservedMonth ?? null,
          reservationState: usageAvailable ? "settled" : "usage_unknown",
        };
        const index = current.records.indexOf(existing);
        const records = [...current.records];
        records[index] = settled;
        writeLedger(input.ownerUserId, records);
        return true;
      }
      if (sameUsage(existing, nextRecord)) return false;
      throw new Error("PROVIDER_USAGE_IDEMPOTENCY_CONFLICT");
    }
    fs.mkdirSync(root, { recursive: true });
    writeAtomicJsonFile(file, JSON.stringify({
      ...current,
      records: [...current.records, nextRecord],
    }, null, 2));
    return true;
  }, root);
}

function validateAssociationId(value: string, maxLength: number): string {
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(normalized)
  ) throw new Error("INVALID_PROVIDER_USAGE_ASSOCIATION");
  return normalized;
}

function writeLedger(ownerUserId: string, records: ProviderUsageRecord[]): void {
  const root = usageRoot();
  const file = ledgerFile(ownerUserId);
  fs.mkdirSync(root, { recursive: true });
  writeAtomicJsonFile(file, JSON.stringify({ schemaVersion: 1, records }, null, 2));
}

/** Attach a reasoning request to its saved plan, preserving its stable spend scope. */
export function associateProviderUsageWithPlan(input: {
  ownerUserId: string;
  sessionId: string;
  reasoningRequestId: string;
  planId: string;
}): ProviderUsageAssociationResult {
  const digest = ownerDigest(input.ownerUserId);
  const sessionId = validateAssociationId(input.sessionId, 200);
  const reasoningRequestId = validateAssociationId(input.reasoningRequestId, 160);
  const planId = validateAssociationId(input.planId, 160);
  const root = usageRoot();
  return withAgentSessionWriteLock(`agent_provider_usage_${digest.slice(0, 40)}`, () => {
    const current = readLedger(input.ownerUserId);
    const index = current.records.findIndex((record) =>
      record.reasoningRequestId === reasoningRequestId,
    );
    if (index < 0) return "not_found";
    const record = current.records[index]!;
    if (record.sessionId !== sessionId) return "not_found";
    if (record.planId === planId) return "already_linked";
    if (record.planId) throw new Error("PROVIDER_USAGE_PLAN_CONFLICT");
    const records = [...current.records];
    records[index] = { ...record, planId };
    writeLedger(input.ownerUserId, records);
    return "linked";
  }, root);
}

/** Attach only usage from the exact owner/session/plan after a durable Search receipt. */
export function associateProviderUsageWithResearchJob(input: {
  ownerUserId: string;
  sessionId: string;
  planId: string;
  /** Stable across revised plans; omitted for legacy single-plan attribution. */
  researchSpendScopeId?: string | null;
  jobId: string;
}): ProviderUsageAssociationResult {
  const digest = ownerDigest(input.ownerUserId);
  const sessionId = validateAssociationId(input.sessionId, 200);
  const planId = validateAssociationId(input.planId, 160);
  const researchSpendScopeId = input.researchSpendScopeId
    ? validateAssociationId(input.researchSpendScopeId, 160)
    : null;
  const jobId = validateAssociationId(input.jobId, 200);
  const root = usageRoot();
  return withAgentSessionWriteLock(`agent_provider_usage_${digest.slice(0, 40)}`, () => {
    const current = readLedger(input.ownerUserId);
    const isMatch = (record: ProviderUsageRecord) =>
      record.sessionId === sessionId && (researchSpendScopeId
        ? record.researchSpendScopeId === researchSpendScopeId
        : record.planId === planId);
    const matches = current.records.filter(isMatch);
    if (matches.length === 0) return "not_found";
    if (matches.some((record) => record.researchJobId && record.researchJobId !== jobId)) {
      throw new Error("PROVIDER_USAGE_RESEARCH_JOB_CONFLICT");
    }
    if (matches.every((record) => record.researchJobId === jobId)) return "already_linked";
    const records = current.records.map((record) =>
      isMatch(record) ? { ...record, researchJobId: jobId } : record,
    );
    writeLedger(input.ownerUserId, records);
    return "linked";
  }, root);
}

function finiteNonNegative(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Open reservations keep their reserved amount. Settled or legacy rows need a real estimate. */
function hasAuthoritativeProviderSpend(record: ProviderUsageRecord, month: string): boolean {
  if (
    record.reservedMonth === month &&
    record.reservationState !== "settled" &&
    finiteNonNegative(record.reservedUsd)
  ) return true;
  return finiteNonNegative(record.priceSnapshot?.estimatedCostUsd);
}

function hasAuthoritativeResearchSpend(record: ProviderUsageRecord): boolean {
  if (
    (record.reservationState === "pending" || record.reservationState === "usage_unknown") &&
    finiteNonNegative(record.reservedUsd)
  ) return true;
  if (record.reservationState === "pending" || record.reservationState === "usage_unknown") return false;
  return finiteNonNegative(record.priceSnapshot?.estimatedCostUsd);
}

function sumKnown(values: Array<number | null>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function summarizeRecords(records: ProviderUsageRecord[]): ProviderUsageSummary {
  const pricedRecords = records.filter(
    (record) =>
      Number.isFinite(record.priceSnapshot?.estimatedCostUsd) &&
      (record.priceSnapshot?.estimatedCostUsd ?? 0) >= 0,
  );
  const estimatedCostRequestCount = pricedRecords.length;
  const estimateUnavailableRequestCount = records.length - pricedRecords.length;
  const estimatedCostStatus =
    records.length === 0
      ? "no_usage"
      : estimatedCostRequestCount === 0
        ? "unavailable"
        : estimateUnavailableRequestCount === 0
          ? "complete"
          : "partial";
  const usageReportedCount = records.filter((record) =>
    record.inputTokens !== null || record.outputTokens !== null || record.totalTokens !== null,
  ).length;
  const inputTokenReportedCount = records.filter((record) => record.inputTokens !== null).length;
  const outputTokenReportedCount = records.filter((record) => record.outputTokens !== null).length;
  const cachedInputTokenReportedCount = records.filter(
    (record) => record.cachedInputTokens !== undefined && record.cachedInputTokens !== null,
  ).length;
  return {
    requestCount: records.length,
    usageReportedCount,
    usageUnavailableCount: records.length - usageReportedCount,
    inputTokenReportedCount,
    outputTokenReportedCount,
    inputTokens: sumKnown(records.map((record) => record.inputTokens)),
    outputTokens: sumKnown(records.map((record) => record.outputTokens)),
    totalTokens: sumKnown(records.map((record) => record.totalTokens)),
    ...(cachedInputTokenReportedCount > 0
      ? {
          cachedInputTokens: sumKnown(records.map((record) => record.cachedInputTokens ?? null)),
          cachedInputTokenReportedCount,
        }
      : {}),
    actualCostUsd: null,
    costStatus: "not_priced",
    estimatedCostUsd:
      pricedRecords.length === 0
        ? null
        : roundEstimateUsd(
            pricedRecords.reduce(
              (total, record) =>
                total + (record.priceSnapshot?.estimatedCostUsd ?? 0),
              0,
            ),
          ),
    estimatedCostStatus,
    estimatedCostRequestCount,
    estimateUnavailableRequestCount,
    estimatedPricingAsOf:
      pricedRecords
        .map((record) => record.priceSnapshot?.pricingAsOf ?? null)
        .filter((value): value is string => value !== null)
        .sort()
        .at(-1) ?? null,
    estimatedPricingSources: [
      ...new Set(
        pricedRecords
          .map((record) => record.priceSnapshot?.pricingSourceUrl ?? null)
          .filter((value): value is string => value !== null),
      ),
    ],
  };
}

export function readProviderUsageSummary(ownerUserId: string): ProviderUsageSummary {
  return summarizeRecords(readLedger(ownerUserId).records);
}

/** Owner-only operational view; this is an estimate, never provider billing data. */
export function readProviderMonthlySpendBudgetStatus(
  ownerUserId: string,
  now = new Date(),
): ProviderMonthlySpendBudgetStatus {
  const monthUtc = currentUtcMonth(now);
  const operatorLimitUsd = configuredMonthlyEstimatedSpendLimit();
  const ownerLimitUsd = readOwnerSpendBudget(ownerUserId).monthlyLimitUsd;
  const perResearchRunLimitUsd = readOwnerSpendBudget(ownerUserId).perResearchRunLimitUsd ?? null;
  const limitUsd = operatorLimitUsd === null
    ? ownerLimitUsd
    : ownerLimitUsd === null
      ? operatorLimitUsd
      : Math.min(operatorLimitUsd, ownerLimitUsd);
  if (limitUsd === null) {
    return {
      monthUtc,
      ownerLimitUsd,
      perResearchRunLimitUsd,
      operatorLimitUsd,
      limitUsd: null,
      estimatedUsedUsd: null,
      reservedUsd: 0,
      estimatedRemainingUsd: null,
      status: "disabled",
    };
  }
  const records = readLedger(ownerUserId).records.filter((record) =>
    (record.reservedMonth ?? record.observedAt.slice(0, 7)) === monthUtc,
  );
  let estimatedUsedUsd = 0;
  let reservedUsd = 0;
  let usageUnavailable = false;
  for (const record of records) {
    if (record.reservationState === "pending" || record.reservationState === "usage_unknown") {
      if (record.reservedUsd == null) usageUnavailable = true;
      else reservedUsd += record.reservedUsd;
      continue;
    }
    if (record.priceSnapshot?.estimatedCostUsd == null) {
      usageUnavailable = true;
      continue;
    }
    estimatedUsedUsd += record.priceSnapshot.estimatedCostUsd;
  }
  if (usageUnavailable) {
    return {
      monthUtc,
      ownerLimitUsd,
      perResearchRunLimitUsd,
      operatorLimitUsd,
      limitUsd,
      estimatedUsedUsd: null,
      reservedUsd: roundEstimateUsd(reservedUsd),
      estimatedRemainingUsd: null,
      status: "usage_unavailable",
    };
  }
  estimatedUsedUsd = roundEstimateUsd(estimatedUsedUsd);
  reservedUsd = roundEstimateUsd(reservedUsd);
  const remaining = Math.max(0, roundEstimateUsd(limitUsd - estimatedUsedUsd - reservedUsd));
  return {
    monthUtc,
    ownerLimitUsd,
    perResearchRunLimitUsd,
    operatorLimitUsd,
    limitUsd,
    estimatedUsedUsd,
    reservedUsd,
    estimatedRemainingUsd: remaining,
    status: remaining <= 0 ? "limit_reached" : "available",
  };
}

export function readProviderUsageSummaryForResearchJob(
  ownerUserId: string,
  researchJobId: string,
): ProviderUsageResearchJobSummary {
  const jobId = validateAssociationId(researchJobId, 200);
  const records = readLedger(ownerUserId).records.filter(
    (record) => record.researchJobId === jobId,
  );
  return {
    ...summarizeRecords(records),
    attributionStatus: records.length > 0 ? "linked" : "no_linked_requests",
  };
}

function roundEstimateUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * 100_000_000) / 100_000_000;
}
