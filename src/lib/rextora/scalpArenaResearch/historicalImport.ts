import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checksumMatches } from "./checksum";
import { dailyCatalog, type CatalogEntry } from "./officialCatalog";
import { historicalDir } from "./paths";
import { createIntegrityCursor } from "./integrity";
import { parseAggTradeCsv, parseKlineCsv, RESEARCH_SCHEMA_VERSION, type ResearchEvent } from "./events";

export const SMOKE_MAX_BYTES = 256 * 1024 * 1024;

export interface ProbeResult {
  id: string;
  url: string;
  status: number | null;
  bytes: number | null;
  suitableForFrozenBook: boolean;
  noteKo: string;
  error: string | null;
}

export interface ImportFileResult {
  id: string;
  url: string;
  checksumUrl: string;
  path: string | null;
  bytes: number;
  durationMs: number;
  skippedDuplicate: boolean;
  checksumOk: boolean | null;
  checksumExpected: string | null;
  checksumActual: string | null;
  rows: number;
  invalidRows: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  error: string | null;
}

export interface HistoricalSmokeResult {
  symbol: "BTCUSDT";
  day: string;
  mode: "reduced-feature";
  fullBaseline: false;
  probes: ProbeResult[];
  files: ImportFileResult[];
  downloadedBytes: number;
  durationMs: number;
  diskFreeBytes: number | null;
  keptPrefixKlines: ResearchEvent[];
  error: string | null;
}

type FetchLike = typeof fetch;

export function diskFreeBytes(dir: string): number | null {
  let cursor = path.resolve(dir);
  for (let i = 0; i < 8; i += 1) {
    try {
      if (fs.existsSync(cursor)) {
        const stats = fs.statfsSync(cursor);
        return Number(stats.bavail) * Number(stats.bsize);
      }
    } catch {
      // Try the parent when the research folder does not exist yet.
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

export function previousUtcDays(now: Date, count: number): string[] {
  const days: string[] = [];
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  cursor.setUTCDate(cursor.getUTCDate() - 1);
  for (let i = 0; i < count; i += 1) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return days;
}

async function probeEntry(entry: CatalogEntry, fetchImpl: FetchLike): Promise<ProbeResult> {
  try {
    const response = await fetchImpl(entry.url, { method: "HEAD" });
    const length = Number(response.headers.get("content-length"));
    return {
      id: entry.id,
      url: entry.url,
      status: response.status,
      bytes: Number.isFinite(length) && length > 0 ? length : null,
      suitableForFrozenBook: entry.suitableForFrozenBook,
      noteKo: entry.noteKo,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      id: entry.id,
      url: entry.url,
      status: null,
      bytes: null,
      suitableForFrozenBook: entry.suitableForFrozenBook,
      noteKo: entry.noteKo,
      error: error instanceof Error ? error.message : "조회 실패",
    };
  }
}

async function readResponse(response: Response): Promise<Buffer> {
  return Buffer.from(await response.arrayBuffer());
}

export async function importBtcDay(input: {
  root: string;
  now?: Date;
  fetchImpl?: FetchLike;
  maxBytes?: number;
}): Promise<HistoricalSmokeResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const maxBytes = input.maxBytes ?? SMOKE_MAX_BYTES;
  const started = Date.now();
  const days = previousUtcDays(input.now ?? new Date(), 10);
  let chosen: { day: string; probes: ProbeResult[] } | null = null;
  for (const day of days) {
    const probes = await Promise.all(dailyCatalog("BTCUSDT", day).map((entry) => probeEntry(entry, fetchImpl)));
    const kline = probes.find((item) => item.id === "klines-1m");
    const agg = probes.find((item) => item.id === "aggTrades");
    if (kline?.status === 200 && agg?.status === 200 && kline.bytes && agg.bytes && kline.bytes + agg.bytes <= maxBytes) {
      chosen = { day, probes };
      break;
    }
  }
  if (!chosen) {
    return {
      symbol: "BTCUSDT",
      day: "",
      mode: "reduced-feature",
      fullBaseline: false,
      probes: [],
      files: [],
      downloadedBytes: 0,
      durationMs: Date.now() - started,
      diskFreeBytes: diskFreeBytes(input.root),
      keptPrefixKlines: [],
      error: "256MiB 한도 안의 완료된 BTCUSDT 하루 파일을 찾지 못했습니다.",
    };
  }
  const free = diskFreeBytes(input.root);
  const needed = chosen.probes.filter((item) => item.id === "klines-1m" || item.id === "aggTrades").reduce((sum, item) => sum + (item.bytes ?? 0), 0);
  if (free != null && free < needed * 3) {
    return {
      symbol: "BTCUSDT",
      day: chosen.day,
      mode: "reduced-feature",
      fullBaseline: false,
      probes: chosen.probes,
      files: [],
      downloadedBytes: 0,
      durationMs: Date.now() - started,
      diskFreeBytes: free,
      keptPrefixKlines: [],
      error: "디스크 여유 공간이 다운로드 크기의 3배보다 작습니다.",
    };
  }
  const dir = historicalDir(input.root, "BTCUSDT", chosen.day);
  fs.mkdirSync(dir, { recursive: true });
  const files: ImportFileResult[] = [];
  let downloadedBytes = 0;
  const prefix: ResearchEvent[] = [];
  for (const id of ["klines-1m", "aggTrades"] as const) {
    const probe = chosen.probes.find((item) => item.id === id);
    if (!probe) continue;
    const saved = await downloadVerified({
      url: probe.url,
      dir,
      fetchImpl,
    });
    downloadedBytes += saved.downloadedBytes;
    const scanned = saved.path && saved.checksumOk ? await scanZip(saved.path, id, chosen.day, prefix) : { rows: 0, invalidRows: 0, firstTimestamp: null, lastTimestamp: null, error: saved.error };
    files.push({
      id,
      url: probe.url,
      checksumUrl: `${probe.url}.CHECKSUM`,
      path: saved.path,
      bytes: saved.bytes,
      durationMs: saved.durationMs,
      skippedDuplicate: saved.skippedDuplicate,
      checksumOk: saved.checksumOk,
      checksumExpected: saved.checksumExpected,
      checksumActual: saved.checksumActual,
      rows: scanned.rows,
      invalidRows: scanned.invalidRows,
      firstTimestamp: scanned.firstTimestamp,
      lastTimestamp: scanned.lastTimestamp,
      error: saved.error ?? scanned.error,
    });
  }
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    symbol: "BTCUSDT",
    day: chosen.day,
    probes: chosen.probes,
    files,
    orderBookUsed: false,
    noteKo: "퍼센트 호가 파일은 기존 호가 불균형 점수의 입력이 아니라서 받지 않았습니다.",
  }, null, 2));
  return {
    symbol: "BTCUSDT",
    day: chosen.day,
    mode: "reduced-feature",
    fullBaseline: false,
    probes: chosen.probes,
    files,
    downloadedBytes,
    durationMs: Date.now() - started,
    diskFreeBytes: free,
    keptPrefixKlines: prefix,
    error: files.some((file) => file.error) ? "일부 파일을 확인하지 못했습니다." : null,
  };
}

async function downloadVerified(input: { url: string; dir: string; fetchImpl: FetchLike }): Promise<{
  path: string | null;
  bytes: number;
  downloadedBytes: number;
  durationMs: number;
  skippedDuplicate: boolean;
  checksumOk: boolean | null;
  checksumExpected: string | null;
  checksumActual: string | null;
  error: string | null;
}> {
  const started = Date.now();
  const name = input.url.split("/").pop() ?? "download.zip";
  const finalPath = path.join(input.dir, name);
  const checksumPath = path.join(input.dir, `${name}.CHECKSUM`);
  let checksumText = fs.existsSync(checksumPath) ? fs.readFileSync(checksumPath, "utf8") : "";
  let checksumDownloaded = 0;
  if (!checksumText) {
    const response = await input.fetchImpl(`${input.url}.CHECKSUM`);
    if (response.ok) {
      checksumText = await response.text();
      fs.writeFileSync(checksumPath, checksumText);
      checksumDownloaded = Buffer.byteLength(checksumText);
    }
  }
  if (fs.existsSync(finalPath) && checksumText) {
    const existing = fs.readFileSync(finalPath);
    const check = checksumMatches(existing, checksumText);
    if (check.ok) {
      return {
        path: finalPath,
        bytes: existing.length,
        downloadedBytes: checksumDownloaded,
        durationMs: Date.now() - started,
        skippedDuplicate: true,
        checksumOk: true,
        checksumExpected: check.expected,
        checksumActual: check.actual,
        error: null,
      };
    }
  }
  const response = await input.fetchImpl(input.url);
  if (!response.ok) {
    return { path: null, bytes: 0, downloadedBytes: checksumDownloaded, durationMs: Date.now() - started, skippedDuplicate: false, checksumOk: null, checksumExpected: null, checksumActual: null, error: `HTTP ${response.status}` };
  }
  const bytes = await readResponse(response);
  const partial = `${finalPath}.partial`;
  fs.writeFileSync(partial, bytes);
  if (!checksumText) {
    return { path: partial, bytes: bytes.length, downloadedBytes: bytes.length + checksumDownloaded, durationMs: Date.now() - started, skippedDuplicate: false, checksumOk: null, checksumExpected: null, checksumActual: null, error: "체크섬 파일이 없습니다. 부분 파일을 지우지 않았습니다." };
  }
  const check = checksumMatches(bytes, checksumText);
  if (!check.ok) {
    return { path: partial, bytes: bytes.length, downloadedBytes: bytes.length + checksumDownloaded, durationMs: Date.now() - started, skippedDuplicate: false, checksumOk: false, checksumExpected: check.expected, checksumActual: check.actual, error: "체크섬이 맞지 않습니다. 부분 파일을 지우지 않았습니다." };
  }
  fs.renameSync(partial, finalPath);
  return { path: finalPath, bytes: bytes.length, downloadedBytes: bytes.length + checksumDownloaded, durationMs: Date.now() - started, skippedDuplicate: false, checksumOk: true, checksumExpected: check.expected, checksumActual: check.actual, error: null };
}

function scanZip(zipPath: string, id: "klines-1m" | "aggTrades", day: string, prefix: ResearchEvent[]): Promise<{ rows: number; invalidRows: number; firstTimestamp: number | null; lastTimestamp: number | null; error: string | null }> {
  return new Promise((resolve) => {
    const child = spawn("unzip", ["-p", zipPath]);
    let buffer = "";
    let rows = 0;
    let invalidRows = 0;
    let firstTimestamp: number | null = null;
    let lastTimestamp: number | null = null;
    const cursor = createIntegrityCursor();
    let failed = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (!line.trim()) continue;
        const scanned = scanLine(line, id, day, rows, prefix, cursor);
        rows += 1;
        if (scanned.invalid) invalidRows += 1;
        if (scanned.timestamp != null) {
          if (firstTimestamp == null) firstTimestamp = scanned.timestamp;
          lastTimestamp = scanned.timestamp;
        }
      }
    });
    child.on("error", (error) => {
      failed = error.message;
    });
    child.on("close", (code) => {
      if (buffer.trim()) {
        const scanned = scanLine(buffer.trim(), id, day, rows, prefix, cursor);
        rows += 1;
        if (scanned.invalid) invalidRows += 1;
      }
      resolve({
        rows,
        invalidRows,
        firstTimestamp,
        lastTimestamp,
        error: failed || (code === 0 ? null : `unzip exit ${code}`),
      });
    });
  });
}

function scanLine(line: string, id: "klines-1m" | "aggTrades", day: string, index: number, prefix: ResearchEvent[], cursor: ReturnType<typeof createIntegrityCursor>): { invalid: boolean; timestamp: number | null } {
  if (id === "klines-1m") {
    const parsed = parseKlineCsv(line);
    const event: ResearchEvent = {
      schemaVersion: RESEARCH_SCHEMA_VERSION,
      dataset: "historical-official",
      symbol: "BTCUSDT",
      stream: "historical-kline",
      exchangeTimestamp: parsed.exchangeTimestamp,
      timestampUnit: parsed.timestampUnit,
      receivedTimestamp: null,
      ingestSequence: index + 1,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify({ datasetDay: day, csv: parsed.raw, candle: parsed.candle }),
      issues: parsed.issues,
    };
    const extra = cursor.observe(event);
    event.issues.push(...extra);
    if (parsed.candle && prefix.length < 40) prefix.push(event);
    return { invalid: event.issues.length > 0, timestamp: parsed.exchangeTimestamp };
  }
  const parsed = parseAggTradeCsv(line);
  const event: ResearchEvent = {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: "historical-official",
    symbol: "BTCUSDT",
    stream: "historical-aggTrade",
    exchangeTimestamp: parsed.exchangeTimestamp,
    timestampUnit: parsed.timestampUnit,
    receivedTimestamp: null,
    ingestSequence: index + 1,
    exchangeUpdateId: null,
    tradeId: parsed.tradeId,
    rawPayload: parsed.raw,
    issues: parsed.issues,
  };
  const extra = cursor.observe(event);
  return { invalid: extra.length + parsed.issues.length > 0, timestamp: parsed.exchangeTimestamp };
}
