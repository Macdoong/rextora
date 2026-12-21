import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import {
  loadFirstRunOnboardingPreferences,
  loadFirstRunState,
  saveFirstRunState,
} from "../src/lib/rextora/firstRun/firstRunStateStore";

describe("user-scoped onboarding preferences", () => {
  let tempRoot = "";
  let previousDataDir: string | undefined;

  beforeEach(() => {
    previousDataDir = process.env.REXTORA_DATA_DIR;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-onboarding-user-"));
    process.env.REXTORA_DATA_DIR = tempRoot;
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataDir;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("saves and reloads personal selections without changing shared demo/setup state", async () => {
    const { user: ceo } = await ensureTestUser("ceo");
    const { user: admin } = await ensureTestUser("admin");
    saveFirstRunState({ setupDismissedAt: "2026-12-01T00:00:00.000Z", demoInitializedAt: null });

    const { POST } = await import("../app/api/rextora/first-run/onboarding/route");
    const response = await POST(await authedRequest(
      "http://localhost/api/rextora/first-run/onboarding",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "progress",
          experienceLevel: "familiar",
          researchObjective: "test_idea",
        }),
      },
      "ceo",
    ));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.data.preferences.experienceLevel).toBe("familiar");
    expect(body.data.preferences.researchObjective).toBe("test_idea");
    expect(loadFirstRunOnboardingPreferences(ceo.userId).experienceLevel).toBe("familiar");
    expect(loadFirstRunOnboardingPreferences(admin.userId)).toMatchObject({
      experienceLevel: null,
      researchObjective: null,
      dismissedAt: null,
      completedAt: null,
    });
    expect(loadFirstRunState()).toMatchObject({
      setupDismissedAt: "2026-12-01T00:00:00.000Z",
      demoInitializedAt: null,
    });

    const disk = JSON.parse(fs.readFileSync(path.join(tempRoot, "first-run.json"), "utf8"));
    expect(disk.onboardingByUser[ceo.userId].researchObjective).toBe("test_idea");
    expect(disk.onboardingByUser[admin.userId]).toBeUndefined();
  });

  it("keeps dismiss and completion scoped to the authenticated user and rejects invalid values", async () => {
    const { user: ceo } = await ensureTestUser("ceo");
    const { user: admin } = await ensureTestUser("admin");
    const { POST } = await import("../app/api/rextora/first-run/onboarding/route");

    const invalid = await POST(await authedRequest(
      "http://localhost/api/rextora/first-run/onboarding",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ experienceLevel: "owner" }),
      },
      "ceo",
    ));
    expect(invalid.status).toBe(400);

    const dismissed = await POST(await authedRequest(
      "http://localhost/api/rextora/first-run/onboarding",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss" }),
      },
      "ceo",
    ));
    expect(dismissed.status).toBe(200);
    expect(loadFirstRunOnboardingPreferences(ceo.userId).dismissedAt).toBeTruthy();
    expect(loadFirstRunOnboardingPreferences(admin.userId).dismissedAt).toBeNull();

    const completed = await POST(await authedRequest(
      "http://localhost/api/rextora/first-run/onboarding",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete" }),
      },
      "admin",
    ));
    expect(completed.status).toBe(200);
    expect(loadFirstRunOnboardingPreferences(admin.userId)).toMatchObject({
      completedAt: expect.any(String),
      dismissedAt: null,
    });
    expect(loadFirstRunState().setupDismissedAt).toBeNull();
    expect(loadFirstRunState().setupCompletedAt).toBeNull();
  });

  it("does not overwrite an unreadable historical first-run state file", async () => {
    const { user } = await ensureTestUser("ceo");
    const statePath = path.join(tempRoot, "first-run.json");
    const original = "{historical state that cannot be parsed";
    fs.writeFileSync(statePath, original, "utf8");
    expect(() => loadFirstRunOnboardingPreferences(user.userId)).not.toThrow();
    const { saveFirstRunOnboardingPreferences } = await import("../src/lib/rextora/firstRun/firstRunStateStore");
    expect(() => saveFirstRunOnboardingPreferences(user.userId, { experienceLevel: "new" })).toThrow("FIRST_RUN_STATE_UNREADABLE");
    expect(fs.readFileSync(statePath, "utf8")).toBe(original);
  });
});
