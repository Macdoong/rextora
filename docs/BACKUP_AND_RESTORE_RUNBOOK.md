# Rextora Backup and Restore Runbook

- Last updated: `2026-12-25` (`RELEASE-01-M-4`)
- Production service: Render `srv-dalbes7f3r2c738llrig` (`https://rextora.com`)
- Production persistent disk: `/opt/render/project/src/data/rextora` (`1GB`)
- Production restore test status: **`PRODUCTION_RESTORE_TEST=NOT_EXECUTED`**

> **Important:** Documented recovery procedures are NOT equivalent to a tested production restore. Never run a restore against live production data without explicit CEO authorization.

## 1. Verified Pre-Deployment Backup Baseline
- File: `data/rextora/backup-predeploy-2f830f7-20261225.tgz`
- Created: `2026-12-25T12:52Z`
- Size: `4.9M`
- SHA-256: `6b72227545f238973ceb628ee50abc993af980fa50189291a93454b1f2ee30f3`
- Scope: strategies, research history, backtests (including `bt_my2r9aq5_a086ca`), AI Desk conversations, Paper sessions, settings, auth stores.
- Previous backup preserved alongside it: `data/rextora/backup-predeploy-c39aa92-20261225.tgz` (`4.6M`, SHA-256 `3a3b598e01a224078a85d6a5711f7699219f3cc1fb47f993a9a7e6e8f23aab8`).

## 2. Persistent Storage Layout
Configured via `src/lib/rextora/storage/runtimePaths.ts` (overridable in isolated environments via `isolationGuard.ts`):
- `strategies/` — saved strategy definitions and `index.json`
- `strategy-search/` — search `jobs/`, `trials/`, `index.json`, projections, configs
- `backtests/` — saved backtest results, chart evidence sidecars, and `index.json`
- `paper-sessions/` — Paper session records, monitoring alerts, outbox
- `agent/` — AI Desk sessions, events, tasks, plans, approval receipts
- Root JSON stores: `settings.json`, `trades.json`, `orders.json`, `positions.json`, `alerts.json`, `auth-users.json`, `auth-sessions.json`

## 3. Consistency Requirements
- Verify zero active mutating jobs before taking a pre-deployment archive (`ACTIVE_PAPER_SESSIONS=0`, `ACTIVE_ARENA_SESSIONS=0`, no running search or backtest job).
- Never overwrite or delete an existing backup archive; always write to a new timestamped filename.
- For isolated verification/drills, use `src/lib/rextora/storage/isolatedBackupRestore.ts` (`createIsolatedBackup` / `restoreIsolatedBackup`), which enforces `assertIsolatedPathSafe` and verifies per-file SHA-256 manifests (`backup-manifest.json`).

## 4. Storage Capacity Prerequisites
- Persistent disk capacity: `1GB`.
- Confirm free disk space exceeds at least `2 ×` the uncompressed data size plus archive size before creating a new archive or staging a restoration directory.

## 5. Recovery Sequence (Requires Explicit CEO Authorization)
1. Confirm `REXTORA_LIVE_APPROVED=false`, `BINANCE_TESTNET=true`, `REXTORA_DEFAULT_MODE=PAPER`, and `REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS=1`.
2. Verify the target backup archive SHA-256 matches the recorded digest and inspect `tar -tzf <archive>` without extracting over live data.
3. Extract into a fresh staging directory first (never directly over the active `data/rextora` directory).
4. Verify presence and JSON validity of `strategies/index.json`, `strategy-search/index.json`, `backtests/index.json`, `settings.json`, and `auth-users.json` (plus stable IDs such as saved strategies and `bt_my2r9aq5_a086ca`).
5. Under an approved maintenance window only, swap or copy the verified staging contents into the target disk while preserving the pre-restore directory as a rollback snapshot.
6. Keep trading permissions disabled during post-restore checks.

## 6. Post-Restore Verification Checklist
- Check `/healthz` and `/login` return `HTTP 200`.
- Verify unauthenticated protected pages redirect (`307` -> `/login`) and protected APIs return `401`.
- Confirm stable strategy IDs, historical research record, saved backtest count and IDs, AI Desk history, and stopped Paper sessions.
- Confirm `LIVE_TRADING=DISABLED`, `REAL_ORDER_GATE=BLOCKED`, and `0` active Paper/Arena sessions.

## 7. Known Limitations
- `PRODUCTION_RESTORE_TEST=NOT_EXECUTED`: only isolated backup/restore utility contracts and archive listing/SHA-256 checks have been executed.
- Untracked local historical snapshots referenced by Group C tests are not part of the Git repository or Render runtime.
- Backup archives contain sensitive auth/user metadata; never publish or commit archives to Git or expose secrets in reports.
