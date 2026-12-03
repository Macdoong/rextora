import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { sha256Hex } from "./checksum";
import { createMarketCursor } from "./replay";
import { judgeSymbol } from "../scalpArena/judgment";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import type { ResearchEvent } from "./events";

export interface CompressionMeasurement {
  source: string;
  compressedPath: string;
  originalBytes: number;
  compressedBytes: number;
  ratio: number | null;
  compressMs: number;
  decompressMs: number;
  peakRssBytes: number;
  events: number;
  mismatches: number;
  replayMs: number;
  decisionsMatch: boolean;
  checksum: string;
}

async function decisionDigest(file: string, gzipped: boolean): Promise<string> {
  const cursor = createMarketCursor();
  const chunks: string[] = [];
  const input = gzipped
    ? fs.createReadStream(file).pipe(zlib.createGunzip())
    : fs.createReadStream(file);
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const nextAt = new Map<string, number>();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as ResearchEvent;
    const view = cursor.apply(event);
    if (!view.market || view.now == null || !view.symbol || event.stream !== "bookTicker") continue;
    if (view.now < (nextAt.get(view.symbol) ?? Number.NEGATIVE_INFINITY)) continue;
    if (!view.market.bookValid) continue;
    const judgment = judgeSymbol(view.market, view.now, ARENA_ASSUMED_TAKER_FEE);
    chunks.push(`${view.now}:${view.symbol}:${judgment.direction}:${judgment.score}`);
    nextAt.set(view.symbol, view.now + 1_000);
  }
  return chunks.join("\n");
}

export async function measureLosslessGzip(source: string, dest: string): Promise<CompressionMeasurement> {
  const originalBytes = fs.statSync(source).size;
  let peakRss = process.memoryUsage().rss;
  const watch = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 100);
  const compressStarted = performance.now();
  await pipeline(fs.createReadStream(source), zlib.createGzip({ level: 6 }), fs.createWriteStream(dest));
  const compressMs = performance.now() - compressStarted;
  const compressedBytes = fs.statSync(dest).size;
  const checksum = sha256Hex(fs.readFileSync(dest));
  const decodeStarted = performance.now();
  const original = readline.createInterface({ input: fs.createReadStream(source), crlfDelay: Infinity });
  const decoded = readline.createInterface({
    input: fs.createReadStream(dest).pipe(zlib.createGunzip()),
    crlfDelay: Infinity,
  });
  const left = original[Symbol.asyncIterator]();
  const right = decoded[Symbol.asyncIterator]();
  let events = 0;
  let mismatches = 0;
  for (;;) {
    const a = await left.next();
    const b = await right.next();
    if (a.done && b.done) break;
    const aLine = a.done ? "" : String(a.value).trim();
    const bLine = b.done ? "" : String(b.value).trim();
    if (!aLine && !bLine) continue;
    if (aLine) events += 1;
    if (aLine !== bLine) mismatches += 1;
    if (a.done !== b.done) mismatches += 1;
  }
  original.close();
  decoded.close();
  const decompressMs = performance.now() - decodeStarted;
  const replayStarted = performance.now();
  const plainDigest = await decisionDigest(source, false);
  const gzipDigest = await decisionDigest(dest, true);
  const replayMs = performance.now() - replayStarted;
  clearInterval(watch);
  return {
    source,
    compressedPath: dest,
    originalBytes,
    compressedBytes,
    ratio: compressedBytes > 0 ? originalBytes / compressedBytes : null,
    compressMs,
    decompressMs,
    peakRssBytes: peakRss,
    events,
    mismatches,
    replayMs,
    decisionsMatch: plainDigest === gzipDigest,
    checksum,
  };
}
