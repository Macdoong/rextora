import { listStrategySearchTrialsApi } from "@/src/lib/rextora/strategySearch/jobApiService";
import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { getSearchTrial } from "@/src/lib/rextora/strategySearch/jobStore";
import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";

type Ctx = { params: Promise<{ jobId: string }> };

/** GET /api/rextora/strategy-search/[jobId]/trials?limit=&offset=&passedOnly= */
export async function GET(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    const url = new URL(request.url);
    // Exact, owner-authorized read for Results provenance. Never enumerate
    // the trial directory or substitute another candidate.
    if (url.searchParams.has("iteration")) {
      const raw = url.searchParams.get("iteration") ?? "";
      const iteration = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(iteration) || iteration < 0) {
        return Response.json({ok:false,error:"Invalid iteration"},{status:400});
      }
      const trial = getSearchTrial(jobId, iteration);
      const windows = trial?.windowResults ?? [];
      const primary = windows[0];
      const singleMarket = windows.length > 0 && new Set(windows.map(w=>w.symbol)).size === 1;
      const metric = (key:string) => typeof primary?.[key] === "number" && Number.isFinite(primary[key]) ? primary[key] : null;
      return strategySearchJson(trial && singleMarket ? {
        jobId,iteration,candidateId:trial.candidateId,paramsHash:trial.paramsHash,
        totalReturn:metric("totalReturn"),mdd:metric("mdd"),trades:metric("trades"),profitFactor:metric("profitFactor"),
      } : null,Date.now()-start);
    }
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const passedOnly = url.searchParams.get("passedOnly") === "true";
    const data = listStrategySearchTrialsApi(jobId, {
      limit,
      offset,
      passedOnly,
    });
    return strategySearchJson(data, Date.now() - start);
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
