#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// A directory name, BUILD_ID file, or an environment variable in this
// process cannot prove that another Next.js process is not using the build.
// Keep the historical command read-only; never remove or follow candidates.
export function inventoryTemporaryBuilds(root, trackedFiles, configuredDirectory = ".next", entries = fs.readdirSync(root, { withFileTypes: true })) {
  const active = path.resolve(root, configuredDirectory || ".next");
  return entries.filter(({ name }) => name.startsWith(".next-")).map((entry) => {
    const candidate = path.join(root, entry.name);
    const tracked = trackedFiles.some((file) => file === entry.name || file.startsWith(`${entry.name}/`));
    const containsActive = active === candidate || active.startsWith(candidate + path.sep);
    const reason = entry.isSymbolicLink() ? "SYMLINK"
      : !entry.isDirectory() ? "NOT_DIRECTORY"
        : tracked ? "TRACKED"
          : containsActive ? "CONFIGURED_BUILD"
            : "OWNERSHIP_AND_PROCESS_USAGE_UNVERIFIED";
    return { name: entry.name, reason };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function main() {
  if (process.argv.length > 2) {
    throw new Error("Inventory only: this command accepts no arguments and cannot delete builds.");
  }
  const root = fs.realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" }).split("\0");
  const entries = inventoryTemporaryBuilds(root, tracked, process.env.REXTORA_NEXT_DIST_DIR);
  for (const entry of entries) console.log(JSON.stringify(entry));
  console.log(`Read-only build inventory: ${entries.length} entries, 0 removed.`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main();
