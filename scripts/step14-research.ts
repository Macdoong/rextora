import { runStep14 } from "../src/lib/rextora/scalpArenaResearch/runStep14";

const fields = await runStep14();
process.stdout.write(`${fields.FINAL_STATUS}\n`);
process.stdout.write(`${fields.NET_ACCOUNT_PROFIT}\n`);
