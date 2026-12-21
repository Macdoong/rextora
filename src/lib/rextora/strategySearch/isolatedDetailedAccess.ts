import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rextoraDataRoot, strategySearchRoot } from "../storage/runtimePaths";
import { isPathInsideProductionRextoraStore } from "../storage/testStoreGuard";

/** No feature flag alone can expose this experiment in the normal runtime. */
export function isolatedDetailedAccessEnabled(): boolean {
  if(process.env.REXTORA_PHASE05C_ISOLATED!=="1" || !process.env.REXTORA_E2E_DATA_ROOT || !process.env.REXTORA_DATA_DIR) return false;
  try{
    const root=fs.realpathSync(rextoraDataRoot());
    const testRoot=fs.realpathSync(process.env.REXTORA_E2E_DATA_ROOT);
    const temp=fs.realpathSync(os.tmpdir());
    const search=fs.realpathSync(strategySearchRoot());
    const marker=path.join(root,".rextora-e2e-data-root-owner");
    const markerStat=fs.lstatSync(marker);
    return root===testRoot && path.dirname(root)===temp && path.basename(root).startsWith("rextora-e2e-data-") &&
      !isPathInsideProductionRextoraStore(root) && !isPathInsideProductionRextoraStore(search) &&
      search===path.join(root,"strategy-search") && markerStat.isFile() && !markerStat.isSymbolicLink() &&
      markerStat.size===64 && /^[a-f0-9]{64}$/.test(fs.readFileSync(marker,"utf8"));
  }catch{return false;}
}
