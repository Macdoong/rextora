# REXTORA Menu 03 — V3.1 Commercial Product Design References

- **Design Scope:** Strategy Search V3.1 (`30%` Steps 1–5 visual/educational polish + `70%` Real-Time Quantitative Execution Terminal)
- **Internal Minimum Visual Baselines Preserved:**
  - Menu 01 Workspace V3 ([REXTORA_WORKSPACE_V3.html](file:///Users/macdoong/Documents/Rextora/design-review/workspace/REXTORA_WORKSPACE_V3.html))
  - Menu 02 AI Desk V2 ([REXTORA_AI_DESK_V2.html](file:///Users/macdoong/Documents/Rextora/design-review/ai-desk/REXTORA_AI_DESK_V2.html))

---

## Inspected Public Product Interfaces & Specific V3.1 Applications

| Product / Reference | Inspected URL & HTTP Status | Observed Design & Interaction Patterns | Concrete Application to V3.1 |
|---|---|---|---|
| **TradingView** | `https://www.tradingview.com/` & `/chart/` (`HTTP 200`) | High-precision `tabular-nums` alignment, crisp dark chart canvas without bright framing boxes, inline chart threshold guide lines, compact top-left legend overlay directly inside chart area | Directly informs the **Live Candidate Distribution Chart** inside the Execution Terminal (inline `|MDD|` threshold dashed boundary line, zero-return reference line, compact top legend without cluttered outer boxes). |
| **Linear** | `https://linear.app/` (`HTTP 200`) | Matte `#08090A / #121316` elevation steps, `1px` subtle alpha dividers, small crisp status indicator dots/icons with plain readable labels, restrained secondary destructive actions, zero rounded badge spam | Governs V3.1's **badge-free status presentation** and **Execution Toolbar** (neutral `일시정지`/`내보내기`, restrained outline `중지`, no yellow/red filled capsule pills). |
| **Stripe Dashboard** | `https://stripe.com/` (`HTTP 200`) | Transparent fee/cost breakdown rows, clean financial summary figures with clear primary vs secondary hierarchy, calm confirmation & error explanation patterns | Applied directly to **Step 4 Cost Decomposition Bar** (`비용 차감 전 → 수수료 + 슬리피지 → 순수익 → 1.5x 스트레스`), Step 5 summary clarity, and primary/operational execution metrics. |
| **Vercel Dashboard** | `https://vercel.com/` (`HTTP 200`) | Crisp `GeistSans`-style geometric clarity, real-time streaming build/activity timeline with timestamped event lines, subtle appearance transition on newly arrived log events, expandable raw technical details collapsed by default | Directly shapes V3.1's **Real-Time Research Activity Feed** (timestamped Korean events, `220ms` arrival transition on new items only, collapsed raw event codes, scroll-lock preservation + `최신 이벤트로 이동`). |
| **QuantConnect** | `https://www.quantconnect.com/` (`HTTP 200`) | Tabular counters separating active evaluation counts from operational resource metrics, multi-stage horizontal research lifecycle, drawdown & equity visualizations | Governs V3.1's **Primary Metrics vs Operational Strip** and **Quantitative Charts tab** (paired cumulative return & negative drawdown curves without truncated scales). |
| **MLflow** | `https://mlflow.org/` & `demo.mlflow.org` (`HTTP 200`) | Evaluation runs vs outcome distribution chart side-by-side (`chart-view` layout), matching dot colors between candidates and scatter points, honest stale/unknown count framing | Drives the integrated **62% Distribution Chart + 38% Live Activity Feed** composition right inside the Execution Terminal (no tab switch needed to watch ongoing research). |
| **Optuna** | `https://optuna.org/` (`HTTP 200`) | Ordered step progression clarity and clean single-underline sub-navigation tabs | Keeps V3.1's 5-step stepper & 4 analysis tabs scannable and calm. |
| **Bloomberg Terminal Principles** *(Principles only; private terminal unaccessed)* | Industry architectural conventions (no live Bloomberg terminal login available) | High signal-to-noise numerical hierarchy (`tabular-nums`), persistent active-state clarity without decorative glow/gaming particles, immediate comprehension of active job / current stage / elapsed & remaining budget | Applied conceptually to layout density and terminal immediacy without copying proprietary Bloomberg color palettes or claiming live terminal inspection. |
