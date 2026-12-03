import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import type { ResearchEvent } from "./events";

export async function readCompressedEvents(filePath: string): Promise<ResearchEvent[]> {
  const events: ResearchEvent[] = [];
  await streamCompressedLines(filePath, (line) => {
    events.push(JSON.parse(line) as ResearchEvent);
  });
  return events;
}

export async function streamCompressedLines(filePath: string, onLine: (line: string) => void): Promise<void> {
  const input = fs.createReadStream(filePath).pipe(zlib.createGunzip());
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim()) onLine(line);
  }
}

export async function compressedByteSize(files: string[]): Promise<number> {
  return files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
}
