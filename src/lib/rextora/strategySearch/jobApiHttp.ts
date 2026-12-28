/**
 * HTTP helpers for Strategy Search routes (keeps code out of shared apiResponse.ts).
 */

import { NextResponse } from "next/server";
import { buildApiMeta, type RextoraApiResponse } from "../apiResponse";
import { StrategySearchApiError } from "./jobApiService";
import { JobDataEvidenceIntegrityError } from "./jobDataEvidence";
import { SavedResearchUnavailableError } from "./savedResearchEvidence";

export function strategySearchJson<T>(
  data: T,
  durationMs: number,
  init?: ResponseInit,
): NextResponse<RextoraApiResponse<T> & { code?: undefined }> {
  return NextResponse.json(
    {
      ok: true,
      data,
      meta: buildApiMeta({
        source: "rextora-strategy-search",
        cached: false,
        durationMs,
      }),
    },
    init,
  );
}

export function strategySearchError(
  err: unknown,
  durationMs: number,
): NextResponse<
  RextoraApiResponse<null> & { code: string; details?: string[] }
> {
  if (err instanceof SavedResearchUnavailableError) {
    return NextResponse.json({
      ok: false,
      data: null,
      meta: buildApiMeta({ source: "rextora-strategy-search", cached: false, durationMs }),
      error: err.message,
      code: err.code,
    }, { status: err.httpStatus });
  }
  const mappedError = err instanceof JobDataEvidenceIntegrityError
    ? new StrategySearchApiError(
        "INVALID_STATE",
        "저장된 시장 데이터 출처 근거를 검증할 수 없어 결과를 안전하게 표시하지 않았습니다.",
        409,
      )
    : err;
  if (mappedError instanceof StrategySearchApiError) {
    return NextResponse.json(
      {
        ok: false,
        data: null,
        meta: buildApiMeta({
          source: "rextora-strategy-search",
          cached: false,
          durationMs,
        }),
        error: mappedError.message,
        code: mappedError.code,
        ...(mappedError.details.length > 0 ? { details: mappedError.details } : {}),
      },
      { status: mappedError.httpStatus },
    );
  }
  return NextResponse.json(
    {
      ok: false,
      data: null,
      meta: buildApiMeta({
        source: "rextora-strategy-search",
        cached: false,
        durationMs,
      }),
      error: err instanceof Error ? err.message : "strategy-search request failed",
      code: "INTERNAL_EXECUTION_FAILURE",
    },
    { status: 500 },
  );
}
