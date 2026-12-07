import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "../app/api/rextora/scalp-arena-research/shadow/route";

describe("Arena shadow route production and status isolation", () => {
  let root = "";
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    dataDir: process.env.REXTORA_DATA_DIR,
    enabled: process.env.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED,
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-shadow-route-"));
    process.env.REXTORA_DATA_DIR = root;
    process.env.NODE_ENV = "production";
    process.env.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED = "false";
  });

  afterEach(() => {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.dataDir === undefined) delete process.env.REXTORA_DATA_DIR; else process.env.REXTORA_DATA_DIR = previous.dataDir;
    if (previous.enabled === undefined) delete process.env.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED;
    else process.env.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED = previous.enabled;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("denies production reads and writes before importing or creating the SQLite store", async () => {
    const get = await GET(new Request("https://rextora.example/api/rextora/scalp-arena-research/shadow", { headers: { host: "rextora.example" } }));
    const post = await POST(new Request("https://rextora.example/api/rextora/scalp-arena-research/shadow", {
      method: "POST", headers: { host: "rextora.example", "content-type": "application/json" }, body: JSON.stringify({ action: "start" }),
    }));
    expect(get.status).toBe(404);
    expect(post.status).toBe(404);
    expect(fs.existsSync(path.join(root, "scalp-arena-research", "shadow"))).toBe(false);
  });

  it("does not initialize the store for an explicitly configured but unauthenticated local status request", async () => {
    process.env.NODE_ENV = "development";
    process.env.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED = "true";
    const response = await GET(new Request("http://127.0.0.1:3000/api/rextora/scalp-arena-research/shadow", {
      headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
    }));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(path.join(root, "scalp-arena-research", "shadow"))).toBe(false);
  });
});
