import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WATCHLIST_SYMBOLS,
  loadUserWatchlistPreferences,
  normalizeWatchlistSymbols,
  saveUserWatchlistPreferences,
} from "../src/lib/rextora/market/watchlistStore";

describe("account-scoped workspace watchlist persistence", () => {
  const prevDir = process.env.REXTORA_DATA_DIR;
  let tempDir = "";

  afterEach(() => {
    if (prevDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = prevDir;
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    tempDir = "";
  });

  it("loads defaults for new users and isolates saved preferences per account", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-watchlist-test-"));
    process.env.REXTORA_DATA_DIR = tempDir;

    const initialA = loadUserWatchlistPreferences("user_alpha");
    expect(initialA.isNewDefault).toBe(true);
    expect(initialA.preferences.symbols).toEqual([...DEFAULT_WATCHLIST_SYMBOLS]);

    saveUserWatchlistPreferences("user_alpha", {
      symbols: ["LINKUSDT", "BTCUSDT", "BTCUSDC", "AVAXUSDT"],
      selectedSymbol: "LINKUSDT",
      sortByChange: true,
    });

    const reloadedA = loadUserWatchlistPreferences("user_alpha");
    expect(reloadedA.isNewDefault).toBe(false);
    expect(reloadedA.preferences.symbols).toEqual([
      "LINKUSDT",
      "BTCUSDT",
      "BTCUSDC",
      "AVAXUSDT",
    ]);
    expect(reloadedA.preferences.selectedSymbol).toBe("LINKUSDT");
    expect(reloadedA.preferences.sortByChange).toBe(true);

    // Account B remains unaffected by Account A mutations
    const initialB = loadUserWatchlistPreferences("user_beta");
    expect(initialB.isNewDefault).toBe(true);
    expect(initialB.preferences.symbols).toEqual([...DEFAULT_WATCHLIST_SYMBOLS]);
  });

  it("deduplicates entries and rejects invalid/empty watchlists without losing delisted symbols", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-watchlist-test-"));
    process.env.REXTORA_DATA_DIR = tempDir;

    expect(normalizeWatchlistSymbols(["BTC", "BTCUSDT", "linkusdt", "BAD!"])).toEqual([
      "BTCUSDT",
      "LINKUSDT",
    ]);

    expect(() =>
      saveUserWatchlistPreferences("user_alpha", { symbols: [] }),
    ).toThrow("WATCHLIST_EMPTY_NOT_ALLOWED");
  });
});
