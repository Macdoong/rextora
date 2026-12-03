import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { sha256Hex } from "./checksum";

export const COMPRESSION_CODEC = "gzip" as const;

export interface CompressedPart {
  path: string;
  sha256: string;
  compressedBytes: number;
  events: number;
}

export interface CompressedWriterStats {
  events: number;
  dropped: number;
  queue: number;
  maxQueue: number;
  storedBytes: number;
  originalBytes: number;
  stopped: boolean;
  stopReason: string | null;
  files: CompressedPart[];
}

export function createCompressedEventWriter(dir: string, options: {
  maxStoredBytes: number;
  rotateBytes?: number;
  reserveBytes?: number;
  maxQueue?: number;
}): {
  enqueue(line: string, queuedAt?: number): boolean;
  requestStop(reason: string): void;
  stats(): CompressedWriterStats;
  shutdown(): Promise<CompressedWriterStats>;
  acceptSamples(): number[];
  flushSamples(): number[];
} {
  fs.mkdirSync(dir, { recursive: true });
  const rotateBytes = options.rotateBytes ?? 64 * 1024 * 1024;
  const reserveBytes = options.reserveBytes ?? 32 * 1024 * 1024;
  const maxQueue = options.maxQueue ?? 20_000;
  const files: CompressedPart[] = [];
  const queue: Array<{ line: string; queuedAt: number }> = [];
  const acceptSamples: number[] = [];
  const flushSamples: number[] = [];
  let events = 0;
  let dropped = 0;
  let maxQueueSeen = 0;
  let storedBytes = 0;
  let originalBytes = 0;
  let stopped = false;
  let stopReason: string | null = null;
  let partEvents = 0;
  let partBytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let gzip: zlib.Gzip | null = null;
  let output: fs.WriteStream | null = null;
  let partPath = "";
  let partIndex = 0;
  let writing = false;

  function overBudget(nextBytes: number): boolean {
    return storedBytes + partBytes + nextBytes + reserveBytes > options.maxStoredBytes;
  }

  function openPart(): void {
    partPath = path.join(dir, `events-${String(partIndex).padStart(4, "0")}.jsonl.gz`);
    partIndex += 1;
    partEvents = 0;
    partBytes = 0;
    output = fs.createWriteStream(partPath, { flags: "wx" });
    gzip = zlib.createGzip({ level: 6 });
    gzip.pipe(output);
    gzip.on("data", (chunk: Buffer) => {
      partBytes += chunk.length;
    });
  }

  async function closePart(): Promise<void> {
    const zipper = gzip;
    const file = output;
    const target = partPath;
    const count = partEvents;
    if (!zipper || !file) return;
    gzip = null;
    output = null;
    await new Promise<void>((resolve, reject) => {
      file.once("error", reject);
      zipper.once("error", reject);
      file.once("finish", () => resolve());
      zipper.end();
    });
    const compressedBytes = fs.statSync(target).size;
    storedBytes += compressedBytes;
    const sha256 = sha256Hex(fs.readFileSync(target));
    files.push({ path: target, sha256, compressedBytes, events: count });
    partBytes = 0;
  }

  async function pump(): Promise<void> {
    if (writing) return;
    writing = true;
    try {
      while (queue.length > 0) {
        if (!gzip || !output) openPart();
        const item = queue[0];
        if (!item || !gzip) break;
        const payload = Buffer.from(`${item.line}\n`);
        if (overBudget(payload.length)) {
          stopped = true;
          stopReason = stopReason ?? "저장 한도";
          dropped += queue.length;
          queue.length = 0;
          break;
        }
        queue.shift();
        acceptSamples.push(performance.now() - item.queuedAt);
        const ok = gzip.write(payload);
        originalBytes += payload.length;
        events += 1;
        partEvents += 1;
        if (!ok) {
          await new Promise<void>((resolve) => gzip?.once("drain", () => resolve()));
        }
        flushSamples.push(performance.now() - item.queuedAt);
        if (partBytes >= rotateBytes) await closePart();
      }
    } finally {
      writing = false;
      if (queue.length > 0 && !stopped) schedule();
    }
  }

  function schedule(): void {
    if (timer || writing) return;
    timer = setTimeout(() => {
      timer = null;
      void pump();
    }, 20);
  }

  return {
    enqueue(line, queuedAt = performance.now()) {
      if (stopped || queue.length >= maxQueue || overBudget(Buffer.byteLength(line) + 1)) {
        if (!stopped && (queue.length >= maxQueue || overBudget(Buffer.byteLength(line) + 1))) {
          stopped = true;
          stopReason = queue.length >= maxQueue ? "대기열 한도" : "저장 한도";
        }
        dropped += 1;
        return false;
      }
      queue.push({ line, queuedAt });
      if (queue.length > maxQueueSeen) maxQueueSeen = queue.length;
      schedule();
      return true;
    },
    requestStop(reason) {
      stopped = true;
      stopReason = reason;
    },
    stats() {
      return {
        events,
        dropped,
        queue: queue.length,
        maxQueue: maxQueueSeen,
        storedBytes: storedBytes + partBytes,
        originalBytes,
        stopped,
        stopReason,
        files: [...files],
      };
    },
    async shutdown() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      while (writing) await new Promise((resolve) => setTimeout(resolve, 5));
      await pump();
      if (gzip) await closePart();
      return {
        events,
        dropped,
        queue: queue.length,
        maxQueue: maxQueueSeen,
        storedBytes,
        originalBytes,
        stopped,
        stopReason,
        files: [...files],
      };
    },
    acceptSamples() {
      return acceptSamples;
    },
    flushSamples() {
      return flushSamples;
    },
  };
}

