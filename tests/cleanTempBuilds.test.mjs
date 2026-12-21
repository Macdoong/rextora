import { test } from "vitest";
import assert from "node:assert/strict";
import { inventoryTemporaryBuilds } from "../scripts/clean-temp-builds.mjs";

const entry = (name, type = "directory") => ({
  name,
  isDirectory: () => type === "directory",
  isSymbolicLink: () => type === "symlink",
});

test("inventory never treats configured or tracked directories as disposable", () => {
  assert.deepEqual(
    inventoryTemporaryBuilds(
      "/project",
      [".next-track/file with a newline\n"],
      ".next-runtime/dist",
      [entry(".next-track"), entry(".next-runtime"), entry(".next"), entry("data")],
    ),
    [{ name: ".next-runtime", reason: "CONFIGURED_BUILD" }, { name: ".next-track", reason: "TRACKED" }],
  );
});

test("inventory keeps links and cannot establish ownership of an alternate build", () => {
  assert.deepEqual(
    inventoryTemporaryBuilds(
      "/project",
      [],
      "/outside/.next-archive",
      [entry(".next-link", "symlink"), entry(".next-file", "file"), entry(".next-archive")],
    ),
    [
      { name: ".next-archive", reason: "OWNERSHIP_AND_PROCESS_USAGE_UNVERIFIED" },
      { name: ".next-file", reason: "NOT_DIRECTORY" },
      { name: ".next-link", reason: "SYMLINK" },
    ],
  );
});
