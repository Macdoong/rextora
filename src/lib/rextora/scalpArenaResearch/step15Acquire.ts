import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha256Hex, checksumMatches } from "./checksum";
import { diskFreeBytes } from "./historicalImport";
import {
  STEP15_DEVELOPMENT_DATES,
  STEP15_HOLDOUT_DATES,
  STEP15_MAX_DOWNLOAD_BYTES,
  STEP15_MIN_FREE_BYTES,
  STEP15_SAMPLE_DATES,
  STEP15_SYMBOLS,
  STEP15_VALIDATION_DATES,
  developmentFiles,
  fundingPlan,
  monthOf,
  tradesCrossCheckPlan,
  type Step15FilePlan,
} from "./step15Dataset";

export interface RemoteProbe {
  url: string;
  status: number;
  bytes: number | null;
}

function curlHeaders(url: string, range: boolean): Promise<string> {
  const args = range
    ? ["-s", "-D", "-", "-o", "/dev/null", "--max-time", "25", "-r", "0-0", url]
    : ["-sI", "-L", "--max-time", "25", url];
  return new Promise((resolve, reject) => {
    execFile("curl", args, { timeout: 30_000 }, (error, stdout) => {
      if (error && !stdout) reject(error);
      else resolve(stdout);
    });
  });
}

export async function remoteSize(url: string): Promise<RemoteProbe> {
  const range = url.includes("datasets.tardis.dev");
  const headers = await curlHeaders(url, range);
  const statuses = [...headers.matchAll(/HTTP\/\d(?:\.\d)?\s+(\d+)/g)];
  const status = Number(statuses.at(-1)?.[1] ?? 0);
  const ranges = [...headers.matchAll(/content-range:\s*bytes\s+\d+-\d+\/(\d+)/gi)];
  const lengths = [...headers.matchAll(/content-length:\s*(\d+)/gi)];
  const ranged = Number(ranges.at(-1)?.[1]);
  const length = Number(lengths.at(-1)?.[1]);
  const bytes = Number.isFinite(ranged) ? ranged : Number.isFinite(length) ? length : null;
  return { url, status, bytes: status === 200 || status === 206 ? bytes : null };
}

async function downloadOnce(url: string, dest: string, cap: { left: number }): Promise<{ bytes: number; sha256: string; downloaded: number; reused: boolean }> {
  const sidecar = `${dest}.sha256`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;
  let existing = 0;
  if (fs.existsSync(partial)) existing = fs.statSync(partial).size;
  const headers: Record<string, string> = {};
  if (existing > 0) headers.Range = `bytes=${existing}-`;
  const response = await fetch(url, { headers });
  if (response.status === 416 && existing > 0) {
    const body = fs.readFileSync(partial);
    const sha256 = sha256Hex(body);
    fs.renameSync(partial, dest);
    fs.writeFileSync(sidecar, `${sha256}\n`);
    return { bytes: body.length, sha256, downloaded: 0, reused: false };
  }
  if (response.status === 429) {
    const text = await response.text();
    if (text.includes("data transfer limit")) throw new Error(`TARDIS_TRANSFER_LIMIT ${text}`);
    throw new Error(`${url} HTTP 429`);
  }
  if (!(response.status === 200 || response.status === 206) || !response.body) {
    throw new Error(`${url} HTTP ${response.status}`);
  }
  if (response.status === 200) existing = 0;
  const claimed = Number(response.headers.get("content-length"));
  if (Number.isFinite(claimed) && claimed > cap.left) throw new Error(`필요 크기 ${claimed}바이트가 남은 한도를 넘습니다.`);
  const hash = crypto.createHash("sha256");
  if (existing > 0 && response.status === 206) hash.update(fs.readFileSync(partial));
  const out = fs.createWriteStream(partial, { flags: response.status === 206 ? "a" : "w" });
  let aborted = false;
  let streamError: Error | null = null;
  out.on("error", (error: Error) => {
    if (!aborted) streamError = error;
  });
  let received = 0;
  try {
    for await (const chunk of response.body) {
      if (streamError) throw streamError;
      const buffer = Buffer.from(chunk);
      received += buffer.length;
      if (received > cap.left) throw new Error("다운로드가 8GiB 한도를 넘습니다.");
      hash.update(buffer);
      if (!out.write(buffer)) await new Promise<void>((resolve) => out.once("drain", resolve));
    }
    await new Promise<void>((resolve, reject) => {
      out.on("error", reject);
      out.end(resolve);
    });
  } catch (error) {
    aborted = true;
    await new Promise<void>((resolve) => {
      if (out.closed) resolve();
      else out.once("close", () => resolve());
      out.destroy();
    });
    throw error;
  }
  const sha256 = hash.digest("hex");
  fs.renameSync(partial, dest);
  fs.writeFileSync(sidecar, `${sha256}\n`);
  cap.left -= received;
  return { bytes: existing + received, sha256, downloaded: received, reused: false };
}

export async function downloadFile(url: string, dest: string, cap: { left: number }): Promise<{ bytes: number; sha256: string; downloaded: number; reused: boolean }> {
  const sidecar = `${dest}.sha256`;
  if (fs.existsSync(dest) && fs.existsSync(sidecar)) {
    const body = fs.readFileSync(dest);
    const actual = sha256Hex(body);
    if (actual === fs.readFileSync(sidecar, "utf8").trim()) {
      return { bytes: body.length, sha256: actual, downloaded: 0, reused: true };
    }
  }
  let lastError: Error | null = null;
  const attempts = url.includes("datasets.tardis.dev") ? 12 : 8;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await downloadOnce(url, dest, cap);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (lastError.message.includes("TARDIS_TRANSFER_LIMIT")) throw lastError;
      const transient = /terminated|ECONNRESET|ETIMEDOUT|UND_ERR|socket|other side closed|HTTP 429|HTTP 500|HTTP 502|HTTP 503|HTTP 504/i.test(`${lastError.message} ${lastError.cause ?? ""}`);
      if (!transient || attempt === attempts) throw lastError;
      const wait = lastError.message.includes("HTTP 429") ? 90_000 : 1000 * 2 ** (attempt - 1);
      console.error(`다시 받음 ${attempt} ${wait}ms ${url} ${lastError.message}`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError ?? new Error(url);
}

export function verifyOfficialChecksum(filePath: string): { ok: boolean | null; expected: string | null; actual: string } {
  const actual = sha256Hex(fs.readFileSync(filePath));
  const checksumPath = `${filePath}.CHECKSUM`;
  if (!fs.existsSync(checksumPath)) return { ok: null, expected: null, actual };
  const check = checksumMatches(fs.readFileSync(filePath), fs.readFileSync(checksumPath, "utf8"));
  return check;
}

export interface PlannedProbe extends Step15FilePlan {
  segment: string;
  status: number | null;
  bytes: number | null;
}

export async function probeStep15Universe(): Promise<{ files: PlannedProbe[]; developmentBytes: number; freeBytes: number | null }> {
  const files: PlannedProbe[] = [];
  const jobs: Array<{ plan: Step15FilePlan; segment: string }> = [];
  for (const day of STEP15_SAMPLE_DATES) {
    const segment = (STEP15_DEVELOPMENT_DATES as readonly string[]).includes(day)
      ? "development"
      : (STEP15_VALIDATION_DATES as readonly string[]).includes(day)
        ? "validation"
        : (STEP15_HOLDOUT_DATES as readonly string[]).includes(day)
          ? "holdout"
          : "quarantine";
    for (const symbol of STEP15_SYMBOLS) {
      for (const plan of developmentFiles(symbol, day)) jobs.push({ plan, segment });
    }
  }
  for (const symbol of STEP15_SYMBOLS) {
    for (const day of STEP15_DEVELOPMENT_DATES) {
      jobs.push({ plan: fundingPlan(symbol, monthOf(day)), segment: "development" });
    }
  }
  jobs.push({ plan: tradesCrossCheckPlan(), segment: "engineering" });
  const unique = new Map<string, { plan: Step15FilePlan; segment: string }>();
  for (const job of jobs) unique.set(job.plan.url, job);
  const queue = [...unique.values()];
  const worker = async () => {
    for (;;) {
      const job = queue.shift();
      if (!job) return;
      let saved: PlannedProbe | null = null;
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        try {
          const probed = await remoteSize(job.plan.url);
          saved = { ...job.plan, segment: job.segment, status: probed.status, bytes: probed.bytes };
          if (probed.bytes != null || probed.status === 404) break;
          console.error(`크기 확인 재시도 ${attempt} ${probed.status} ${job.plan.url}`);
          await new Promise((resolve) => setTimeout(resolve, probed.status === 429 ? 15_000 : 2_000 * attempt));
        } catch (error) {
          saved = { ...job.plan, segment: job.segment, status: null, bytes: null };
          console.error(`크기 확인 실패 ${attempt} ${job.plan.url} ${error instanceof Error ? error.message : ""}`);
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }
      if (saved) files.push(saved);
    }
  };
  await Promise.all(Array.from({ length: 2 }, () => worker()));
  const developmentBytes = files
    .filter((file) => file.segment === "development")
    .reduce((sum, file) => sum + (file.bytes ?? 0), 0);
  return { files, developmentBytes, freeBytes: diskFreeBytes(process.cwd()) };
}

export function assertDownloadBudget(developmentBytes: number, freeBytes: number | null): void {
  if (freeBytes != null && freeBytes < STEP15_MIN_FREE_BYTES) throw new Error("디스크 여유가 20GiB보다 작습니다.");
  if (developmentBytes > STEP15_MAX_DOWNLOAD_BYTES) {
    throw new Error(`개발 데이터 ${developmentBytes}바이트가 8GiB 한도보다 큽니다. 범위를 줄이지 않고 멈췄습니다.`);
  }
}
