/* Test-only filesystem instrumentation for isolated Results API requests. */
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { AsyncLocalStorage } = require("node:async_hooks");

const dataRoot = process.env.REXTORA_DATA_DIR ? path.resolve(process.env.REXTORA_DATA_DIR) : "";
const output = process.env.REXTORA_PHASE07IB_TELEMETRY_FILE;
if (!dataRoot || !output) throw new Error("PHASE 07-I-B telemetry requires isolated data and output paths");
const asyncScope = new AsyncLocalStorage();
const fdPaths = new Map();
const original = {};

function resolvePath(value) {
  if (typeof value === "string") return path.resolve(value);
  if (Buffer.isBuffer(value)) return path.resolve(value.toString());
  if (value instanceof URL && value.protocol === "file:") return path.resolve(value.pathname);
  return "";
}
function inStore(value) {
  const resolved = resolvePath(value);
  return resolved === dataRoot || resolved.startsWith(`${dataRoot}${path.sep}`) ? resolved : "";
}
function change(ctx, name, amount = 1) {
  if (ctx) ctx[name] = (ctx[name] || 0) + amount;
}
function basenameKind(filePath) {
  if (filePath.endsWith(`${path.sep}strategy-search${path.sep}index.json`)) return "search-index";
  if (filePath.endsWith(`${path.sep}strategies${path.sep}index.json`)) return "strategy-index";
  if (filePath.endsWith(`${path.sep}strategy-search${path.sep}.storage-summary-cache.json`)) return "storage-cache";
  if (filePath.includes(`${path.sep}strategies${path.sep}`) && filePath.endsWith(".json")) return "strategy-file";
  if (filePath.includes(`${path.sep}strategy-search${path.sep}jobs${path.sep}`) && filePath.endsWith(".results-projection.json")) return "results-projection-file";
  if (filePath.includes(`${path.sep}strategy-search${path.sep}jobs${path.sep}`) && filePath.endsWith(".json")) return filePath.endsWith(".archive.json") ? "archive-file" : "job-file";
  if (filePath.includes(`${path.sep}strategy-search${path.sep}trials${path.sep}`) && filePath.endsWith(".json")) return "trial-file";
  return "other";
}
function hostnameFrom(target, options) {
  try {
    if (typeof target === "string" || target instanceof URL) return new URL(String(target), "http://127.0.0.1").hostname;
    if (target && typeof target === "object") return String(target.hostname || target.host || "127.0.0.1").replace(/:\d+$/, "");
    if (options && typeof options === "object") return String(options.hostname || options.host || "127.0.0.1").replace(/:\d+$/, "");
  } catch { /* fail closed below */ }
  return "";
}
function isLocalHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}
function noteRead(ctx, filePath, bytes, viaReadFile = false) {
  if (!ctx || !filePath) return;
  const kind = basenameKind(filePath);
  if (kind === "search-index" || kind === "strategy-index") {
    change(ctx, "indexBytesRead", bytes);
    if (!viaReadFile) change(ctx, "indexReadOperationCount");
    else change(ctx, "indexFullReadCount");
    ctx.indexFilesRead = ctx.indexFilesRead || {};
    ctx.indexFilesRead[filePath] = (ctx.indexFilesRead[filePath] || 0) + bytes;
  } else if (kind === "storage-cache") {
    change(ctx, "storageCacheBytesRead", bytes);
    change(ctx, "storageCacheReadOperationCount");
  } else if (kind === "strategy-file") {
    change(ctx, "strategyFileReadCount");
    change(ctx, "strategyBytesRead", bytes);
    change(ctx, "strategyReadOperationCount");
  } else if (kind === "job-file") {
    change(ctx, "jobFileReadCount");
    change(ctx, "jobBytesRead", bytes);
    change(ctx, "jobReadOperationCount");
  } else if (kind === "archive-file") {
    change(ctx, "archiveFileReadCount");
    change(ctx, "archiveBytesRead", bytes);
    change(ctx, "archiveReadOperationCount");
  } else if (kind === "trial-file") {
    change(ctx, "trialFileReadCount");
    change(ctx, "trialBytesRead", bytes);
    change(ctx, "trialReadOperationCount");
  } else if (kind === "results-projection-file") {
    change(ctx, "resultsProjectionBytesRead", bytes);
    change(ctx, "resultsProjectionReadOperationCount");
  }
}

original.openSync = fs.openSync;
fs.openSync = function (filePath, ...args) {
  const fd = original.openSync.call(this, filePath, ...args);
  const trackedPath = inStore(filePath);
  if (trackedPath) {
    fdPaths.set(fd, trackedPath);
    if (basenameKind(trackedPath) === "results-projection-file") {
      change(asyncScope.getStore(), "resultsProjectionFileReadCount");
    }
  }
  return fd;
};
original.closeSync = fs.closeSync;
fs.closeSync = function (fd) {
  fdPaths.delete(fd);
  return original.closeSync.call(this, fd);
};
original.readSync = fs.readSync;
fs.readSync = function (fd, buffer, offset, length, position) {
  const bytes = original.readSync.call(this, fd, buffer, offset, length, position);
  noteRead(asyncScope.getStore(), fdPaths.get(fd), bytes);
  return bytes;
};
original.readFileSync = fs.readFileSync;
fs.readFileSync = function (fileOrFd, ...args) {
  const value = original.readFileSync.call(this, fileOrFd, ...args);
  const filePath = typeof fileOrFd === "number" ? fdPaths.get(fileOrFd) : inStore(fileOrFd);
  if (filePath) noteRead(asyncScope.getStore(), filePath, Buffer.isBuffer(value) ? value.byteLength : Buffer.byteLength(value), true);
  return value;
};
original.readdirSync = fs.readdirSync;
fs.readdirSync = function (directory, ...args) {
  const values = original.readdirSync.call(this, directory, ...args);
  const trackedPath = inStore(directory);
  const ctx = asyncScope.getStore();
  if (trackedPath && ctx) {
    change(ctx, "directoryEnumerationCount");
    change(ctx, "directoryEntriesInspected", values.length);
    if (trackedPath.includes(`${path.sep}trials`)) change(ctx, "trialFileEnumerationCount");
  }
  return values;
};

for (const client of [http, https]) {
  const originalRequest = client.request;
  const originalGet = client.get;
  client.request = function (target, options, callback) {
    const hostname = hostnameFrom(target, options);
    if (!isLocalHostname(hostname)) {
      const ctx = asyncScope.getStore();
      change(ctx, "externalNetworkCallCount");
      if (/binance|coinbase|kraken|bybit|okx/i.test(hostname)) change(ctx, "exchangeCallCount");
      throw new Error(`Blocked outbound network request to ${hostname || "unknown host"}`);
    }
    return originalRequest.call(this, target, options, callback);
  };
  client.get = function (target, options, callback) {
    const request = client.request(target, options, callback);
    request.end();
    return request;
  };
  client.get._phase07ibOriginal = originalGet;
}

if (typeof globalThis.fetch === "function") {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = function (input, init) {
    const target = input instanceof Request ? input.url : String(input);
    const hostname = hostnameFrom(target);
    if (!isLocalHostname(hostname)) {
      const ctx = asyncScope.getStore();
      change(ctx, "externalNetworkCallCount");
      if (/binance|coinbase|kraken|bybit|okx/i.test(hostname)) change(ctx, "exchangeCallCount");
      return Promise.reject(new Error(`Blocked outbound fetch to ${hostname || "unknown host"}`));
    }
    return originalFetch(input, init);
  };
}

for (const name of ["writeFileSync", "appendFileSync", "mkdirSync", "renameSync", "copyFileSync", "linkSync", "symlinkSync", "truncateSync", "rmSync", "rmdirSync", "unlinkSync"]) {
  original[name] = fs[name];
  fs[name] = function (filePath, ...args) {
    const ctx = asyncScope.getStore();
    const tracked = inStore(filePath);
    if (tracked && ctx) {
      if (["unlinkSync", "rmSync", "rmdirSync"].includes(name)) change(ctx, "filesystemDeleteCount");
      else change(ctx, "filesystemWriteCount");
    }
    return original[name].call(this, filePath, ...args);
  };
}
original.writeSync = fs.writeSync;
fs.writeSync = function (fd, ...args) {
  const ctx = asyncScope.getStore();
  if (fdPaths.has(fd) && ctx) change(ctx, "filesystemWriteCount");
  return original.writeSync.call(this, fd, ...args);
};

const originalEmit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event !== "request" || !args[0] || !args[1] || !String(args[0].url || "").startsWith("/api/rextora/")) {
    return originalEmit.call(this, event, ...args);
  }
  const request = args[0];
  const response = args[1];
  const context = {
    method: request.method || "UNKNOWN",
    path: request.url || "",
    indexBytesRead: 0,
    indexReadOperationCount: 0,
    indexFullReadCount: 0,
    storageCacheBytesRead: 0,
    storageCacheReadOperationCount: 0,
    strategyFileReadCount: 0,
    strategyBytesRead: 0,
    strategyReadOperationCount: 0,
    jobFileReadCount: 0,
    jobBytesRead: 0,
    jobReadOperationCount: 0,
    archiveFileReadCount: 0,
    archiveBytesRead: 0,
    archiveReadOperationCount: 0,
    trialFileReadCount: 0,
    trialBytesRead: 0,
    trialReadOperationCount: 0,
    directoryEnumerationCount: 0,
    directoryEntriesInspected: 0,
    trialFileEnumerationCount: 0,
    resultsProjectionBytesRead: 0,
    resultsProjectionReadOperationCount: 0,
    resultsProjectionFileReadCount: 0,
    filesystemWriteCount: 0,
    filesystemDeleteCount: 0,
    indexFilesRead: {},
  };
  response.once("finish", () => {
    context.status = response.statusCode;
    context.storageAggregateEndpointRequestCount = context.path.includes("/storage-summary") && !context.path.includes("readOnlyPage=1") ? 1 : 0;
    original.appendFileSync.call(fs, output, `${JSON.stringify(context)}\n`, { encoding: "utf8", mode: 0o600 });
  });
  return asyncScope.run(context, () => originalEmit.call(this, event, ...args));
};
