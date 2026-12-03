import { execFileSync } from "node:child_process";
import { cleanupOwnedE2eDataRootWithResult } from "./e2eDataRootLifecycle";

export default async function globalTeardown() {
  if (process.platform === "win32") {
    let output = "";
    try {
      output = execFileSync("cmd", ["/c", "netstat -ano | findstr :3100"], { encoding: "utf8" }).trim();
    } catch {
      // Continue to owned-store cleanup when the test server is already stopped.
    }

    const pids = new Set(output.split(/\r?\n/).map((line) => line.trim().split(/\s+/).at(-1)).filter(Boolean));
    for (const pid of pids) {
      try {
        execFileSync("powershell", ["-NoProfile", "-Command", `Stop-Process -Id ${pid} -Force`], { stdio: "ignore" });
      } catch {
        // The web server may already be stopped by Playwright.
      }
    }
  }

  const root = process.env.REXTORA_E2E_DATA_ROOT;
  const cleanupToken = process.env.REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN;
  // Playwright runs global teardown before webServer plugin teardown. Defer
  // store removal until process exit so the application server has stopped
  // all file-backed writes before the owned root is removed.
  process.once("exit", () => {
    const cleanup = cleanupOwnedE2eDataRootWithResult({ root, cleanupToken });
    if (cleanupToken && !cleanup.removed) {
      const errorCode = "errorCode" in cleanup && cleanup.errorCode
        ? `:${cleanup.errorCode}`
        : "";
      console.warn(
        `Retained E2E data root because cleanup failed (${cleanup.reason}${errorCode}).`,
      );
    }
  });
  delete process.env.REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN;
}
