import fs from "node:fs/promises";
import { createHash } from "node:crypto";

const baseline = JSON.parse(await fs.readFile(
  "design-review/strategy-search/verification-h04/PROTECTED_INTEGRITY.json", "utf8",
)) as { files: Array<{ path: string; expected: string }> };
const files = await Promise.all(baseline.files.map(async ({ path, expected }) => {
  const actual = createHash("sha256").update(await fs.readFile(path)).digest("hex");
  return { path, expected, actual, unchanged: actual === expected };
}));
const result = { baseline: "H04 protected fingerprints", matched: files.filter(f => f.unchanged).length, total: files.length, files };
await fs.writeFile("design-review/strategy-search/verification-h05/PROTECTED_INTEGRITY.json", JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ matched: result.matched, total: result.total }));
if (result.matched !== result.total) process.exitCode = 1;
