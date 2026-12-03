/* Opt-in, payload-free HTTP server telemetry for isolated Playwright runs. */
const fs = require("node:fs");
const http = require("node:http");

const outputFile = process.env.REXTORA_E2E_TRANSPORT_TRACE_FILE;
if (outputFile) {
  fs.mkdirSync(require("node:path").dirname(outputFile), { recursive: true });
  const originalEmit = http.Server.prototype.emit;
  const socketIds = new WeakMap();
  let nextSocketId = 0;
  let nextRequestId = 0;

  const record = (entry) => {
    try {
      fs.appendFileSync(outputFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch {
      // Diagnostics must never affect the test server's request handling.
    }
  };

  const safeRoute = (url) => String(url || "")
    .split("?", 1)[0]
    .split("/")
    .map((segment) => (/^[a-f\d-]{24,}$/i.test(segment) || /^\d+$/.test(segment) ? ":id" : segment))
    .join("/");

  http.Server.prototype.emit = function emitWithTransportTelemetry(event, ...args) {
    if (event === "request") {
      const [request, response] = args;
      const startedAt = process.hrtime.bigint();
      const requestId = ++nextRequestId;
      const requestSocket = request.socket;
      const socketId = requestSocket ? (socketIds.get(requestSocket) ?? null) : null;
      const remotePort = requestSocket?.remotePort ?? null;
      const route = safeRoute(request.url);
      record({
        event: "request_started",
        requestId,
        socketId,
        remotePort,
        method: request.method,
        route,
      });
      response.once("finish", () => {
        record({
          event: "response_finished",
          requestId,
          socketId,
          remotePort,
          method: request.method,
          route,
          statusCode: response.statusCode,
          elapsedMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
        });
      });
      response.once("close", () => {
        if (!response.writableFinished) {
          record({
            event: "response_closed_before_finish",
            requestId,
            socketId,
            remotePort,
            method: request.method,
            route,
            statusCode: response.statusCode,
            elapsedMs: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
          });
        }
      });
    } else if (event === "clientError") {
      const [error, socket] = args;
      record({
        event: "client_error",
        socketId: socketIds.get(socket) ?? null,
        remotePort: socket?.remotePort ?? null,
        code: error && error.code ? error.code : "unknown",
      });
    } else if (event === "connection") {
      const [socket] = args;
      const socketId = ++nextSocketId;
      socketIds.set(socket, socketId);
      record({ event: "connection_opened", socketId, remotePort: socket.remotePort ?? null });
      socket.once("error", (error) => {
        record({
          event: "socket_error",
          socketId,
          remotePort: socket.remotePort ?? null,
          code: error && error.code ? error.code : "unknown",
        });
      });
      socket.once("close", (hadError) => {
        record({ event: "connection_closed", socketId, remotePort: socket.remotePort ?? null, hadError });
      });
    }
    return originalEmit.call(this, event, ...args);
  };
}
