import path from "node:path";
import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { getSearchTrial } from "@/src/lib/rextora/strategySearch/jobStore";
import { isolatedDetailedAccessEnabled } from "@/src/lib/rextora/strategySearch/isolatedDetailedAccess";
import { projectDetailedArtifact, readDetailedArtifact } from "@/src/lib/rextora/strategySearch/isolatedDetailedArtifact";
import { strategySearchJson } from "@/src/lib/rextora/strategySearch/jobApiHttp";

const unavailable=()=>Response.json({ok:false,data:null,error:"격리 상세 재평가 자료 없음"},{status:404,headers:{"Cache-Control":"no-store"}});
export async function GET(request:Request,context:{params:Promise<{jobId:string}>}){
  const started=Date.now();
  if(!isolatedDetailedAccessEnabled())return unavailable();
  const {jobId}=await context.params;
  const query=new URL(request.url).searchParams;
  if(jobId!=="search_87893b96-5896-e343-3ecc-f3a3b2f467d4" || query.get("iteration")!=="1017" ||
    (query.has("version") && query.get("version")!=="1"))return unavailable();
  const access=requireSearchJobAccess(request,jobId,"read");
  if(!access.ok)return access.response;
  const trial=getSearchTrial(jobId,1017);
  const artifact=readDetailedArtifact(path.resolve("design-review/results/phase05c/isolated"),jobId,1017);
  if(!trial || !artifact || trial.candidateId!==artifact.candidateId || trial.paramsHash!==artifact.paramsHash || trial.researchEvaluationHash!==artifact.evaluationHash)return unavailable();
  const original=trial.windowResults.find(w=>w.windowId==="full" && w.symbol===artifact.symbol &&
    w.requestedFrom===Date.parse(artifact.from) && w.requestedTo===Date.parse(artifact.to));
  if(!original || original.totalReturn!==artifact.original.totalReturn || original.mdd!==artifact.original.mdd ||
    original.trades!==artifact.original.trades || original.profitFactor!==artifact.original.profitFactor)return unavailable();
  return strategySearchJson(projectDetailedArtifact(artifact),Date.now()-started,{headers:{"Cache-Control":"no-store"}});
}
