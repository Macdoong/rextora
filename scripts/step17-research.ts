import { runStep17Cli } from "../src/lib/rextora/scalpArenaResearch/runStep17";

runStep17Cli(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
