# REXTORA Menu 03 — V3.1 Visual & Event-Driven Motion Specification

## 1. Timing & Easing Tokens (Section 19 Targets)
- **Primary Curve:** `--ease: cubic-bezier(0.22, 1, 0.36, 1)` (refined deceleration, zero spring overshoot).
- **Button & Selection Feedback:** `150ms` (`120–180ms` target) — subtle border/surface shift + crisp check fade on Step 1/2/3 choices.
- **Step Transitions:** `210ms` (`180–260ms` target) — gentle opacity + `4px` Y-settle (`builder-plane`).
- **Drawer Transitions:** `250ms` (`220–300ms` target) — smooth `width` slide-over for `탐색 이력` / `근거 · 저장소`.
- **Chart Data & Range Transitions:** `320ms` (`250–450ms` target) — smooth historical timeline range highlight slide (`left/width`) and cumulative return/drawdown draw transitions.
- **New Candidate Event Emphasis:** `720ms` (`500–900ms` target) — single-shot restrained expanding halo ring on newly added candidate dot ONLY (zero repeat animation on historical points).
- **Research Core Ambient Motion:** `8s` / `5s` slow orbital sweep ONLY when `status === "running"` (`backtesting` / `validating`); stops/settles cleanly in `paused`, `completed`, `no_recommendation`, `cancelled`, `failed`, and `interrupted`.

---

## 2. State-Dependent Research Core Matrix (Section 10)
| Lifecycle State (`StrategySearchJobStatus` + UI context) | Core Outer Ring Motion | Core Center Crystal | Pipeline Track Motion |
|---|---|---|---|
| `draft` / `ready` / `preparing` (`승인·준비`) | Static faint ring | Calm outline | Static `0%` |
| `queued` (`대기열`) | Gentle static wait ring | Sky accent | Stage 1→2 dashed flow (`1.8s`) |
| `running` — `후보 탐색` | `8s` slow continuous orbit + faint pulse | Mint `#1cd898` | Active segment Stage 2→3 only (`flowMove`) |
| `running` — `정규 백테스트` | `6.5s` orbit | Sky `#78a9ff` | Active segment Stage 3→4 only |
| `running` — `재무 · 강건성` | `5s` precision orbit | Mint `#1cd898` | Active segment Stage 4→5 only |
| `paused` | **Stops immediately (`paused`)** | Warm amber `#e9b456` | Settled solid amber up to checkpoint |
| `completed` / `NO_RECOMMENDATION` | **Brief `350ms` settle then static** | Crisp solid check/core | Full solid settled mint track |
| `cancelled` | **Stops immediately** | Muted slate `#98a2b3` | Settled slate partial track |
| `failed` | **Stops immediately** | Crimson `#eb6674` | Settled danger red up to failed stage |
| `interrupted` (`recovery`) | **Stops immediately** | Warm amber `#e9b456` | Settled amber up to interrupted stage |

---

## 3. Event-Driven Chart & Metric Synchronization Rules (Sections 13–15, 20)
1. **Single Authoritative State:** Deterministic `REPLAY_EVENTS` dispatches one immutable event at a time (or batched RAF/timer in auto-replay) that atomically updates: `evaluated`, `gatePassed` or `rejected`, scatter `candidates` / `rejectedPoints`, `activeStage`, `events` timeline, and worker status.
2. **Zero Existing Point Re-Animation:** Scatter SVG nodes track `renderedPointIds`; only points with `isNew === true` receive the single `720ms` arrival class.
3. **Preserved Chart Scales & Selection:** Axis ranges remain anchored (`|MDD| 0%..40%`, `Return -20%..+30%`) across event arrivals so existing points never jump vertically/horizontally when a new point lands.
4. **Scroll-Lock Protection on Activity Feed:** Before prepending a new event row, inspect `feedEl.scrollTop`: if `feedEl.scrollTop > 18`, preserve exact reading scroll position and reveal `[최신 이벤트로 이동]` pill instead of yanking the viewport.
5. **Reduced Motion (`prefers-reduced-motion: reduce`):** Disables all orbital rotation, pipeline `track-flow`, indeterminate slider animation, and candidate ripple transitions immediately.
