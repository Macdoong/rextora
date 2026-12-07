import { NextResponse } from "next/server";
import { forbiddenResponse, requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { isLocalShadowResearchRequest } from "@/src/lib/rextora/scalpArenaResearch/localShadowResearchAccess";

export const dynamic = "force-dynamic";

function disabledResponse() {
  return NextResponse.json({ ok: false, error: "Shadow 연구 수집은 로컬 개발 환경에서만 명시적으로 활성화할 수 있습니다." }, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}

async function loadShadowResearchModules() {
  const [collector, evaluation, store] = await Promise.all([
    import("@/src/lib/rextora/scalpArenaResearch/shadowCollector"),
    import("@/src/lib/rextora/scalpArenaResearch/shadowEvaluation"),
    import("@/src/lib/rextora/scalpArenaResearch/shadowResearchStore"),
  ]);
  return { collector, evaluation, store };
}

export async function GET(request: Request) {
  if (!isLocalShadowResearchRequest(request)) return disabledResponse();
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  if (!roleHasPermission(auth.user.role, "research:run")) return forbiddenResponse();
  try {
    const { collector, evaluation, store } = await loadShadowResearchModules();
    // A read-only status check must not create the SQLite file, schema or shadow directory.
    if (!store.shadowResearchStoreExists()) {
      return NextResponse.json({ ok: true, data: {
        initialized: false,
        collector: { active: false, run: null, pendingOutcomes: 0, storageBytes: 0, legacyImportAvailable: store.legacyShadowJsonAvailable() },
        evaluationGate: evaluation.SHADOW_ACCEPTANCE_GATE,
        evaluation: null,
        evaluationScope: { maxSnapshots: 2_000, returnedSnapshots: 0, truncated: false },
        storage: null,
        runCount: 0,
        snapshotCount: 0,
        sharedOutcomeCount: 0,
        resolvedOutcomeCount: 0,
        pendingOutcomeCount: 0,
        unresolvedOutcomeCount: 0,
      } }, { headers: { "Cache-Control": "no-store" } });
    }
    const state = store.readShadowResearchState({ maxSnapshots: 2_000 });
    const storage = store.shadowResearchStoreCapacity();
    return NextResponse.json({ ok: true, data: {
      initialized: true,
      collector: collector.shadowResearchCollectorStatus(),
      evaluationGate: evaluation.SHADOW_ACCEPTANCE_GATE,
      evaluation: evaluation.evaluateShadowResearch(state),
      evaluationScope: { maxSnapshots: 2_000, returnedSnapshots: state.snapshots.length, truncated: state.evaluationTruncated },
      storage,
      runCount: state.runs.length,
      snapshotCount: state.totalSnapshotCount,
      sharedOutcomeCount: state.totalSharedOutcomeCount,
      resolvedOutcomeCount: storage.resolvedOutcomeCount,
      pendingOutcomeCount: storage.pendingOutcomeCount,
      unresolvedOutcomeCount: storage.unresolvedOutcomeCount,
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, error: "Shadow 연구 저장 상태를 읽지 못했습니다." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isLocalShadowResearchRequest(request)) return disabledResponse();
  const auth = requirePermission(request, "research:run");
  if (!auth.ok) return auth.response;
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json() as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_body");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "요청 본문이 올바른 JSON 객체가 아닙니다." }, { status: 400 });
  }
  try {
    const [{ resumeShadowResearchCollector, startShadowResearchCollector, stopShadowResearchCollector }, store] = await Promise.all([
      import("@/src/lib/rextora/scalpArenaResearch/shadowCollector"),
      import("@/src/lib/rextora/scalpArenaResearch/shadowResearchStore"),
    ]);
    let data: Record<string, unknown>;
    if (body.action === "start") data = await startShadowResearchCollector(body);
    else if (body.action === "resume" && typeof body.runId === "string") data = resumeShadowResearchCollector(body.runId, {
      storageBudgetBytes: typeof body.storageBudgetBytes === "number" ? body.storageBudgetBytes : undefined,
      minimumFreeBytes: typeof body.minimumFreeBytes === "number" ? body.minimumFreeBytes : undefined,
    });
    else if (body.action === "stop") data = stopShadowResearchCollector();
    else if (body.action === "migrateLegacy") data = store.importLegacyShadowJson();
    else if (body.action === "archiveDay" && typeof body.dayUtc === "string") data = body.confirm === true
      ? { ...await store.exportShadowArchiveDay(body.dayUtc) }
      : { ...store.previewShadowArchiveDay(body.dayUtc) };
    else if (body.action === "verifyArchive" && typeof body.dayUtc === "string") data = await store.verifyShadowArchiveDay(body.dayUtc);
    else if (body.action === "pruneExpired") data = body.confirm === true
      ? { confirmed: true, ...store.pruneExpiredShadowRuns() }
      : { confirmed: false, ...store.previewExpiredShadowRuns() };
    else return NextResponse.json({ ok: false, error: "action은 start, resume, stop, migrateLegacy, archiveDay, verifyArchive 또는 pruneExpired 중 하나여야 합니다." }, { status: 400 });
    return NextResponse.json({ ok: true, data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Shadow 수집 작업을 처리하지 못했습니다.";
    const status = /이미|다른 런타임|재개 가능한|한도에 도달/.test(message) ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
