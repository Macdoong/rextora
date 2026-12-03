# Backtest worker mode

The durable Backtest API keeps its backwards-compatible inline worker by default. A persistent Node deployment may opt into a separate same-host worker process:

1. Start the web process with `REXTORA_BACKTEST_EXECUTION_MODE=external_worker`.
2. Start the worker from the same built release with `npm run start:backtest-worker`.
3. Both processes must use the same persistent local data directories, strategy store configuration, and hostname. The worker script binds its private Next server to `127.0.0.1` (default port `3001`; override with `REXTORA_BACKTEST_WORKER_PORT`).

In external-worker mode, the web process persists and returns the owner-scoped job without launching the Backtest itself. The worker polls the durable job store and claims work through the existing process lease, cancellation boundary, immutable market-data snapshots, and canonical Backtest engines. Worker-only startup intentionally skips Strategy Search and Paper recovery.

Admission is bounded per owner by `REXTORA_BACKTEST_MAX_PENDING_PER_OWNER` (default `5`, valid range `1`–`100`). Pending includes queued, running, cancellation/finalization, and interrupted jobs. A repeated request with the same idempotency key still returns its existing job; a new request over the limit receives HTTP `429` with `OWNER_PENDING_LIMIT`. The limit is process configuration and applies consistently to web and worker deployments; configure it identically wherever the same store is used.

This mode is opt-in; deployments that do not configure it keep inline execution and bounded startup recovery. It is not a distributed queue. Cross-host filesystems, serverless/ephemeral filesystems, and multi-host process identity/locking are not supported or verified. Use one worker process on the same persistent host until a shared transactional queue/lease service is introduced and separately validated. If the worker is stopped, queued jobs remain persisted and resume when it returns; a running job is reconciled after its process is proven gone.
