# REXTORA AI Desk V2 — Complete 52-Function Coverage Matrix

**Menu:** Menu 02 — AI Desk (`/ai-desk`)  
**Prototype:** `design-review/ai-desk/REXTORA_AI_DESK_V2.html`  
**Audit Reconciliation:** Preserves all **52** inventoried functions from `AI_DESK_FUNCTION_INVENTORY.md` (`Verified working: 29`, `Partially working: 11`, `Broken: 0`, `Unverified: 7`, `Externally blocked: 5`).

---

## Summary Counts

| Dimension | Count | Notes |
|---|---|---|
| Total Inventoried Functions | **52** | `AD-01` .. `AD-52` |
| V2 Prototype Coverage | **52 / 52 (100%)** | Zero omitted functions |
| Production Verified Working | **29** | Exercised cleanly in isolated `/ai-desk` browser audit |
| Production Partially Working | **11** | Logical contract exists, visual/clipping/mobile-fold issues verified in live `/ai-desk` |
| Production Unverified | **7** | Edge/failure/completed report paths verified by source inspection only |
| Production Externally Blocked | **5** | Requires external AI keys or real/Paper engine run (`PAID_AI_CALL_COUNT=0`) |

---

## Full Reconciliation Matrix (`AD-01` – `AD-52`)

| ID | Production Behavior | Prod Status | V1 Representation | V2 Representation | V2 Interaction Verification | Future Prod Integration Requirement | Blocker | Evidence Path |
|---|---|---|---|---|---|---|---|---|
| **AD-01** | `AI Desk` H1 + `승인 후 실행` | Verified working | 26px H1 + small badge | 26px H1 + `34px` synced AI Core badge + `승인 후 실행` | Scenario switch sync checked | Update header bar & sync orb | None | `verification-v2/01-empty-session.png` |
| **AD-02** | 공급자 선택 (`OpenAI`/`Gemini`/`로컬 폴백`) | Verified working | Compact dark select group | Context-synced model group + composer header echo | Tested OpenAI/Gemini/Fallback | Restyle `AgentModelSelector` | None | `REXTORA_AI_DESK_V2.html` |
| **AD-03** | 모델 선택 + 수명주기 경고 | Externally blocked | Styled dropdown + warning pill | V2 select + 13px deprecation banner | Verified deprecation model switch | Keep external keys optional | External API keys | `AI_DESK_V2_VERIFICATION_REPORT.json` |
| **AD-04** | `대화 기록` / `닫기` 토글 | Partially working | Collapsible left drawer | Preserved collapsible drawer (`320px`) + filter | Tested toggle & scenario load | Default `historyOpen` false on initial mount | Live drawer open by default | `verification-v2/12-history.png` |
| **AD-05** | `이어서` 재개 버튼 | Verified working | Header button (icon+text) | Preserved header button synced with active thread | Tested click -> submit | Keep label visible on mobile | None | `REXTORA_AI_DESK_V2.html` |
| **AD-06** | `새 대화` 시작 | Partially working | Header reset CTA | Preserved reset -> clean `empty` V2 state | Tested click -> resets to 124px Hero | Keep mobile label + reset confirmation | Live mobile icon-only | `verification-v2/01-empty-session.png` |
| **AD-07** | AI Desk 안전 고지 푸터 | Verified working | `13px` footer text | High-contrast `13px` composer footer anchor | Contrast verified `>8:1` | Preserve static disclaimer | None | `verification-v2/01-empty-session.png` |
| **AD-08** | `저장된 대화` 목록 & 활성 전환 | Verified working | Hairline session items | Refined list + `[과거 기록]` separation | Tested click session switch | Migrate card border list to hairline | None | `verification-v2/12-history.png` |
| **AD-09** | 대화 전환 오류 및 복구 | Unverified | Error alert in drawer | Alert banner + `다시 시도` recovery flow | Tested retry recovery flow | Wire existing `sessionSwitchError` | None triggered in clean E2E | `verification-v2/11-error-recovery.png` |
| **AD-10** | `이전 대화 더 불러오기` | Unverified | Footer link in drawer | Bottom hairline link in drawer | Click feedback verified | Keep `loadMoreSessions` cursor | Multi-page fixture needed | `REXTORA_AI_DESK_V2.html` |
| **AD-11** | `최근 탐색` 이력 목록 | Verified working | Tabbed search job list | Tagged `[과거 완료 기록]` avoiding active state confusion | Tab switch + click verified | Keep `listStrategySearchJobs` | None | `verification-v2/12-history.png` |
| **AD-12** | 최근 탐색 `새로고침` · 더 보기 | Verified working | Inline drawer action | Drawer footer `새로고침` | Click refresh verified | Preserve API polling trigger | None | `REXTORA_AI_DESK_V2.html` |
| **AD-13** | 선택한 탐색의 저장 보고서 (`AgentResearchJobReport`) | Unverified | Loads report scenario | Explicitly labeled historical switch + inspector sync | Tested opening historical job | Render wide report instead of narrow drawer | No seeded job in empty E2E | `verification-v2/08-completed-report.png` |
| **AD-14** | `이 탐색의 대화 열기` / 찾기 | Unverified | Action via history select | Preserved job->session binding | Verified selection -> state update | Bind `matchedResearchSession` | No seeded job in empty E2E | `REXTORA_AI_DESK_V2.html` |
| **AD-15** | 상단 미션 노드 스트립 (`desk-mission-nodes`) | Partially working | 4-step strip | **6-stage deduplicated lifecycle strip** + unified `symbolTf` & `researchTitleKo` | Verified exact match w/ header | Deduplicate `researchTimeline.nodes` | Live duplicate label bug | `verification-v2/05-research-execution.png` |
| **AD-16** | `연구 타임라인` 헤더 & `연구 결과 ↗` | Verified working | Inside inspector drawer | Inspector header + contextual link | Tested drawer open & link toast | Dock in `AgentWorkspacePanel` drawer | None | `verification-v2/07-evidence-inspection.png` |
| **AD-17** | 고정된 현재 목표 (`pinnedObjective`) | Verified working | Inline top mission tag | Unified `researchTitleKo` without raw `#job_` IDs | Verified zero raw `#job_` in primary title | Format human title + tuck ID in details | None | `verification-v2/04-approval.png` |
| **AD-18** | `승인 센터` (`ApprovalCenter`) | Partially working | 2-col inline amber card | **Full-width 3-col adaptive `1120px` Approval card** (`14.5px` fields) | Verified fields & layout fit | Move `ApprovalCenter` into central flow | Live `310px` narrow squeeze | `verification-v2/04-approval.png` |
| **AD-19** | `승인하고 실행` (`agent-approval-approve`) | Partially working | Prominent Mint CTA | Prominent Mint CTA -> enters Connected Pipeline (`progress`) | Tested transition `approval`->`progress` | Keep single-use `approve_pending` | Live off-fold clipping | `verification-v2/05-research-execution.png` |
| **AD-20** | `왜 대기?` 설명 요청 | Verified working | Ghost CTA -> inline box | Preserved inline explanation reveal inside Approval card | Tested click & content reveal | Preserve `onExplain` binding | None | `verification-v2/04-approval.png` |
| **AD-21** | `계획 검토` / `화면 열기` 링크 | Partially working | Footer buttons | Crisp horizontal action bar (`14px`) | Verified visible & clickable | Keep Next.js route links | Live clipped below fold | `verification-v2/04-approval.png` |
| **AD-22** | `취소` / `후보 등록 제안 거절` | Verified working (contract) | Right-aligned rose-outline button | Preserved safety cancel + transitions AI orb to `cancelled` | Tested cancel -> turn appended | Keep `cancelPendingPlan` | None | `REXTORA_AI_DESK_V2.html` |
| **AD-23** | `연구 컨텍스트` 인스펙터 토글 | Partially working | Slide inspector drawer | Preserved collapsible inspector (`미션·단계`, `실행·모니터`, `근거·이벤트`) | Tested open/close/tabs | Default `detailsOpen` false on initial mount | Live panel always open | `verification-v2/07-evidence-inspection.png` |
| **AD-24** | `현재 미션` · `라이프사이클` 요약 | Verified working | `미션·단계` tab | Synced directly to `SCENARIO_STORE` | Verified match across scenarios | Map to `timeline` & `workspace` | None | `verification-v2/07-evidence-inspection.png` |
| **AD-25** | `미션 타임라인` (`MissionTimeline`) | Verified working | Vertical bullet rows | Borderless vertical timeline in Inspector | Verified tab rendering | Replace nested border boxes | None | `verification-v2/07-evidence-inspection.png` |
| **AD-26** | `저장된 작업 이벤트` (`AgentLifecycleActivityFeed`) | Verified working | Recent event rows | **Translated readable Korean labels** + raw event IDs inside `기술 세부정보` | Verified no raw `search.progress` in primary UI | Map event types with copyable raw detail | None | `verification-v2/05-research-execution.png` |
| **AD-27** | `워크스페이스 근거 상태` & 차단/설명가능성 | Verified working | Notice inside Events tab | Preserved safety boundary & provenance integrity box | Verified contrast & legibility | Keep `evidenceReadStatus` mapping | None | `verification-v2/07-evidence-inspection.png` |
| **AD-28** | `순차 검증 상태` (`WalkForwardResearchStatus`) | Unverified | Fold status rows | Dedicated `validation` scenario + Inspector fold table | Verified `validation` 6-node pipeline | Connect `walk-forward` GET/POST API | Requires WF protocol fixture | `verification-v2/06-validation.png` |
| **AD-29** | `연결된 실행 상태` (`EngineStatusPanel`) | Verified working | Search/Backtest/Paper summary | Synced cleanly with active scenario (`[과거 기록]` separated) | Verified across scenarios | Connect `workspace-status` endpoint | None | `verification-v2/05-research-execution.png` |
| **AD-30** | `실제 탐색 기록` (`SearchActivityFeed`) | Externally blocked | Generic progress card | **Connected 6-node Squircle Pipeline (`progress`) + Timeline** | Tested pause/cancel + simulator step | Bind polling to pipeline stages | Requires active search runner | `verification-v2/05-research-execution.png` |
| **AD-31** | `저장된 Paper 성과` & MDD 편차 비교 | Externally blocked | KPI block in inspector | Inspector `실행·모니터` metrics + safety cap | Verified values when active | Bind `activePaper` telemetry | Requires Paper session | `verification-v2/07-evidence-inspection.png` |
| **AD-32** | 빈 화면 진입 (`검증하고 싶은 가설이 있나요?`) | Verified working | Small 64px orb + boxed chips | **124px Layered AI Core Orb + 30px H2 + balanced composition** | Verified desktop & mobile fold | Build `AgentCoreOrb` & empty hero | None | `verification-v2/01-empty-session.png` |
| **AD-33** | 6종 추천 질문 (`AgentSuggestions`) | Verified working | 2×3 rounded card grid | **Borderless 2-col Command Rows** with purpose SVG icons & `→` | Tested click -> plan/report transition | Replace pills with command rows | None | `verification-v2/01-empty-session.png` |
| **AD-34** | 세션 복원 로딩/오류/복구 | Unverified | Covered in error scenario | High-contrast recovery banner + retry | Tested recovery flow | Connect `sessionLoadError` | Needs corrupt store fixture | `verification-v2/11-error-recovery.png` |
| **AD-35** | 대화 저장 실패 & `다시 저장` | Unverified | Amber alert + button | Structured notice strip + `다시 저장` recovery | Tested recovery button -> `active` | Connect `persistenceError` | Needs save fail mock | `verification-v2/11-error-recovery.png` |
| **AD-36** | `이전 메시지 N개 더 불러오기` | Verified (contract) | Pagination mechanism | Supported inside scrollable thread | Supported by design | Keep `loadOlderMessages` | Needs >1 page messages | `AI_DESK_V2_IMPLEMENTATION_MAPPING.md` |
| **AD-37** | 사용자 질문 버블 & AI `생각 중` / 응답 | Verified working | Typography prose turns | Refined 15.5px conversational prose (`max-width: 82ch`) | Verified typing -> planning -> reply | Apply V2 `.ai-turn` spacing | None | `verification-v2/02-active-conversation.png` |
| **AD-38** | 턴 오류 카드 & `다시 시도` | Unverified | Rose error banner | High-contrast rose error notice + retry/recover | Tested retry -> `plan` | Keep `turn.error` handler | Needs failed request | `verification-v2/11-error-recovery.png` |
| **AD-39** | 안전 차단 배너 (`safetyBlocked`) | Verified working | Supported notice style | Preserved distinct alert banner (zero duplicated copy) | Structure checked | Deduplicate backend repeated copy | None | `verification-v2/11-error-recovery.png` |
| **AD-40** | `외부 AI 응답 미수신` 폴백 & 사용 상한 안내 | Verified working | Amber banner + budget estimate | Structured notice + `$0.0084/$5.00` + `/settings#ai` link | Tested visible in error scenario | Keep `spendBudgetEstimate` contract | Live external key | `verification-v2/11-error-recovery.png` |
| **AD-41** | 검증 전 전략 가설 (`ResearchHypotheses`) | Verified working | 2-col violet card | Adaptive-width hypothesis card (`18px` H3, `14px` dt/dd) | Verified `plan` scenario render | Render 2-col dl cleanly | None | `verification-v2/03-research-planning.png` |
| **AD-42** | 인라인 제안 액션 카드 (`ActionCard`) | Verified working | Conditional inline bar | Unified into Approval Surface when executable | Tested follow-up generation | Preserve `ActionCard` fallback | None | `verification-v2/04-approval.png` |
| **AD-43** | `근거 자세히 보기` & `개발자 세부정보` | Partially working | Styled accordions | Expanded bottom cushion; never clipped behind composer | Tested expand/collapse | Fix live scroll bottom padding | Live clipped behind input | `verification-v2/02-active-conversation.png` |
| **AD-44** | 후속 질문 칩 (`agent-followups`) | Verified working | Pill buttons | High-contrast 14px pill row | Tested follow-up plan creation | Keep `followUpSuggestions` | None | `verification-v2/02-active-conversation.png` |
| **AD-45** | 저장 백테스트 결과 & 후보 비교 카드 | Unverified | Borderless metric strip | `26px` tabular KPI strip (`BT` total return, MDD, trades) | Verified `active` scenario | Replace boxed sub-cards with strip | Needs completed BT fixture | `verification-v2/02-active-conversation.png` |
| **AD-46** | 저장된 탐색 보고서 요약 & `NO_RECOMMENDATION` | Unverified | 4-tab report + neutral NO_REC | **1240px wide Report + SVG Equity curve + Funnel bars + NO_REC distribution** | Verified both `report` & `no_recommendation` | Build segmented report tabs in `AgentMessage` | Needs completed job report | `verification-v2/08-completed-report.png` |
| **AD-47** | 상세 보고서 섹션 (데이터·비용·한계·토큰) | Unverified | Tab 4 structured provenance | Clean Tab 4 (`데이터·비용·한계`) + collapsible `#job_...` ID | Verified tab switching | Map report sections to Tab 4 | Needs completed job report | `verification-v2/08-completed-report.png` |
| **AD-48** | 과적합 진단(CSCV/PBO), 시장 국면, 워크포워드 | Unverified | Tab 3 diagnostics & table | Visual PBO bar + Market Regime table + Holdout box | Verified Tab 3 in report & `validation` | Render PBO bar + regime table | Needs completed job report | `verification-v2/09-candidate-comparison.png` |
| **AD-49** | 다중 후보 비교 & 후속 계획 요청 버튼 | Externally blocked | Candidate cards + Modal | Adaptive candidate cards + `근거·규칙 상세` modal | Tested modal open & Paper follow-up | Connect `onFollowUp` handlers | Requires search + backtest | `verification-v2/09-candidate-comparison.png` |
| **AD-50** | `내 검토에서 제외` 토글 (`ResearchCandidateReviewAction`) | Externally blocked | Toggle button + invariant note | Preserved toggle + clear Search invariance note | Tested exclude/restore state change | Connect `/candidate-review` API | Requires auth job token | `verification-v2/09-candidate-comparison.png` |
| **AD-51** | 한국어 IME 조합 보호 멀티라인 입력창 | Verified working | Sticky bottom composer | **V2 Layered Composer** w/ context strip + 15.5px + sticky lock | Tested `compositionstart`/`Enter`/`compositionend`/`Shift+Enter` | Preserve `AgentInput` IME ref guard | None | `verification-v2/13-mobile-conversation.png` |
| **AD-52** | `전송` / `응답 중지` 버튼 & 비활성 사유 | Verified working | Toggle icon CTA + disabled notice | Layered CTA (`44×44px`) + stop square during execution | Tested busy stop transition | Keep `onStop` abort controller | None | `verification-v2/01-empty-session.png` |
