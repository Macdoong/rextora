import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { GET as listPaperGet } from "../app/api/rextora/paper/session/route";
import { GET as paperDetailGet } from "../app/api/rextora/paper/session/[id]/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { ensureTestUser } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const childMode = process.env.REXTORA_PAPER_FRESH_API_CHILD === "1";

function paperApiRequest(url: string, token: string): Request {
  return new Request(url, {
    headers: {
      Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
      Origin: "http://localhost",
    },
  });
}

function sha256(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

if (childMode) {
  test("fresh process Paper API list and detail agree with the persisted owner-bound record", async () => {
    const sessionId = process.env.REXTORA_PAPER_FRESH_API_SESSION_ID;
    const ownerToken = process.env.REXTORA_PAPER_FRESH_API_OWNER_TOKEN;
    const foreignToken = process.env.REXTORA_PAPER_FRESH_API_FOREIGN_TOKEN;
    if (!sessionId || !ownerToken || !foreignToken) {
      throw new Error("Isolated Paper API child inputs are incomplete.");
    }

    const origin = "http://localhost";
    const ownerListResponse = await listPaperGet(
      paperApiRequest(`${origin}/api/rextora/paper/session`, ownerToken),
    );
    expect(ownerListResponse.status).toBe(200);
    const ownerList = await ownerListResponse.json() as {
      data?: { sessions?: Array<Record<string, unknown>> };
    };
    const listed = ownerList.data?.sessions?.find((row) => row.id === sessionId);
    expect(listed).toMatchObject({
      id: sessionId,
      status: "pending_approval",
      mode: "paper",
      exchangeCalled: false,
    });

    const ownerDetailResponse = await paperDetailGet(
      paperApiRequest(`${origin}/api/rextora/paper/session/${sessionId}`, ownerToken),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(ownerDetailResponse.status).toBe(200);
    const ownerDetail = await ownerDetailResponse.json() as {
      data?: { session?: Record<string, unknown> };
    };
    expect(ownerDetail.data?.session).toMatchObject({
      id: sessionId,
      status: "pending_approval",
      mode: "paper",
      exchangeCalled: false,
    });

    const foreignListResponse = await listPaperGet(
      paperApiRequest(`${origin}/api/rextora/paper/session`, foreignToken),
    );
    expect(foreignListResponse.status).toBe(200);
    const foreignList = await foreignListResponse.json() as {
      data?: { sessions?: Array<Record<string, unknown>> };
    };
    expect(foreignList.data?.sessions?.some((row) => row.id === sessionId)).toBe(false);

    const foreignDetailResponse = await paperDetailGet(
      paperApiRequest(`${origin}/api/rextora/paper/session/${sessionId}`, foreignToken),
      { params: Promise.resolve({ id: sessionId }) },
    );
    expect(foreignDetailResponse.status).toBe(404);
  });
} else {
  test("a fresh process reads persisted Paper file/index through owner-scoped APIs without rewriting them", async () => {
    const strategyStore = installIsolatedStrategyStore();
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-api-fresh-process-"));
    const paperRoot = path.join(dataRoot, "paper-sessions");
    fs.mkdirSync(paperRoot, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    const previousStrategyRoot = process.env.REXTORA_STRATEGIES_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;

    try {
      process.env.REXTORA_DATA_DIR = dataRoot;
      process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
      process.env.REXTORA_STRATEGIES_DIR = strategyStore.root;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      invalidateJsonStoreCache();
      ensureStrategyStore();

      const owner = await ensureTestUser("operator");
      const foreign = await ensureTestUser("ceo");
      const strategy = createStrategy({
        name: "Fresh-process Paper API projection fixture",
        ownerUserId: owner.user.userId,
        strategyType: "safe_params",
      });
      const session = preparePaperSessionService({
        strategyId: strategy.id,
        ownerUserId: owner.user.userId,
        idempotencyKey: "fresh-process-paper-api-projection",
        requireApproval: true,
      }, {
        rootDir: paperRoot,
        manageExecutor: false,
        actor: owner.user,
      });
      expect(session).toMatchObject({
        status: "pending_approval",
        ownerUserId: owner.user.userId,
        strategyId: strategy.id,
        mode: "paper",
        exchangeCalled: false,
      });

      const sessionPath = path.join(paperRoot, `${session.id}.json`);
      const indexPath = path.join(paperRoot, "index.json");
      const persisted = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as {
        id: string;
        sessionId: string;
        ownerUserId: string | null;
        strategyId: string;
        strategyHash: string;
        status: string;
        mode: string;
        exchangeCalled: boolean;
      };
      const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        sessions?: Array<{ id: string; ownerUserId?: string | null; strategyId: string; status: string }>;
      };
      expect(persisted).toMatchObject({
        id: session.id,
        sessionId: session.id,
        ownerUserId: owner.user.userId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "pending_approval",
        mode: "paper",
        exchangeCalled: false,
      });
      expect(index.sessions).toContainEqual(expect.objectContaining({
        id: session.id,
        ownerUserId: owner.user.userId,
        strategyId: strategy.id,
        status: "pending_approval",
      }));

      const sessionHashBefore = sha256(sessionPath);
      const indexHashBefore = sha256(indexPath);
      const ownerAuth = createSession(owner.user.userId);
      const foreignAuth = createSession(foreign.user.userId);
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/paperSessionFreshProcessApiProjection.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh process Paper API list and detail agree with the persisted owner-bound record",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 40_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: dataRoot,
          REXTORA_STRATEGIES_DIR: strategyStore.root,
          REXTORA_PAPER_SESSIONS_DIR: paperRoot,
          REXTORA_PAPER_FRESH_API_CHILD: "1",
          REXTORA_PAPER_FRESH_API_SESSION_ID: session.id,
          REXTORA_PAPER_FRESH_API_OWNER_TOKEN: ownerAuth.token,
          REXTORA_PAPER_FRESH_API_FOREIGN_TOKEN: foreignAuth.token,
        },
      });

      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
      expect(sha256(sessionPath)).toBe(sessionHashBefore);
      expect(sha256(indexPath)).toBe(indexHashBefore);
      expect(JSON.parse(fs.readFileSync(sessionPath, "utf8"))).toMatchObject({
        ownerUserId: owner.user.userId,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        status: "pending_approval",
        exchangeCalled: false,
      });
      expect(JSON.parse(fs.readFileSync(indexPath, "utf8")).sessions).toContainEqual(expect.objectContaining({
        id: session.id,
        ownerUserId: owner.user.userId,
        strategyId: strategy.id,
        status: "pending_approval",
      }));
    } finally {
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
      else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
      if (previousStrategyRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
      else process.env.REXTORA_STRATEGIES_DIR = previousStrategyRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      strategyStore.cleanup();
      fs.rmSync(dataRoot, { recursive: true, force: true });
      invalidateJsonStoreCache();
    }
  }, 60_000);
}
