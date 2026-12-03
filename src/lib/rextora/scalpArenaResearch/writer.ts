import fs from "node:fs";
import path from "node:path";

export interface WriterStats {
  bytes: number;
  written: number;
  dropped: number;
  queue: number;
  maxQueue: number;
  stopped: boolean;
}

export function createBoundedWriter(filePath: string, maxBytes: number) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const stream = fs.createWriteStream(filePath, { flags: "wx" });
  const queue: string[] = [];
  let bytes = 0;
  let written = 0;
  let dropped = 0;
  let maxQueue = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let drain: (() => void) | null = null;

  function schedule(): void {
    if (timer) return;
    timer = setTimeout(flush, 20);
  }

  function flush(): void {
    timer = null;
    while (queue.length > 0) {
      const line = queue[0];
      if (!line) break;
      if (!stream.write(`${line}\n`)) {
        queue.shift();
        written += 1;
        drain = () => {
          drain = null;
          flush();
        };
        stream.once("drain", drain);
        return;
      }
      queue.shift();
      written += 1;
    }
  }

  return {
    filePath,
    enqueue(line: string): boolean {
      const size = Buffer.byteLength(line) + 1;
      if (stopped || bytes + size > maxBytes) {
        stopped = true;
        dropped += 1;
        return false;
      }
      queue.push(line);
      bytes += size;
      if (queue.length > maxQueue) maxQueue = queue.length;
      schedule();
      return true;
    },
    stats(): WriterStats {
      return { bytes, written, dropped, queue: queue.length, maxQueue, stopped };
    },
    async shutdown(): Promise<WriterStats> {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (drain) stream.off("drain", drain);
      flush();
      await new Promise<void>((resolve, reject) => {
        stream.end(() => resolve());
        stream.once("error", reject);
      });
      return { bytes, written, dropped, queue: queue.length, maxQueue, stopped };
    },
  };
}
