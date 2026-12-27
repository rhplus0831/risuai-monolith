# UX Copy and Glossary

Writing rules, UI slot budgets, and Korean terminology for user-visible strings in `src/lang/en.ts`, `src/lang/ko.ts`,
and the components that render them. Read sections on demand with `pnpm docs:read docs/ux-copy.md [heading...]`.

## Core Principles

1. **Outcome first, spec out.** Lead with what changes for the user or when to use a control. Keep internal execution
   order, module mechanics, and defensive edge-case lists in source comments or `docs/structure/`, not in UI copy.
2. **Write `en.ts` as UX copy first.** Never write a dense spec paragraph in `src/lang/en.ts` expecting `src/lang/ko.ts`
   to paraphrase it. Both locales share the same slot budgets and outcome-first structure.
3. **Promote conditional rules into UI state where practical.** When designing or revising UI controls, prefer surfacing
   conditional branches (`0%`, `>100%`, deleted target) as an inline badge, contextual hint, or warning when active
   rather than pre-explaining every branch inside a static help paragraph. Minor wording fixes need not refactor
   existing component layouts.
4. **Avoid internal actors as subjects.** Do not make internal modules (`the writer` / `기록기`, `the server` / `서버`,
   `this tab` / `이 탭`) the grammatical subject when the action or user-visible result can be stated directly.
5. **Check screen context, avoid blind bulk translation.** Do not bulk-paraphrase `src/lang/ko.ts` without checking the
   rendering `.svelte` component(s) and `src/lang/en.ts`. When designing new controls or running a UX copy pass and one
   string tries to carry status, warning, and explanation at once, split the UI slots; for targeted typo or translation
   fixes, matching the existing slot is fine.
6. **Triage verbose copy instead of paraphrasing.** When cleaning up long help text, sort each fact into:
   - **Keep**: 1–2 sentences stating the user-visible result (and at most one essential caveat).
   - **Promote to UI**: Conditional rules shown as an inline badge, state text, or warning when triggered.
   - **Move or drop**: Rarely needed detail moved to `src/lib/Others/Help.svelte` or a collapsible `<details>`, and
     internal pipeline order dropped from the UI (kept in `docs/structure/`).

## Slot Budgets and Tone

| UI slot                       | Budget                                                | Style                                                                                                |
| ----------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Button, tab, menu action      | 2–4 words                                             | Verb or noun phrase, no trailing period (`Apply now` / `지금 적용`)                                  |
| Setting or checkbox label     | Short name; no conditional clauses                    | Core action or setting name (`Flush on important events` / `중요 사건 시 즉시 업데이트`)             |
| Inline help (`*Help`/`*Desc`) | 1–2 sentences max                                     | Sentence 1: effect; optional Sentence 2: one key caveat; longer text in `Help.svelte` or `<details>` |
| Status, badge, chip           | Compact phrase                                        | State only, no trailing period (`Off` / `꺼짐`, `Waiting` / `대기 중`)                               |
| Confirm dialog, error, alert  | Lead with consequence or cause, then next user action | State irreversibility explicitly; use line breaks rather than 4-sentence walls                       |

### Korean Register

- **Declarative body, help, and errors**: natural polite form (`~합니다`, `~해 주세요`). Avoid stiff imperatives
  (`~하십시오`), stacked passives (`적용되어 제외되었습니다`), and literal English clause order.
- **Confirmation questions**: standardize on `~할까요?` (do not mix `~하시겠습니까?`).
- **Word choice**: avoid ambiguous one-syllable purifications (`장`, `칸`) and code-level abstractions (`영역`).

## Korean Glossary

Use these terms consistently across all user-visible Korean strings. Code identifiers, JSON keys, and stored values do
not change.

### Memory Systems

| Concept / EN                                | Korean (`ko.ts`)                            | Notes                                                             |
| ------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| Memory / Memory block / Memory panel        | `메모리` / `메모리 블록` / `메모리 패널`    | Use `메모리` everywhere in UI; do not alternate with `기억`       |
| Structured Memory                           | `구조화 메모리`                             | Unify settings, panel title, and references (not `구조화 기억`)   |
| `HypaV3`, `SupaMemory`, `HypaV2`, `Hanurai` | `HypaV3`, `SupaMemory`, `HypaV2`, `Hanurai` | Keep English proper names; do not mix `하이파 V3` or `수파메모리` |
| Memory preset / Memory connection           | `메모리 프리셋` / `메모리 연결`             | Keep as-is                                                        |
| Context limit line                          | `컨텍스트 한계선`                           | Avoid `기억 한계선` in UI (keep as legacy search keyword)         |

### Structured Memory Concepts

| Concept / EN                  | Korean (`ko.ts`)                                 | Notes                                                                     |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| Page (memory record)          | `문서`                                           | Reserve `페이지` strictly for browser or settings pages                   |
| Event                         | `사건`                                           | Timeline entry                                                            |
| Thread                        | `스레드`                                         | Not `미결 사항`; clarify briefly as 약속·복선·진행 중인 일 on first intro |
| Chapter                       | `챕터`                                           | Not `장`                                                                  |
| Lane (budget category)        | `항목`                                           | Not `영역` (`항목별 토큰 배분`, `다른 항목`)                              |
| Writer                        | _(omit as subject)_; `메모리 기록` / `기록 모델` | Avoid `기록기` (`고급 기록 설정`, `기록 모델 온도`)                       |
| Scene page                    | `현재 장면` _(or `현재 장면 문서`)_              | Drop parenthetical `(Scene)`                                              |
| Stale (cited message changed) | `원문 변경됨`                                    | States cause directly (not `오래됨` or `원문과 어긋남`)                   |
| Held candidate                | `보류된 후보`                                    | Aligns with `새 문서 후보` (not `보류된 제안`)                            |
| Rebuild / Fresh / Backfill    | `전체 재생성` / `초기화` / `빈 구간 채우기`      | Prefer `빈 구간 채우기` over `빈 곳 채우기`                               |

### Chat History, Backup, and Recovery Layers

Keep these layers distinct so prompt history, server backups, and local backup files never collide:

| Concept / EN                                | Korean (`ko.ts`)                             | Distinguishing scope                                           |
| ------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| Chat history (messages in prompt / context) | `대화 내역`                                  | Messages in the current chat (Context Usage, prompt budget)    |
| Chat history (server automatic backup)      | `채팅 자동 백업` _(short: `자동 백업`)_      | Server-managed automatic backup history in Storage & chat menu |
| Capture (one entry of automatic backup)     | `백업본`                                     | `첫 백업본`, `정기 백업본`, `변경 직전 백업본` (not `사본`)    |
| Checkpoint                                  | `체크포인트`                                 | User-managed per-chat restore point                            |
| Resource snapshot                           | `서버 스냅샷` _(short in Storage: `스냅샷`)_ | Full server data snapshot                                      |
| Local backup / Partial backup               | `로컬 백업` / `부분 백업`                    | Backup file saved on the user's device                         |
| RisuAI-compatible backup                    | `RisuAI 호환 백업`                           | Upstream RisuAI backup file for import/export                  |

### Device Link and Remote Jobs

| Concept / EN                   | Korean (`ko.ts`)                   | Notes                                                                  |
| ------------------------------ | ---------------------------------- | ---------------------------------------------------------------------- |
| Device Link                    | `기기 연결`                        | Settings page grouping host mode, remote send, and job handoff         |
| Remote host / Remote Host Mode | `원격 호스트` / `원격 호스트 모드` | Device tab that executes sends requested from another device           |
| Remote send                    | `원격 전송`                        | Sending chat messages through a remote host                            |
| Host tab                       | `호스트 탭`                        | Open tab in Remote Host Mode (avoid `이 탭` as subject where possible) |
| Job handoff                    | `작업 인계`                        | Taking over remaining plugin steps on another device (not `핸드오프`)  |

### Shared UI Terms

| Concept / EN                    | Korean (`ko.ts`)                  | Notes                                                   |
| ------------------------------- | --------------------------------- | ------------------------------------------------------- |
| Connection (model profile)      | `연결`                            | Distinct from `모델 프리셋` (collection of model slots) |
| Browser log / Diagnostic report | `브라우저 로그` / `진단 보고서`   | Keep distinct                                           |
| Chat trash                      | `채팅 휴지통` _(short: `휴지통`)_ | Settings title `채팅 휴지통`, sidebar/actions `휴지통`  |
| Draft / Recovery draft          | `초안` / `복구 초안`              | Keep as-is                                              |
| Remember tool usage             | `도구 사용 기억하기`              | Stores tool calls for later requests; not a permission  |

## Before and After Examples

### 1. Overloaded help paragraph → UI state + one-line caption

- **Before (`en.ts`)**: `100% in all. A lane at 0% is off, except that the recent timeline at 0% lists titles only. What a lane leaves goes to the others, and the recent timeline takes what is left last.`
- **Before (`ko.ts`)**: `합계 100%입니다. 0%인 영역은 쓰지 않으며, 최근 사건 요약만은 0%일 때 제목만 나열합니다. 한 영역이 남긴 토큰은 다른 영역이 쓰고, 최근 사건 요약이 마지막으로 남은 토큰을 씁니다.`
- **After (split UI slots)**:
  - Summary line: `Total: 100%` / `합계 100%` (only when `>100%`: warning style `Total: 120% — upper items fill first` / `합계 120% — 위 항목부터 우선 배정됩니다`)
  - Inline badge next to a `0%` input only: `Off` / `꺼짐` (for recent timeline: `Titles only` / `제목만 표시`)
  - Caption below: `Unused tokens from one item carry over to the others.` / `한 항목에서 남는 토큰은 다른 항목이 이어서 사용합니다.`

### 2. Conditional checkbox label → short label + focused help

- **Before (`ko.ts`)**: Label `중요한 사건이나 새 문서가 있으면 대기 중인 업데이트 바로 적용`
- **After (`en.ts` / `ko.ts`)**:
  - Label: `Apply immediately for important updates` / `중요 사건 시 즉시 업데이트`
  - Help: `Skips batch waiting when an important event (grade 3+) or a new page is recorded.` / `중요도 3 이상 사건이나 새 문서가 생기면 모으지 않고 바로 문서를 업데이트합니다.`

### 3. Internal actor + defensive prose → outcome-first copy

- **Before (`ko.ts`)**: `분석은 항상 채팅의 메모리 연결을 사용합니다. 별도 연결을 지정하지 않은 단계도 이 연결을 사용합니다. 삭제된 연결을 지정한 단계의 요청은 다른 연결을 선택할 때까지 거부됩니다.`
- **After (`en.ts` / `ko.ts`)**:
  - Help: `Use a cheaper or specialized connection for individual steps. Unset steps use the chat's memory connection.` / `단계별로 다른 모델 연결을 지정할 수 있습니다. 비워 둔 단계와 사건 분석은 채팅의 메모리 연결을 사용합니다.`
  - _(Show the deleted-connection warning inline only when a select currently holds a deleted connection.)_

## Review Checklist

Check these before finishing any PR or audit that adds or edits user-visible strings:

- [ ] Both `en.ts` and `ko.ts` follow the slot length budgets and lead with user-visible outcome.
- [ ] Review feedback did not append internal execution order or rare edge-case disclaimers to inline help.
- [ ] Conditional states (`0%`, `>100%`, deleted target, empty state) use contextual UI state/badges where practical.
- [ ] Korean strings match the Glossary (`메모리`, `구조화 메모리`, `HypaV3`, `문서`, `사건`, `스레드`, `챕터`, `항목`, `채팅 자동 백업`, `백업본`) and register (`~합니다`, `~해 주세요`, `~할까요?`).
- [ ] Copy changes were reviewed alongside the rendering `.svelte` components, not in `src/lang/ko.ts` alone.
