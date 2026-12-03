import fs from "node:fs";
import path from "node:path";
import { probeStep15Universe } from "../src/lib/rextora/scalpArenaResearch/step15Acquire";
import { researchRoot } from "../src/lib/rextora/scalpArenaResearch/paths";

const probed = await probeStep15Universe();
const root = researchRoot();
const dest = path.join(root, "step15", "probe.json");
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(probed, null, 2));
const missing = probed.files.filter((file) => file.bytes == null || (file.status !== 200 && file.status !== 206));
console.log(`developmentBytes=${probed.developmentBytes} files=${probed.files.length} missing=${missing.length} free=${probed.freeBytes}`);
for (const file of missing.slice(0, 20)) console.log(`missing ${file.segment} ${file.symbol} ${file.day} ${file.role} ${file.status}`);
