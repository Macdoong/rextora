/*
 * Playwright's Node-side APIRequestContext shares a keep-alive agent across
 * tests. The isolated Next E2E server closes idle sockets after five seconds;
 * a later direct API call can race with that close and fail before the server
 * parses it. Keep pooling enabled everywhere except this local test origin.
 * Chromium's own networking and all production code are unaffected.
 */
const http = require("node:http");

const agentPrototype = http.Agent.prototype;
const guardKey = Symbol.for("rextora.e2e.localApiKeepAliveGuardInstalled");

if (!agentPrototype[guardKey]) {
  const keepSocketAlive = agentPrototype.keepSocketAlive;
  Object.defineProperty(agentPrototype, guardKey, { value: true });
  agentPrototype.keepSocketAlive = function keepSocketAliveForNonLocalApi(socket) {
    if (socket.remotePort === 3100 && socket.remoteAddress === "127.0.0.1") {
      return false;
    }
    return keepSocketAlive.call(this, socket);
  };
}
