# 전체 코드베이스 정적 감사 보고서 — 2026-12-20 (Master Index)

- **기준 커밋:** `66967648e` (`docs(structure): clarify proxy body buffering and Gemini tool follow-up returns`, 브랜치 `dev`)
- **감사 일자:** `2026-12-20`
- **선행 감사 기준:** [2026-12-10 전체 소스 정적 감사](static-audit-2026-12-10.md) 및 [2026-12-19 고위험 영역 정적 감사](static-audit-2026-12-19.md)의 등급·판정 기준을 계승하여, 전체 프로덕트 코드를 MECE 28샤드로 분할해 100% 전수 정독 감사 수행
- **감사 범위:** **`src/` · `shared/` · `server/src/` 전체 프로덕트 파일 1,009 / 1,009개 (396,563 LOC, 100% 매니페스트 완독)** — 테스트(`*.test.ts`), 픽스처, 정적 벤더/토크나이저 페이로드 제외
- **감사 렌즈 및 컷오프:** 실재 **결함(`P1` / `P2` / `P3`)** 및 **비효율(`High` / `Med`)**만 채택. `Low` 미세 최적화, Dead code, 단순 스타일·네이밍 지적, 그리고 [`docs/backlog/known-issues.md`](../../../backlog/known-issues.md)·[`docs/backlog/found-issues.md`](../../../backlog/found-issues.md)·담당 가이드 `Known Hazards` 기등록 항목은 제외

---

## 감사 방법론 및 스웜 구성

이번 감사는 메인 워크스페이스를 읽기 전용으로 유지한 채 **4개 Wave × 7개 샤드 = 28개 샤드**로 전체 소스 트리를 상호 배타·전체 포괄(MECE) 분할하고, 3단계 적대적 검증 파이프라인으로 수행했다.

- **Finders (28명, `Gemini Helium (High)`, 읽기 전용):** 각 샤드 매니페스트에 배정된 모든 프로덕트 파일을 처음부터 끝까지 완독하고 소비자 코드(`file:line`), [`STRUCTURE.md`](../../../../STRUCTURE.md) 불변식(`D1`~`D7`, `P1`~`P2`, `S1`~`S4`, `U1`~`U5`, `T2`), 담당 가이드 `Known Hazards`, 백로그를 대조해 총 **164건**의 후보를 접수했다.
- **Skeptics (4명, `Gemini Neon (XHigh)`, Wave별 리드 트리아저·보고서 작성자):** 각 Wave 7개 샤드의 100% 매니페스트 커버리지를 검증하고, 모든 `P1`/`P2`/`High` 후보와 런타임 도달성·동시성·샌드박스·SQLite 트랜잭션·LLM 스트림이 비자명한 `P3` 후보 **72건**을 Refuter에게 균등 분배했으며, 나머지 **92건**을 사이트·소비자·가이드·백로그 원문 대조로 직접 검증했다.
- **Refuters (8명, `Gemini Neon (XHigh)`, Wave당 2명 격리 `share` 워크트리):** 배정된 **72건** 전량에 대해 `V2`/`V3`/`V7` 준수 결정론적 Vitest 프로브 테스트를 작성·실행해 실증(`w1` 42단언, `w2` 53테스트, `w3` 9프로브 파일, `w4` 31테스트 통과)한 뒤, 임시 프로브 파일을 전부 삭제하고 `git status --short` 클린 상태를 확인했다.
- **교차 Wave 중복 감사 결과:** 4개 Wave 확정 항목 **155건** 전체에 대해 파일·라인 단위 교차 검사를 수행한 결과 **진성 중복 0건**을 확인했다. 부분 중복 1건(`W3-S5-D1`의 `x-goog-api-key` 쿼리 누락)은 [Wave 2 `W2-D17`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건)과 겹쳐 [`W3-D4`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d4-w3-s5-d1--p2--confirmed-narrower-w3-refuter-2--secret_query_fields가-하이픈-쿼리-키api-key-x-api-key를-누락해-mcp페치-로그설정-리포트업스트림-내보내기서버-이력에-url-자격-증명이-평문-유출됨-s4)에서 신규 키(`api-key`, `x-api-key`)로 범위를 축소 정리했고, Wave 4 파일에 걸쳐 있으나 Waves 2–3에 이미 기록된 3건(`W2-D13`, `W3-D4`, `W3-D8`)은 Wave 4에서 중복 제외했다.

---

## 전체 집계 요약

총 **1,009개 파일(396,563 LOC)**에서 **164건**의 후보가 접수되어 **155건 확정**(결함 **132건**: `P1` **0**, `P2` **36**, `P3` **96**; 비효율 **23건**: `High` **1**, `Med` **22**), **8건 기각(`Refuted`)**, **1건 접수 후 기등록 제외(`Already Recorded`)**로 최종 정리되었다.

### Wave별 집계 및 상세 리포트

| Wave       | 상세 리포트                                                                                                                        | 샤드         |   파일 수 |         LOC |    접수 |    확정 |    P1 |     P2 |     P3 |  High |    Med | 기각(`Refuted`) | 기등록(`Already Recorded`) |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------ | --------: | ----------: | ------: | ------: | ----: | -----: | -----: | ----: | -----: | --------------: | -------------------------: |
| **Wave 1** | [UI·설정·채팅 화면·사이드바·플레이그라운드·메모리 모달](static-audit-2026-12-20/wave1-ui-settings-screens.md)                      | `W1-S1`~`S7` |       321 |      99,143 |      63 |      58 |     0 |     12 |     37 |     0 |      9 |               5 |                          0 |
| **Wave 2** | [모달·콘텐츠/카드·플러그인 v3·Lua/MCP·CBS/파서·네트워크/번역/OOC](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md)    | `W2-S1`~`S7` |       245 |      87,240 |      44 |      42 |     0 |     10 |     27 |     1 |      4 |               1 |                          1 |
| **Wave 3** | [프로세스·채팅/리소스 스토어·초안 저널·공유 모듈·서버 HTTP/잡](static-audit-2026-12-20/wave3-process-storage-shared-http.md)       | `W3-S1`~`S7` |       213 |      94,330 |      23 |      22 |     0 |      5 |     14 |     0 |      3 |               1 |                          0 |
| **Wave 4** | [서버 라우트·데이터 스토어·프롬프트/로어/트리거·메모리·LLM 어댑터](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md) | `W4-S1`~`S7` |       230 |     115,850 |      34 |      33 |     0 |      9 |     18 |     0 |      6 |               1 |                          0 |
| **합계**   | **전체 코드베이스 (4-Wave · 28-Shard · 100% 매니페스트 완독)**                                                                     | **28**       | **1,009** | **396,563** | **164** | **155** | **0** | **36** | **96** | **1** | **22** |           **8** |                      **1** |

### 검증 주체별 판정 집계

| 검증 계층                          |    대상 | `confirmed` | `confirmed, narrower` | `refuted` | `already recorded` | 등급·분류 조정                                            |
| ---------------------------------- | ------: | ----------: | --------------------: | --------: | -----------------: | --------------------------------------------------------- |
| Refuters (8명, 격리 Vitest 프로브) |      72 |          45 |                    21 |         6 |                  0 | 하향 9건 (`P1→P2` 1, `P2→P3` 7, `High→Med` 1)             |
| Skeptics (4명, 소스·소비자·가이드) |      92 |          83 |                     6 |         2 |                  1 | 재분류 2건 (`Med` 비효율 → `P3` 결함: `W2-D32`, `W2-D33`) |
| **전체 합계**                      | **164** |     **128** |                **27** |     **8** |              **1** | **하향 9건, 재분류 2건**                                  |

### 28개 샤드(`W1-S1`~`W4-S7`) 전체 매핑표

| 샤드     | 담당 영역                                                                                     |   파일 수 |         LOC |    접수 |    확정 |  기각 | 기등록 |    P1 |     P2 |     P3 |  High |    Med | 상세 리포트                                                                          |
| -------- | --------------------------------------------------------------------------------------------- | --------: | ----------: | ------: | ------: | ----: | -----: | ----: | -----: | -----: | ----: | -----: | ------------------------------------------------------------------------------------ |
| `W1-S1`  | App Shell 루트, `router/*`, `toggles/*`, `Setting` 루트/Wrappers, `src/lang/*`                |        38 |      22,093 |       5 |       5 |     0 |      0 |     0 |      1 |      4 |     0 |      0 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S2`  | `src/ts/setting/*`, `Setting/Pages/*` (A–M)                                                   |        58 |      11,485 |       5 |       5 |     0 |      0 |     0 |      0 |      5 |     0 |      0 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S3`  | `Setting/Pages/*` (N–Z, Storage, Translation 등)                                              |        39 |       7,757 |       7 |       6 |     1 |      0 |     0 |      0 |      6 |     0 |      0 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S4`  | `src/lib/ChatScreens/*` 전체                                                                  |        32 |      16,252 |       7 |       6 |     1 |      0 |     0 |      2 |      3 |     0 |      1 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S5`  | `src/lib/SideBars/*` 전체 (`LoreBook/*`, `Scripts/*` 포함)                                    |        32 |      14,344 |      20 |      18 |     2 |      0 |     0 |      6 |      9 |     0 |      3 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S6`  | `UI/*`, `Mobile/*`, `ts/gui/*`, `Playground/*`, `HypaV3Modal/*`, `RequestLogs`                |        91 |      13,239 |      10 |       9 |     1 |      0 |     0 |      1 |      8 |     0 |      0 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W1-S7`  | `src/lib/Others/StructuredMemory/*` 전체                                                      |        31 |      13,973 |       9 |       9 |     0 |      0 |     0 |      2 |      2 |     0 |      5 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#샤드별-집계)           |
| `W2-S1`  | `src/lib/Others/*` 루트 모달·다이얼로그·오버레이                                              |        35 |      12,382 |      11 |      11 |     0 |      0 |     0 |      4 |      6 |     1 |      0 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S2`  | `src/ts/*` 루트, `drive`, `horde`, `media`, `model`, `rpack`, `util`                          |        61 |      14,312 |       5 |       5 |     0 |      0 |     0 |      0 |      4 |     0 |      1 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S3`  | `src/ts/plugins/*`, `src/ts/plugins/apiV3/*` 전체                                             |        19 |      12,801 |       9 |       8 |     1 |      0 |     0 |      3 |      3 |     0 |      2 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S4`  | `server/src/lua`, `scripts`, `mcp`, `shared/scripts`, `shared/mcp`, `ts/mcp`                  |        40 |      14,610 |       6 |       6 |     0 |      0 |     0 |      1 |      5 |     0 |      0 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S5`  | `shared/cbs/*`, `src/etc/*`, `src/ts/parser/*` 전체                                           |        27 |      11,410 |       5 |       5 |     0 |      0 |     0 |      1 |      3 |     0 |      1 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S6`  | `server/src/translation`, `shared/translation`, `diagnostics`, `network`, `ooc`, `translator` |        42 |      16,181 |       6 |       5 |     0 |      1 |     0 |      0 |      5 |     0 |      0 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W2-S7`  | `src/ts/process/*` 루트 (A–M: `command.ts`, `modules.ts`, `composerDrafts` 등)                |        21 |       5,544 |       2 |       2 |     0 |      0 |     0 |      1 |      1 |     0 |      0 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-집계)   |
| `W3-S1`  | `src/ts/process/*` (N–Z, `dynamicutils`/`files`/`memory`/`request`/`templates`)               |        35 |      15,220 |       8 |       7 |     1 |      0 |     0 |      1 |      6 |     0 |      0 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S2`  | `chatStore.svelte.ts` 등 채팅 스토어·바인딩·`checkpoints/*`                                   |        14 |      13,068 |       2 |       2 |     0 |      0 |     0 |      1 |      0 |     0 |      1 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S3`  | `resourceSync`, `records`, `settingsViews`, `bootCache`, `collectionStore` 등                 |         8 |      15,302 |       2 |       2 |     0 |      0 |     0 |      0 |      1 |     0 |      1 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S4`  | `src/ts/storage/*` 잔여 (`draftJournal`, `journalRecovery`, `character*`, 에셋)               |        32 |      10,366 |       5 |       5 |     0 |      0 |     0 |      1 |      4 |     0 |      0 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S5`  | `shared/*` 루트 (A–M)                                                                         |        46 |      11,064 |       3 |       3 |     0 |      0 |     0 |      1 |      1 |     0 |      1 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S6`  | `shared/*` 루트 (N–Z)                                                                         |        37 |      12,290 |       1 |       1 |     0 |      0 |     0 |      0 |      1 |     0 |      0 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W3-S7`  | `server/src/*` 루트, `http/*`, `jobs/*`, `push/*`, `diagnostics/*`                            |        41 |      17,020 |       2 |       2 |     0 |      0 |     0 |      1 |      1 |     0 |      0 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-집계)   |
| `W4-S1`  | `server/src/routes/*` 전체 (38개 라우트 모듈)                                                 |        38 |      15,671 |       5 |       5 |     0 |      0 |     0 |      0 |      5 |     0 |      0 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S2`  | `server/src/data/*` 핵심 스토어·수명주기·체크포인트·요청 이력                                 |        14 |      16,768 |       1 |       1 |     0 |      0 |     0 |      0 |      0 |     0 |      1 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S3`  | `server/src/data/*` 잔여 (`chatHistory*`, `memoryStore`, `normalize/*`, `upstream/*` 등)      |        57 |      17,335 |       4 |       4 |     0 |      0 |     0 |      0 |      4 |     0 |      0 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S4`  | `server/src/prompt/*` 루트·토크나이저·트리거·임베딩, `shared/lore/*`, `shared/prompt/*`       |        36 |      19,462 |      11 |      11 |     0 |      0 |     0 |      5 |      3 |     0 |      3 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S5`  | `server/src/prompt/memory/*` (`hypav3`, `memoryTasks`, `structured/` A–L)                     |        17 |      11,129 |       5 |       4 |     1 |      0 |     0 |      1 |      2 |     0 |      1 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S6`  | `server/src/prompt/memory/structured/*` 후반 P–W                                              |        19 |      16,572 |       3 |       3 |     0 |      0 |     0 |      0 |      2 |     0 |      1 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| `W4-S7`  | `server/src/llm/*` (`openAI/*` 포함), `shared/llm/*` (`providers/*` 포함)                     |        49 |      18,913 |       5 |       5 |     0 |      0 |     0 |      3 |      2 |     0 |      0 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-집계) |
| **합계** | **28개 샤드 전체 (100% 매니페스트 완독)**                                                     | **1,009** | **396,563** | **164** | **155** | **8** |  **1** | **0** | **36** | **96** | **1** | **22** | —                                                                                    |

---

## 최우선 조치 항목 종합 요약 (`P1` 0건 · `P2` 36건 · `High` 비효율 1건)

### `P1` 결함 (0건)

전체 1,009개 파일 전수 감사에서 확정된 `P1` 결함은 **0건**이다. [2026-12-19 고위험 영역 감사](static-audit-2026-12-19.md) 이후 핵심 보안·격리 경계 — HTML/CSS 새니타이저(`ParseMarkdown`·`DOMPurify` 훅·`scopeCss`·`cssImportPolicy`), 플러그인 `/proxy2` SSRF·DNS 핀닝(`pluginProxyGuard.ts`), Lua 샌드박스·`egress.ts`·`lowLevelAccess`(`S2`), 자격 증명 쓰기 전용 경계(`P2`/`llmSecrets`), 서버 인증·에포크·유지보수 게이트, SQLite 리소스/채팅/메모리 트랜잭션 격리, `shared/*` `T2` 격리 — 가 모두 유지됨을 확인했다. (Wave 1의 원 제안 `P1` 1건 `W1-S5-D1`은 프로브 검증을 거쳐 `P2` [`W1-D1`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d1-w1-s5-d1--p2-p1에서-하향--confirmed-narrower-w1-refuter-2--키가-비어-있거나-없는-로어북-폴더가-루트-항목을-일괄-삭제토글표시함)로 하향 확정되었다.)

---

### `High` 비효율 (1건)

- **`W2-E1`** (`W2-S1-E1`, `confirmed`) — **`HypaV3Modal` 요약 편집 시 매 키 입력마다 전체 `hypaV3Data` 7회 직렬화·4회 파싱·메타 쓰기 발행**
  - **핵심 코드:** [HypaV3Modal.svelte:170-208](../../../../src/lib/Others/HypaV3Modal.svelte#L170-L208), [modal-summary-item.svelte:540-549](../../../../src/lib/Others/HypaV3Modal/modal-summary-item.svelte#L540-L549), [chatStore.svelte.ts:5426-5475](../../../../src/ts/storage/chatStore.svelte.ts#L5426-L5475)
  - **원인 및 영향:** 원시 `<textarea bind:value={summary.text}>`의 매 키 입력마다 `$effect`/`setChatMeta`/`$effect.pre`가 전체 `hypaV3Data`를 동기 `JSON.stringify` 7회·`JSON.parse` 4회·`$state.snapshot` 2회 실행하고 전체 메타 op를 큐잉해 긴 채팅에서 심각한 타이핑 지연과 GC/동기화 낭비를 유발한다.
  - **상세:** [Wave 2 `W2-E1`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-e1-w2-s1-e1--high--confirmed-w2-refuter-1--hypav3modal-요약-편집-시-매-키-입력마다-전체-hypav3data를-7회-직렬화4회-파싱하고-전체-메타-쓰기를-발행함)

---

### `P2` 결함 (36건 전수)

#### Wave 1 — UI·설정·채팅 화면·사이드바·플레이그라운드·메모리 모달 (12건)

- **`W1-D1`** (`confirmed, narrower`, P1→P2) — **빈/미정의 `key` 로어북 폴더가 루트 항목을 일괄 삭제·토글·내부 표시함**
  - **핵심 코드:** [LoreBookList.svelte:795-801](../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L795-L801), [816-821](../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L816-L821), [LoreBookData.svelte:285-288](../../../../src/lib/SideBars/LoreBook/LoreBookData.svelte#L285-L288)
  - **원인 및 영향:** `key: undefined` 폴더 삭제·토글 시 모든 루트 항목(`folder: undefined`)이 일괄 삭제·반전되며, 임포트 `key: ""` 폴더는 `folder: ""` 항목을 일괄 삭제하고 폴더 열기 시 전체 루트 로어를 내부에 노출한다.
  - **상세:** [Wave 1 `W1-D1`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d1-w1-s5-d1--p2-p1에서-하향--confirmed-narrower-w1-refuter-2--키가-비어-있거나-없는-로어북-폴더가-루트-항목을-일괄-삭제토글표시함)

- **`W1-D2`** (`confirmed`) — **채팅 토글 및 토글 프리셋 쓰기가 휴지통 채팅(`D7`) 가드를 누락함**
  - **핵심 코드:** [chatToggles.svelte.ts:13-21](../../../../src/ts/toggles/chatToggles.svelte.ts#L13-L21), [togglePresets.svelte.ts:12-65](../../../../src/ts/toggles/togglePresets.svelte.ts#L12-L65), [Toggles.svelte:76-134](../../../../src/lib/SideBars/Toggles.svelte#L76-L134)
  - **원인 및 영향:** `findChat(ref)`가 휴지통 채팅 미러를 그대로 반환해 `isActiveChat(ref)` 검사 없이 쓰기를 발행하고, 프리셋 저장·덮어쓰기 경로는 서버 거절 전에 `settings.togglePresets`까지 먼저 변조한다.
  - **상세:** [Wave 1 `W1-D2`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d2-w1-s1-d1--p2--confirmed-w1-refuter-1--채팅-토글-및-토글-프리셋-쓰기가-휴지통-채팅d7-가드를-누락함)

- **`W1-D3`** (`confirmed`) — **`DefaultChatScreen.screenShot()`이 `ensureFullChatLoaded` `undefined` 반환 및 포스트-플러시 중단 경합을 미처리함**
  - **핵심 코드:** [DefaultChatScreen.svelte:470-477](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L470-L477), [2452-2465](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2452-L2465), [2512-2520](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2512-L2520)
  - **원인 및 영향:** `await` 이후 반환값·`chatKey`·`chatOwnerToken`을 재확인하지 않아, 전환 대상 새 채팅의 `loadPages`가 `Infinity`로 영구 고착(윈도우 트리밍 차단)되거나 불완전 캡처를 저장 완료로 오표시한다(`D1`/`U4`).
  - **상세:** [Wave 1 `W1-D3`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d3-w1-s4-d2--p2--confirmed-w1-refuter-1--defaultchatscreenscreenshot이-ensurefullchatloaded의-undefined-반환과-포스트-플러시-중단-경합을-처리하지-못함)

- **`W1-D4`** (`confirmed`) — **`DefaultChatScreen.reroll()`/`unReroll()`이 `ensureFullChatLoaded` 이후 소유자·null·busy 재검사를 누락함**
  - **핵심 코드:** [DefaultChatScreen.svelte:1737-1765](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1737-L1765), [2010-2021](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2010-L2021)
  - **원인 및 영향:** 윈도우드 채팅 로드 대기 중 채팅 언로드 시 `rerollCarrier`에서 `TypeError` 크래시가 발생하며, 대기 중 시작된 생성 잡·로컬 전송의 `isScreenBusy` 가드를 우회한다(`D1`/`U4`).
  - **상세:** [Wave 1 `W1-D4`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d4-w1-s4-d3--p2--confirmed-w1-refuter-1--defaultchatscreenrerollunreroll이-ensurefullchatloaded의-undefined-반환과-await-후-소유자nullbusy-재검사를-누락함)

- **`W1-D5`** (`confirmed`) — **사이드바 폴더 색상 선택 다이얼로그를 `Escape`로 닫으면 `TypeError` 크래시**
  - **핵심 코드:** [Sidebar.svelte:799-805](../../../../src/lib/SideBars/Sidebar.svelte#L799-L805)
  - **원인 및 영향:** `alertSelect(colors)` 취소 시 `parseInt("")`이 `NaN`이 되어 `colors[sel].toLocaleLowerCase()`에서 미처리 `TypeError`가 전역 오류 모달로 노출된다(`U3`).
  - **상세:** [Wave 1 `W1-D5`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d5-w1-s5-d3--p2--confirmed-w1-refuter-2--사이드바-폴더-색상-선택-다이얼로그를-escape로-닫으면-typeerror-크래시-발생)

- **`W1-D6`** (`confirmed`) — **`additionalAssets`가 미정의인 캐릭터에서 `inlayViewScreen` 해제 시 `TypeError` 크래시**
  - **핵심 코드:** [CharConfig.svelte:942-951](../../../../src/lib/SideBars/CharConfig.svelte#L942-L951), [975-981](../../../../src/lib/SideBars/CharConfig.svelte#L975-L981)
  - **원인 및 영향:** 신규 캐릭터에서 `imggen` 켜기 → `emotion` 전환 → 끄기 시 `:946`의 `currentCharacter.additionalAssets.length`가 null 가드 없이 평가되어 크래시하고 `updateInlayScreen`을 건너뛴다(`D2`).
  - **상세:** [Wave 1 `W1-D6`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d6-w1-s5-d4--p2--confirmed-w1-refuter-2--additionalassets가-미정의인-캐릭터에서-inlayviewscreen-해제-시-typeerror-크래시)

- **`W1-D7`** (`confirmed, narrower`) — **키 없는 `Toggles`(및 `DevTool` 변수 편집기)가 채팅 전환 시 이전 채팅 값을 새 채팅에 덮어씀**
  - **핵심 코드:** [Toggles.svelte:133-137](../../../../src/lib/SideBars/Toggles.svelte#L133-L137), [OpenChatPanel.svelte:61](../../../../src/lib/SideBars/OpenChatPanel.svelte#L61), [DevTool.svelte:168-197](../../../../src/lib/SideBars/DevTool.svelte#L168-L197)
  - **원인 및 영향:** `{#key}` 격리 없이 실시간 `chatRef`를 읽어, 단축키 전환 직후 `blur`/`change`(또는 `DevTool` 후속 `input`)가 이전 채팅의 편집 문자열을 새 채팅의 `GLGlobalVariables`/`scriptstate`에 기록한다(`D1`/`U4`).
  - **상세:** [Wave 1 `W1-D7`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d7-w1-s5-d5--p2--confirmed-narrower-w1-refuter-2--키-없는-toggles및-devtool-변수-편집기가-채팅-전환-시-이전-채팅-값을-새-채팅에-덮어씀)

- **`W1-D8`** (`confirmed`) — **키 없는 편집 `{#each}`의 인덱스 바인딩(`list[i]`)이 행 삭제 시 인접 행 덮어쓰기·삭제 행 부활 유발**
  - **핵심 코드:** [CharConfig.svelte:1735-1763](../../../../src/lib/SideBars/CharConfig.svelte#L1735-L1763), [1898-1939](../../../../src/lib/SideBars/CharConfig.svelte#L1898-L1939), [SideChatList.svelte:425-453](../../../../src/lib/SideBars/SideChatList.svelte#L425-L453)
  - **원인 및 영향:** `alternateGreetings` 삭제 시 `TextAreaInput` `change` 이벤트가 방금 삭제한 인덱스를 부활시키고, `bias`·`chatFolders`는 0번 삭제 후 포커스 유지 입력이 1번 행을 덮어쓴다.
  - **상세:** [Wave 1 `W1-D8`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d8-w1-s5-d6--p2--confirmed-w1-refuter-2--키-없는-편집-each의-인덱스-바인딩listi이-행-삭제-시-인접-행-덮어쓰기삭제-행-부활을-유발함)

- **`W1-D9`** (`confirmed, narrower`) — **`TriggerV2List` 전역 `window` `keydown` 핸들러가 폼 입력 포커스를 검사하지 않아 편집·삭제를 가로챔**
  - **핵심 코드:** [TriggerV2List.svelte:2224-2346](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2224-L2346), [2398](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2398)
  - **원인 및 영향:** `Tab` 탐색으로 이름 입력에 진입한 상태에서 `Ctrl+C`/`Ctrl+V`가 트리거를 복제하고 `Delete`가 선택 이펙트를 삭제하며, 클릭 포커스에서도 `Escape`가 모달을 닫는다.
  - **상세:** [Wave 1 `W1-D9`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d9-w1-s5-d7--p2--confirmed-narrower-w1-refuter-2--triggerv2list-전역-window-keydown-핸들러가-폼-입력-포커스를-검사하지-않아-키보드-편집이펙트-삭제를-가로챔)

- **`W1-D10`** (`confirmed`) — **`PlaygroundInlayExplorer.deleteSelected`가 라이브 `SvelteSet`을 비동기 순회하고 실패 전 `removedIds`를 선반영함**
  - **핵심 코드:** [PlaygroundInlayExplorer.svelte:70-105](../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L70-L105)
  - **원인 및 영향:** 일괄 삭제 진행 중 체크박스를 토글하면 미확인 인레이가 서버에서 영구 삭제되거나 이미 삭제된 항목이 목록에 남고, 삭제 실패 시 미처리 거부 및 미리보기 영구 차단이 발생한다.
  - **상세:** [Wave 1 `W1-D10`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d10-w1-s6-d2--p2--confirmed-w1-refuter-1--playgroundinlayexplorerdeleteselected가-라이브-svelteset을-비동기-순회하고-실패-전-removedids를-선반영함)

- **`W1-D11`** (`confirmed, narrower`) — **`MemoryEntryList.remove`·`PagesTab.sendChange`가 확인 다이얼로그 이후 `mounted`·`pageId` 일치를 미검증함**
  - **핵심 코드:** [MemoryEntryList.svelte:140-143](../../../../src/lib/Others/StructuredMemory/MemoryEntryList.svelte#L140-L143), [PagesTab.svelte:1454-1479](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1454-L1479)
  - **원인 및 영향:** 삭제 확인 대기 중 채팅/탭 전환·모달 닫기로 언마운트된 뒤에도 떠난 채팅의 엔트리가 영구 삭제되며, 페이지 전환 중 `copy === null` 시 `TypeError`가 발생한다(`D4`).
  - **상세:** [Wave 1 `W1-D11`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d11-w1-s7-d1--p2--confirmed-narrower-w1-refuter-2--memoryentrylistremove와-pagestabsendchange가-확인-다이얼로그-이후-mounted-및-pageid-일치를-검증하지-않음)

- **`W1-D12`** (`confirmed`) — **`TimelineTab.retract`·`PagesTab.releaseSection`이 확인 다이얼로그 이후 `mounted`·`readOnly`·`inTrash` 가드를 누락함**
  - **핵심 코드:** [TimelineTab.svelte:752-759](../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L752-L759), [PagesTab.svelte:2412-2429](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L2412-L2429)
  - **원인 및 영향:** 확인 대기 중 읽기 전용 펜스(잡/태스크/리빌드), 페이지 휴지통 이동, 또는 탭 언마운트가 발생해도 비가역 메모리 철회·섹션 해제가 그대로 전송된다.
  - **상세:** [Wave 1 `W1-D12`](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-d12-w1-s7-d2--p2--confirmed-w1-refuter-2--timelinetabretract와-pagestabreleasesection이-확인-다이얼로그-이후-mountedreadonlyintrash-가드를-누락함)

#### Wave 2 — 모달·콘텐츠/카드·플러그인 v3·Lua/MCP·CBS/파서·네트워크/번역/OOC (10건)

- **`W2-D1`** (`confirmed`) — **플러그인 `srcdoc` 인라인 `<script>`가 미이스케이프 `</script>`로 조기 종료되어 시작 실패 및 iframe HTML 주입 발생**
  - **핵심 코드:** [factory.ts:1254-1274](../../../../src/ts/plugins/apiV3/factory.ts#L1254-L1274), [developMode.ts:12](../../../../src/ts/plugins/apiV3/developMode.ts#L12)
  - **원인 및 영향:** `guestPrelude`·`userCode`·개발자 모드 `//@name` 내 `</script>`가 HTML 파서에서 스크립트 블록을 조기 절단해 `SyntaxError` 기동 실패 및 iframe DOM 원시 HTML 주입을 일으킨다(CSP nonce·불투명 오리진은 유지).
  - **상세:** [Wave 2 `W2-D1`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d1-w2-s3-d1--p2--confirmed-w2-refuter-2--플러그인-srcdoc-인라인-script가-미이스케이프-script로-조기-종료되어-시작-실패-및-iframe-html-주입-발생)

- **`W2-D2`** (`confirmed, narrower`) — **`risuFetch` 중단 신호 미전달 및 `nativeFetch`/`risuFetch` 언로드·채팅 인스턴스 해제 후 디스패치 누락**
  - **핵심 코드:** [v3.svelte.ts:3725-3788](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L3725-L3788), [5413-5453](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5413-L5453)
  - **원인 및 영향:** `risuFetch`가 `hostCallSignal`을 전달하지 않아 `terminate()`에도 중단되지 않으며, `Blob.arrayBuffer()` 경유·1초 `onUnload` 대기·채팅 인스턴스 해제 후에도 외부 네트워크 요청이 디스패치된다.
  - **상세:** [Wave 2 `W2-D2`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d2-w2-s3-d2--p2--confirmed-narrower-w2-refuter-2--risufetch-중단-신호-미전달-및-nativefetchrisufetch-언로드채팅-인스턴스-해제-후-디스패치-누락)

- **`W2-D3`** (`confirmed`) — **플러그인 DOM 이벤트·IPC 콜백 미처리 거부 및 지연 키 이벤트의 해제·`terminalNoticeShown` 무시**
  - **핵심 코드:** [v3.svelte.ts:582-599](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L582-L599), [622-631](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L622-L631), [5090-5096](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5090-L5096)
  - **원인 및 영향:** 게스트 콜백 거부에 `.catch()`가 없어 전역 `alertError` 모달을 띄우며, 0~99 ms 지연 키 타이머가 `removeEventListener`·언로드·`terminalNoticeShown` 래치 후에도 취소·재검사 없이 게스트로 전달된다.
  - **상세:** [Wave 2 `W2-D3`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d3-w2-s3-d4--p2--confirmed-w2-refuter-2--플러그인-dom-이벤트ipc-채널-콜백의-미처리-프로미스-거부-및-지연-키-이벤트의-해제terminalnoticeshown-무시)

- **`W2-D4`** (`confirmed`) — **`risu-set-character-info`가 필드 값 타입 검증을 생략해 캐릭터 이름 삭제 및 잘못된 타입 영속화 유발**
  - **핵심 코드:** [shared/mcp/risuaccess/characters.ts:625-660](../../../../shared/mcp/risuaccess/characters.ts#L625-L660)
  - **원인 및 영향:** 키 화이트리스트만 검사하고 값 타입을 검증하지 않아 서버 경로는 비문자열 `name`을 `""`로 지우고 비정상 `desc`/`alternateGreetings` 등을 저장하며, 탭 경로는 `name: 123`·`firstMessage: null`까지 원본 그대로 저장한다(`D4`).
  - **상세:** [Wave 2 `W2-D4`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d4-w2-s4-d1--p2--confirmed-w2-refuter-2--risu-set-character-info가-필드-값-타입-검증을-생략해-캐릭터-이름-삭제-및-잘못된-타입-영속화-유발)

- **`W2-D5`** (`confirmed, narrower`) — **제로 폭 문자(`U+200B`–`U+200D`) 부분 편집 선택이 `{ start: 0, end: NaN }`을 반환해 저장 시 선두에 텍스트 삽입**
  - **핵심 코드:** [partialEdit.ts:534-543](../../../../src/ts/parser/partialEdit.ts#L534-L543), [583-589](../../../../src/ts/parser/partialEdit.ts#L583-L589), [900-902](../../../../src/ts/parser/partialEdit.ts#L900-L902)
  - **원인 및 영향:** `.trim()`이 제거하지 않는 제로 폭 문자 선택이 정규화 후 빈 문자열이 되면서 `end: NaN`을 반환해, 빈 편집창이 열리고 저장 시 원문 맨 앞에 텍스트를 무음 삽입한다.
  - **상세:** [Wave 2 `W2-D5`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d5-w2-s5-d1--p2--confirmed-narrower-w2-refuter-1--제로-폭-문자u200bu200d-부분-편집-선택이--start-0-end-nan-을-반환해-저장-시-선두에-텍스트-삽입)

- **`W2-D6`** (`confirmed`) — **슬래시 명령(`command.ts`)이 `await resolveEffectiveCharacterOrAlert(ref)` 이후 및 `ref === null`에서 `currentChat` 가드를 누락함**
  - **핵심 코드:** [command.ts:94-107](../../../../src/ts/process/command.ts#L94-L107), [157-204](../../../../src/ts/process/command.ts#L157-L204)
  - **원인 및 영향:** 핀된 채팅 버전 스냅샷 로드 중 채팅이 삭제·교체되면 7개 슬래시 명령(`/comment`, `/cut`, `/del`, `/send`, `/sendas`)이 조용히 소비되지 않고 `TypeError`/원시 오류를 던진다(`D1`).
  - **상세:** [Wave 2 `W2-D6`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d6-w2-s7-d1--p2--confirmed-w2-refuter-1--슬래시-명령commandts이-await-resolveeffectivecharacteroralertref-이후-및-ref--null에서-currentchat-가드를-누락함)

- **`W2-D7`** (`confirmed`) — **`BookmarkList.svelte`가 `mergeChatMeta` 대신 `setChatMeta`로 `bookmarkNames` 맵 전체를 덮어씀 (`D4`)**
  - **핵심 코드:** [BookmarkList.svelte:133](../../../../src/lib/Others/BookmarkList.svelte#L133), [145-147](../../../../src/lib/Others/BookmarkList.svelte#L145-L147)
  - **원인 및 영향:** `CHAT_META_MERGE_KEYS`에 지정된 `bookmarkNames`를 전체 맵 `set`으로 덮어써, 다중 탭·기기에서 동시에 추가·개명한 다른 북마크 이름이 무음 유실된다(`D4`).
  - **상세:** [Wave 2 `W2-D7`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d7-w2-s1-d1--p2--confirmed-w2-refuter-1--bookmarklistsvelte가-mergechatmeta-대신-setchatmeta로-bookmarknames-맵-전체를-덮어씀-d4)

- **`W2-D8`** (`confirmed`) — **`BookmarkList.svelte`가 `await alertInput`·`ensureChatWindowLoaded` 이후 `isActiveChat(ref)` 및 북마크 존재 검사를 누락함 (`D7`/`D1`)**
  - **핵심 코드:** [BookmarkList.svelte:46-54](../../../../src/lib/Others/BookmarkList.svelte#L46-L54), [125-135](../../../../src/lib/Others/BookmarkList.svelte#L125-L135)
  - **원인 및 영향:** 이름 변경 대화상자 대기 중 채팅 휴지통 이동 또는 북마크 삭제가 발생하면 휴지통 채팅에 일반 쓰기를 큐잉하거나 삭제된 북마크 ID에 고아 `bookmarkNames` 항목을 기록한다.
  - **상세:** [Wave 2 `W2-D8`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d8-w2-s1-d2--p2--confirmed-w2-refuter-1--bookmarklistsvelte가-await-alertinputensurechatwindowloaded-이후-isactivechatref-및-북마크-존재-검사를-누락함-d7d1)

- **`W2-D9`** (`confirmed`) — **`PromptCacheInspectorModal.svelte`가 확인 다이얼로그 이후 라이브 `request.chatRef`를 읽고 `loadList()`에 중단·신선도 가드를 누락함**
  - **핵심 코드:** [PromptCacheInspectorModal.svelte:249-263](../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L249-L263), [440-452](../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L440-L452), [778-781](../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L778-L781)
  - **원인 및 영향:** 확인 대기 중 `request` 교체 시 타 채팅 스냅샷을 삭제하며, 단일 채팅에서도 느린 Refresh 응답이 Clear Snapshots 완료 후 삭제된 스냅샷을 UI에 부활시킨다(`D1`).
  - **상세:** [Wave 2 `W2-D9`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d9-w2-s1-d3--p2--confirmed-w2-refuter-1--promptcacheinspectormodalsvelte가-확인-다이얼로그-이후-라이브-requestchatref를-읽고-loadlist에-중단신선도-가드를-누락함)

- **`W2-D10`** (`confirmed`) — **`GridCatalog.svelte` 휴지통 탭이 `trashTime` 가드 없는 `changeChar`로 휴지통 캐릭터를 열고 새 채팅을 생성함**
  - **핵심 코드:** [GridCatalog.svelte:330-342](../../../../src/lib/Others/GridCatalog.svelte#L330-L342), [characters.ts:1187-1202](../../../../src/ts/characters.ts#L1187-L1202), [selection.svelte.ts:163-177](../../../../src/ts/storage/selection.svelte.ts#L163-L177)
  - **원인 및 영향:** 휴지통 탭에서 일반 캐릭터 아바타 클릭 시 복원 없이 선택·진입되고 채팅이 없으면 `"Chat 1"`까지 새로 생성된다.
  - **상세:** [Wave 2 `W2-D10`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-d10-w2-s1-d4--p2--confirmed-w2-refuter-1--gridcatalogsvelte-휴지통-탭이-trashtime-가드-없는-changechar로-휴지통-캐릭터를-열고-새-채팅을-생성함)

#### Wave 3 — 프로세스·채팅/리소스 스토어·초안 저널·공유 모듈·서버 HTTP/잡 (5건)

- **`W3-D1`** (`confirmed`) — **거절·격리된 신규 채팅 생성을 폐기(Discard)하면 저장 불가 유령 채팅이 남아 후속 편집 유실 및 `flushResources()` 영구 거부 발생**
  - **핵심 코드:** [chatStore.svelte.ts:6484-6500](../../../../src/ts/storage/chatStore.svelte.ts#L6484-L6500), [8718-8740](../../../../src/ts/storage/chatStore.svelte.ts#L8718-L8740), [7084-7092](../../../../src/ts/storage/chatStore.svelte.ts#L7084-L7092)
  - **원인 및 영향:** 미커밋 채팅(`revision === undefined`)에 대해 `removeRemoteChat`이 제거를 건너뛰어 배너만 해제된 유령 채팅이 남고, 후속 편집이 영구 미전송·유실되며 `flushResources()`가 매번 10회 시도 후 거부되어 휴지통·버전·백업까지 연쇄 차단된다(`D1`/`D4`).
  - **상세:** [Wave 3 `W3-D1`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d1-w3-s2-d1--p2--confirmed-w3-refuter-2--거절격리된-신규-채팅-생성을-폐기discard하면-저장-불가-유령-채팅이-남아-후속-편집-유실-및-flushresources-영구-거부-발생)

- **`W3-D2`** (`confirmed`) — **잡 소켓 `sendResource`가 `snapshot = false`로 호출되어 `4 MiB` 초과 비-잡-채팅 리소스 전송 직후 WebSocket 강제 종료 및 무한 재연결 루프 발생**
  - **핵심 코드:** [server/src/jobs/generationJobs.ts:1318-1333](../../../../server/src/jobs/generationJobs.ts#L1318-L1333), [1366-1395](../../../../server/src/jobs/generationJobs.ts#L1366-L1395), [3468-3482](../../../../server/src/jobs/generationJobs.ts#L3468-L3482)
  - **원인 및 영향:** `bytesAfterSnapshot`이 장전되지 않아 `4 MiB` 초과 `characters`/`personas`/보조 `chats` 전송 직후 `stage`·`terminal` 프레임에서 `ws.terminate()`가 실행되고, 재연결 시 선행 `handoff`가 재시도 카운터를 초기화해 잡 종료까지 무한 재연결 루프에 빠진다.
  - **상세:** [Wave 3 `W3-D2`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d2-w3-s7-d1--p2--confirmed-w3-refuter-1--잡-소켓-sendresource가-snapshot--false로-호출되어-4-mib-초과-비-잡-채팅-리소스-전송-직후-websocket-강제-종료-및-무한-재연결-루프-발생)

- **`W3-D3`** (`confirmed`) — **`draftJournal.putComposer`가 트랜잭션 커밋 전에 메모리 `handoffs`/`memoryDrafts`를 먼저 삭제해 takeover 실패·스킵 시 초안과 인레이 클레임 유실**
  - **핵심 코드:** [draftJournal.ts:2108-2145](../../../../src/ts/storage/draftJournal.ts#L2108-L2145), [composerDrafts.svelte.ts:137-153](../../../../src/ts/process/composerDrafts.svelte.ts#L137-L153)
  - **원인 및 영향:** `composerTransaction` 진입 전 메모리 폴백을 먼저 지워, `"skipped"`/`"failed"`/`"stale"` 시 IDB 사본은 보존되면서 메모리 사본과 첨부 인레이 클레임이 영구 소실된다.
  - **상세:** [Wave 3 `W3-D3`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d3-w3-s4-d1--p2--confirmed-w3-refuter-2--draftjournalputcomposer가-트랜잭션-커밋-전에-메모리-handoffsmemorydrafts를-먼저-삭제해-takeover-실패스킵-시-전송-초안과-인레이-클레임-유실)

- **`W3-D4`** (`confirmed, narrower`) — **`SECRET_QUERY_FIELDS`가 하이픈 쿼리 키(`api-key`, `x-api-key`)를 누락해 로그·리포트·백업에 URL 자격 증명 평문 유출 (`S4`)**
  - **핵심 코드:** [shared/logRedaction.ts:19-36](../../../../shared/logRedaction.ts#L19-L36), [42-61](../../../../shared/logRedaction.ts#L42-L61)
  - **원인 및 영향:** Azure OpenAI·MCP 등의 `?api-key=`·`?x-api-key=` 쿼리 키가 MCP 콘솔, 페치 로그, 설정 리포트, 업스트림 백업, 서버 요청 이력, 임베딩 오류 로그, 캐시 다이제스트 7개 경로에서 평문 노출된다(`W2-D17`의 `x-goog-api-key`와 상호 보완).
  - **상세:** [Wave 3 `W3-D4`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d4-w3-s5-d1--p2--confirmed-narrower-w3-refuter-2--secret_query_fields가-하이픈-쿼리-키api-key-x-api-key를-누락해-mcp페치-로그설정-리포트업스트림-내보내기서버-이력에-url-자격-증명이-평문-유출됨-s4)

- **`W3-D5`** (`confirmed`) — **ComfyUI 출력 조회가 `flatMap(o => o.images)[0]`을 사용해 비-이미지 출력 노드가 선행할 때 `TypeError`로 실패함**
  - **핵심 코드:** [stableDiff.ts:778-785](../../../../src/ts/process/stableDiff.ts#L778-L785), [802-805](../../../../src/ts/process/stableDiff.ts#L802-L805)
  - **원인 및 영향:** `ShowText`/`Display Any` 등 `images` 없는 노드 ID가 `SaveImage`보다 작으면 `flatMap`이 `undefined`를 선두에 남겨 완료된 이미지 생성 직후 `genImgInfo.filename` `TypeError`로 실패한다.
  - **상세:** [Wave 3 `W3-D5`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-d5-w3-s1-d3--p2--confirmed-w3-refuter-1--comfyui-출력-조회가-flatmapo--oimages0을-사용해-비-이미지-출력-노드가-선행할-때-완료된-생성이-typeerror로-실패함)

#### Wave 4 — 서버 라우트·데이터 스토어·프롬프트/로어/트리거·메모리·LLM 어댑터 (9건)

- **`W4-D1`** (`confirmed`) — **Gemini/Vertex `getGeneralJSONSchema`가 원시 JSON Schema 내 `null` 값에서 `TypeError` 크래시**
  - **핵심 코드:** [server/src/llm/jsonSchema.ts:147-165](../../../../server/src/llm/jsonSchema.ts#L147-L165), [server/src/llm/google.ts:575-581](../../../../server/src/llm/google.ts#L575-L581)
  - **원인 및 영향:** `typeof data[key] === "object"`가 `null`을 통과시켜 `Object.keys(null)`에서 크래시하므로 `"default": null`/`"const": null` 등 합법적 스키마가 업스트림 전송 전에 실패한다.
  - **상세:** [Wave 4 `W4-D1`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d1-w4-s7-d1--p2--confirmed-w4-refuter-1--geminivertex-getgeneraljsonschema가-원시-json-schema-내-null-값에서-typeerror로-크래시)

- **`W4-D2`** (`confirmed`) — **OpenAI Chat 스트리밍이 복수 SSE `usage` 청크마다 `reportUsage`를 호출해 토큰 사용량·비용을 중복 누적함**
  - **핵심 코드:** [server/src/llm/openAI/requests.ts:1202-1206](../../../../server/src/llm/openAI/requests.ts#L1202-L1206), [server/src/llm/requests.ts:618-626](../../../../server/src/llm/requests.ts#L618-L626), [shared/llm/usage.ts:186-200](../../../../shared/llm/usage.ts#L186-L200)
  - **원인 및 영향:** 타 어댑터와 달리 SSE 루프 안에서 매 `event.usage`마다 `reportUsage`를 호출해 `mergeTokenUsages`가 모든 청크를 합산, 토큰·`calls`·USD 비용이 `usage` 청크 수만큼 과다 집계된다.
  - **상세:** [Wave 4 `W4-D2`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d2-w4-s7-d3--p2--confirmed-w4-refuter-1--openai-chat-스트리밍이-복수-sse-usage-청크마다-reportusage를-호출해-토큰-사용량과-비용을-중복-누적함)

- **`W4-D3`** (`confirmed`) — **Anthropic 스트리밍·배치 제출·Bedrock 실패 경로가 `providerFailureOptions`·`failByServerError`를 누락함**
  - **핵심 코드:** [server/src/llm/anthropic.ts:1043-1048](../../../../server/src/llm/anthropic.ts#L1043-L1048), [632-663](../../../../server/src/llm/anthropic.ts#L632-L663), [488-499](../../../../server/src/llm/anthropic.ts#L488-L499), [server/src/llm/outer.ts:267-287](../../../../server/src/llm/outer.ts#L267-L287)
  - **원인 및 영향:** 영구 4xx 오류에서도 `db.requestRetrys`회 모두 재시도해 오류 피드백·폴백 전환이 지연되고, HTTP 529 과부하에서 과부하 백오프와 `antiServerOverloads` 보호가 누락된다.
  - **상세:** [Wave 4 `W4-D3`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d3-w4-s7-d2--p2--confirmed-w4-refuter-1--anthropic-스트리밍배치-제출bedrock-실패-경로가-providerfailureoptions와-failbyservererror를-누락함)

- **`W4-D4`** (`confirmed`) — **인자 없는 `@@position` 로어북 데코레이터가 `activateLore`에서 `TypeError`로 프롬프트 조립을 중단시킴**
  - **핵심 코드:** [shared/lore/activation.ts:585-594](../../../../shared/lore/activation.ts#L585-L594), [server/src/prompt/assemble.ts:1591-1593](../../../../server/src/prompt/assemble.ts#L1591-L1593)
  - **원인 및 영향:** 스캔 대상 로어북에 bare `@@position` 한 줄만 있어도 `arg[0].startsWith(...)`에서 미처리 `TypeError`가 발생해 전송·미리보기·`/test_lorebook` 전체가 실패한다.
  - **상세:** [Wave 4 `W4-D4`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d4-w4-s4-d1--p2--confirmed-w4-refuter-2--인자-없는-position-로어북-데코레이터가-activatelore에서-typeerror로-프롬프트-조립을-중단시킴)

- **`W4-D5`** (`confirmed`) — **`<|im_start|>`로 시작하지 않는 `chatML` 프롬프트 카드(UI 기본 빈 카드 포함)가 `assemblePrompt`를 크래시시킴**
  - **핵심 코드:** [server/src/prompt/assemble.ts:2034-2038](../../../../server/src/prompt/assemble.ts#L2034-L2038), [2757-2761](../../../../server/src/prompt/assemble.ts#L2757-L2761), [server/src/prompt/triggers.ts:151-159](../../../../server/src/prompt/triggers.ts#L151-L159)
  - **원인 및 영향:** `PromptSettings.svelte:44` 기본 생성 `{ type: "chatML", text: "" }` 등 `<|im_start|>` 미포함 카드에서 `parseChatML`이 `null`을 반환해 두 템플릿 패스 모두 `TypeError: prompts is not iterable`(HTTP 500)로 크래시한다.
  - **상세:** [Wave 4 `W4-D5`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d5-w4-s4-d2--p2--confirmed-w4-refuter-2--im_start로-시작하지-않는-chatml-프롬프트-카드ui-기본-빈-카드-포함가-assembleprompt를-크래시시킴)

- **`W4-D6`** (`confirmed`) — **`runEmotionMode` 서브모델 경로가 제거·미등록 감정 이력에 `NaN`(`JSON null`) `logit_bias`를 송신함**
  - **핵심 코드:** [server/src/prompt/postProcess.ts:173-196](../../../../server/src/prompt/postProcess.ts#L173-L196), [server/src/llm/openAI/requests.ts:518-524](../../../../server/src/llm/openAI/requests.ts#L518-L524)
  - **원인 및 영향:** 카드 편집·버전 핀 차이로 현재 `emotionImages`에 없는 감정이 이력에 남아 있으면 `undefined - modifier === NaN`이 JSON `null`로 직렬화되어 OpenAI 호환 엔드포인트에서 HTTP 400으로 거절된다.
  - **상세:** [Wave 4 `W4-D6`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d6-w4-s4-d3--p2--confirmed-w4-refuter-2--runemotionmode-서브모델-경로가-제거미등록-감정-이력에-nanjson-null-logit_bias를-송신함)

- **`W4-D7`** (`confirmed, narrower`) — **비스트리밍 자동 이어쓰기가 이전 라운드 토큰을 이중 합산해 `autoContinueMinTokens`를 조기 종료함**
  - **핵심 코드:** [server/src/prompt/runner.ts:2486-2501](../../../../server/src/prompt/runner.ts#L2486-L2501), [2589-2601](../../../../server/src/prompt/runner.ts#L2589-L2601), [2625](../../../../server/src/prompt/runner.ts#L2625)
  - **원인 및 영향:** 비스트리밍 이어쓰기에서 누적 전체 텍스트 `result`의 토큰에 `arg.usedContinueTokens`를 매 라운드 다시 더해 `autoContinueMinTokens`에 도달하기 전에 조기 중단된다(스트리밍 테일 하위 주장은 `promptTail.test.ts` 고정 계약으로 반박).
  - **상세:** [Wave 4 `W4-D7`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d7-w4-s4-d4--p2--confirmed-narrower-w4-refuter-2--비스트리밍-자동-이어쓰기auto-continue가-이전-라운드-토큰을-이중-합산해-autocontinuemintokens를-조기-종료함)

- **`W4-D8`** (`confirmed`) — **`assemblePrompt`가 `{{inlayeddata::id}}` 처리 후 어시스턴트 본문에서 리터럴 인레이 ID 부분 문자열을 무음 삭제함**
  - **핵심 코드:** [server/src/prompt/assemble.ts:2174-2226](../../../../server/src/prompt/assemble.ts#L2174-L2226)
  - **원인 및 영향:** 전체 마커 제거 후 루프 끝에서 `formatedChat.replace(inlay, "")`를 재실행해, 인레이 ID와 겹치는 어시스턴트 본문 단어(예: `"cat"`)를 모델 입력에서 무음 삭제한다.
  - **상세:** [Wave 4 `W4-D8`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d8-w4-s4-d5--p2--confirmed-w4-refuter-2--assembleprompt가-inlayeddataid-처리-후-어시스턴트-본문에서-리터럴-인레이-id-부분-문자열을-무음-삭제함)

- **`W4-D9`** (`confirmed, narrower`) — **분리 메모리 태스크 자동 챕터(`makeTaskChapter`)가 실행 중 휴지통 이동된 채팅에 `store.memory.appendRun` 쓰기·영수증 정리를 수행함 (`D7`)**
  - **핵심 코드:** [server/src/prompt/memory/memoryTasks.ts:1202-1253](../../../../server/src/prompt/memory/memoryTasks.ts#L1202-L1253), [server/src/prompt/memory/structured/chapters.ts:182-204](../../../../server/src/prompt/memory/structured/chapters.ts#L182-L204), [server/src/data/memoryStore.ts:1378](../../../../server/src/data/memoryStore.ts#L1378), [2071-2089](../../../../server/src/data/memoryStore.ts#L2071-L2089)
  - **원인 및 영향:** 커맨드 잡은 `chatHeld`로 차단되지만 분리 `memoryTasks`는 `chatHeld`가 없어 실행 중 휴지통 이동이 허용되며, `chapters.ts:195` `finally`와 `trashedAt IS NULL` 필터 없는 `memoryStore.appendRun`이 휴지통 채팅에 실패 행 쓰기·영수증 정리·`countWrite()` 증가를 수행한다(`D7`).
  - **상세:** [Wave 4 `W4-D9`](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-d9-w4-s5-d1--p2--confirmed-narrower-w4-refuter-1--분리-메모리-태스크-자동-챕터maketaskchapter가-실행-중-휴지통-이동된-채팅에-storememoryappendrun-쓰기영수증-정리를-수행함-d7)

---

## 아키텍처 불변식별 결함 분포 및 교차 Wave 연관 패턴

### `STRUCTURE.md` 핵심 불변식별 분포

| 불변식                            | 핵심 계약                                                        | 확정 결함 (대표 ID)                                                                                | 비고                                                        |
| --------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **`D1`**                          | 채팅 스토어 핀·`await` 경계 `Chat.id`/소유자·뷰 바인딩           | `W1-D3`, `W1-D4`, `W1-D7`, `W1-D14`, `W1-D18`, `W2-D6`, `W2-D8`, `W2-D9`, `W2-D29`, `W3-D1`        | `P2` 집중 최다 불변식(특히 `await` 경계 및 키 없는 UI)      |
| **`D2`**                          | 공유 타입·서버 정규화·선택 필드 null 안전성                      | `W1-D6`, `W4-D12`                                                                                  | `additionalAssets`·부분/고정 버전 `newGenData` 누락         |
| **`D4`**                          | 리비전·에포크·`ChatOp` 병합·외부 변이 검증·초안 저널             | `W1-D11`, `W2-D4`, `W2-D7`, `W2-D20`, `W3-D1`, `W3-D3`, `W3-D8`, `W3-D9`, `W3-D15`, `W3-D16`       | 다중 탭 병합(`bookmarkNames`), 유령 채팅, 저널 커밋 순서    |
| **`D7`**                          | 휴지통 채팅·캐릭터의 일반 쓰기·읽기·진입 차단                    | `W1-D2`, `W2-D8`, `W2-D10`, `W2-D13`, `W4-D9`                                                      | 탭 UI(`W1`/`W2`)부터 서버 SQLite(`W2-D13`/`W4-D9`)까지 분포 |
| **`S1`–`S4`**                     | 새니타이징(`S1`), `lowLevelAccess`(`S2`), 자격 증명 비출력(`S4`) | `W2-D17` (`S4`), `W3-D4` (`S4`)                                                                    | `S1`·`S2`·`S3` 치명 우회 0건; `S4` URL/헤더/Map 마스킹 공백 |
| **`U1`–`U5`**                     | 테마 토큰(`U1`), 알림(`U3`), `await` 전환(`U4`), 유효 카드(`U5`) | `W1-D28` (`U1`), `W1-D5`·`W1-D27`·`W1-D31` (`U3`), `W1-D3`·`W1-D4`·`W1-D7` (`U4`), `W3-D10` (`U5`) | `U5` 4라운드 경계 및 알림 취소/예외 처리 누락               |
| **`P1`/`P2`/`T2`/`D3`/`D5`/`D6`** | 서버 라우팅·자격 증명 격리·`shared/` 격리·철자·아카이브 그룹     | 신규 결함 0건                                                                                      | 전 4-Wave에서 핵심 플랫폼·공유 계층 불변식 정상 유지 확인   |

### 교차 Wave 주요 연관 클러스터 (통합 수정 권장)

1. **`S4` 로그·URL 레닥션 일괄 보강 (`W2-D17`, `W3-D4`, `W3-E3`):** `shared/logRedaction.ts`에 `risu-auth`·`ticket`·`x-goog-api-key`·`api-key`·`x-api-key`를 일괄 추가하고, `consoleOutput.ts`의 `Map` 마스킹을 보강하며, `redactBodyText`/`redactFormText`의 재귀 `JSON.parse` 및 $O(N^2)$ 재파싱을 함께 정리하는 것이 효율적이다.
2. **`D7` 휴지통 격리 풀스택 봉합 (`W1-D2`, `W2-D8`, `W2-D10`, `W2-D13`, `W4-D9`):** 탭에서는 `findChat(ref)` 호출 후 `isActiveChat(ref)`·`character.trashTime` 가드를 통일하고, 서버에서는 `chatStore.readRecentMessages`와 `memoryStore.appendRun` 쿼리에 `trashedAt IS NULL` 조건을 공통 추가해야 한다.
3. **`await` 경계 및 키 없는 Svelte 5 컴포넌트 (`W1-D3`, `W1-D4`, `W1-D7`, `W1-D8`, `W1-D11`, `W1-D12`, `W1-D48`, `W2-D6`, `W2-D9`, `W2-D21`, `W2-D24`, `W3-D10`):** 비동기 대화상자·로드 전후 `mounted`/`chatRef`/`chatOwnerToken`/`isScreenBusy`/`readOnly` 재확인 패턴과 `{#key}`·`{#each (...)}` 안정 키 적용을 공통 체크리스트로 정리할 수 있다.
4. **프롬프트 스냅샷·캐시 인스펙터 풀스택 (`W2-D9`, `W3-D18`, `W4-D10`, `W4-D21`):** UI 모달(`PromptCacheInspectorModal`), 공유 diff 분석기(`shared/promptCacheDiff.ts`), 서버 SQLite 스토어(`promptSnapshots.ts` 256바이트 절단), 라우트 병합 정렬(`routes/promptSnapshots.ts`) 4개 계층의 결함을 한 번에 정비할 수 있다.
5. **부분 편집(`PartialEdit`) 풀스택 (`W1-D32`, `W1-E2`, `W2-D5`, `W2-E5`):** UI 플로팅 버튼 정리·문서 수준 이벤트 위임과 `partialEdit.ts`의 제로 폭 빈 정규화 가드·2단계 앵커 쌍 예산 상한을 함께 개선하면 정확성과 성능을 동시에 해결한다.
6. **Structured Memory UI·서버 일괄 정비 (`W1-D11`, `W1-D12`, `W1-D48`, `W1-D49`, `W1-E1`, `W1-E6`~`W1-E9`, `W4-D9`, `W4-D14`~`W4-D16`, `W4-D18`, `W4-D26`, `W4-E6`):** 패널의 확인 후 펜스 가드·그래프/매트릭스 성능과 서버의 `appendRun` `D7`·`rewindPageHeadings` 상한/유일성·`mergedPages` 잠금 보호·`changeEntry` 링크 변경 감지·`relationship-standings` 별칭·`retrieve.ts` 비교기 최적화를 연계 처리할 수 있다.
7. **LLM 어댑터·프롬프트 파이프라인 정비 (`W3-D2`, `W3-D19`, `W4-D1`~`W4-D8`, `W4-D12`, `W4-D17`, `W4-D27`):** Gemini 스키마 `null` 가드, OpenAI SSE 종료 시 단일 `reportUsage` 보고 및 도구 루프 중단/비정형 가드, Anthropic 비-200 실패 분류 통일, `assemblePrompt`의 `@@position`/`chatML`/`{{inlayeddata}}`/`newGenData` 가드 및 비스트리밍 Auto-continue 토큰 회계를 일괄 정비할 수 있다.

---

## 전체 `P3` 결함 빠른 색인 (96건)

### Wave 1 `P3` 결함 (37건)

| ID       | 판정                  | 핵심 위치                                                                                                                  | 1줄 요약                                                                                                 | 상세                                                                                                   |
| -------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `W1-D13` | `confirmed, narrower` | [CustomBackgroundToggle.svelte:13-26](../../../../src/lib/Setting/Pages/Display/CustomBackgroundToggle.svelte#L13-L26)     | 배경 업로드 전 센티넬 `"-"` 선기록·`try/catch`/취소 누락으로 실패 시 고착·늦은 완료 덮어쓰기 (P2→P3)     | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D14` | `confirmed, narrower` | [Chat.svelte:13](../../../../src/lib/ChatScreens/Chat.svelte#L13)                                                          | 일부 속성·콜백이 행 `displayedChat` 대신 `selectedChat()`을 읽는 잠재 `D1` 계약 위반 (P2→P3)             | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D15` | `confirmed`           | [TriggerV2List.svelte:161](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L161)                                 | Deprecated `v2GetLorebookCount` 편집 폼 분기 누락으로 `outputVar` 편집 불가 (P2→P3)                      | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D16` | `confirmed, narrower` | [TriggerV2List.svelte:1689](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1689)                               | 기형 이펙트 배열에서 `Alt+Arrow` 스왑·`deleteEffect`의 `v2Else`/`v2Header` 가드 누락 (P2→P3)             | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D17` | `confirmed, narrower` | [MemorySettings.svelte:163-166](../../../../src/lib/Setting/Pages/MemorySettings.svelte#L163-L166)                         | `estimateMaxMemoryRatio`가 `await` 이후 로어·응답 토큰을 읽어 반응성 추적 누락 및 음수 미가드            | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D18` | `confirmed`           | [PluginSettings.svelte:660-670](../../../../src/lib/Setting/Pages/PluginSettings.svelte#L660-L670)                         | 플러그인 제거 시 중복 행 존재에도 활성 프로바이더 초기화, 보조 모델 프로필의 제거 프로바이더 잔류        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D19` | `confirmed`           | [PopupList.svelte:36-43](../../../../src/lib/UI/PopupList.svelte#L36-L43)                                                  | `onMount`의 `await sleep(0)` 뒤 언마운트 가드 없이 `document` `click` 리스너 등록으로 영구 누수          | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#refuter-프로브로-검증하향된-p3-결함-7건) |
| `W1-D20` | `confirmed`           | [botpreset.svelte:408-413](../../../../src/lib/Setting/botpreset.svelte#L408-L413)                                         | 중첩 `role="button"` 4개가 `Enter` 버블링 차단 및 `Space` 처리를 누락                                    | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s1-4건)                               |
| `W1-D21` | `confirmed`           | [Settings.svelte:317](../../../../src/lib/Setting/Settings.svelte#L317)                                                    | 비반응형 `window.innerWidth >= 700` 읽기로 리사이즈 시 라우터 `wideSettings()`와 레이아웃 불일치         | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s1-4건)                               |
| `W1-D22` | `confirmed`           | [vi.ts:545](../../../../src/lang/vi.ts#L545)                                                                               | 베트남어 인레이 문구 `${count}` 오타로 치환 후 리터럴 `$` 잔류                                           | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s1-4건)                               |
| `W1-D23` | `confirmed`           | [de.ts:72](../../../../src/lang/de.ts#L72)                                                                                 | 비영어 도움말 5개 로케일에서 `{{solt::content}}`·`{{usuario}}`·`{{audio::<...}}` 등 CBS 토큰 손상        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s1-4건)                               |
| `W1-D24` | `confirmed`           | [ModuleSettings.svelte:186-198](../../../../src/lib/Setting/Pages/Module/ModuleSettings.svelte#L186-L198)                  | MCP 모듈에 캐릭터 변환 버튼 노출 및 `try/catch` 미감싸기로 클릭 시 미처리 거부                           | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s2-3건)                               |
| `W1-D25` | `confirmed`           | [translationSettingsData.ts:315-326](../../../../src/ts/setting/translationSettingsData.ts#L315-L326)                      | 번역 캐시 임포트가 JSON `null`을 걸러내지 않아 `Object.entries(null)` `TypeError` 노출                   | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s2-3건)                               |
| `W1-D26` | `confirmed, narrower` | [ImageGenerationSettings.svelte:50-60](../../../../src/lib/Setting/Pages/ImageGenerationSettings.svelte#L50-L60)           | `uploadImage()`가 `await saveAsset(...)`를 `try/catch`/`alertError` 없이 호출                            | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s2-3건)                               |
| `W1-D27` | `confirmed`           | [SettingsExportButtons.svelte:42-47](../../../../src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte#L42-L47)      | 비-HTTPS·클립보드 거부 시 `clipboard.writeText` 예외로 다운로드 완료 알림(`U3`) 누락                     | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s3-5건)                               |
| `W1-D28` | `confirmed`           | [StorageCleanup.svelte:124-126](../../../../src/lib/Setting/Pages/Storage/StorageCleanup.svelte#L124-L126)                 | 존재하지 않는 `bg-bg-selected` 오타 클래스 사용으로 선택 배경 미적용(`U1`)                               | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s3-5건)                               |
| `W1-D29` | `confirmed`           | [TrafficPanel.svelte:68-74](../../../../src/lib/Setting/Pages/Advanced/TrafficPanel.svelte#L68-L74)                        | `refresh()` 시퀀스 가드 부재로 느린 응답이 `clear()` 이후 목록을 되살림                                  | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s3-5건)                               |
| `W1-D30` | `confirmed`           | [PluginSettings.svelte:461-474](../../../../src/lib/Setting/Pages/PluginSettings.svelte#L461-L474)                         | 행 내부 링크·업데이트·토글 버튼의 `stopPropagation()` 누락으로 파라미터 서랍 오작동                      | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s3-5건)                               |
| `W1-D31` | `confirmed`           | [PromptPresetSettings.svelte:638-665](../../../../src/lib/Setting/Pages/PromptPresetSettings.svelte#L638-L665)             | 프리셋 아이콘 업로드 시 `img.decode()` `catch` 및 `getContext("2d")` null 가드 누락(`U3`)                | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s3-5건)                               |
| `W1-D32` | `confirmed`           | [PartialEditController.svelte:182-197](../../../../src/lib/ChatScreens/PartialEditController.svelte#L182-L197)             | 부분 편집 설정 비활성 시 이미 떠 있는 플로팅 편집/삭제 버튼 미숨김                                       | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s4-2건)                               |
| `W1-D33` | `confirmed`           | [Chat.svelte:1240-1259](../../../../src/lib/ChatScreens/Chat.svelte#L1240-L1259)                                           | 재번역·제안 리롤 확인 후 `chatOwnerToken` 미검사 및 제안 조기 반환 시 기존 목록 선삭제                   | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s4-2건)                               |
| `W1-D34` | `confirmed, narrower` | [RegexList.svelte:33-54](../../../../src/lib/SideBars/Scripts/RegexList.svelte#L33-L54)                                    | `RegexList` 지연 Sortable 재생성 미가드 및 `SideChatList` 드래그 중 폴더 변경 시 `undefined` 삽입        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D35` | `confirmed`           | [Sidebar.svelte:234-240](../../../../src/lib/SideBars/Sidebar.svelte#L234-L240)                                            | `inserter`/`createFolder`의 `getFolderIndex === -1` 미검사로 드래그 중 폴더 변경 시 `TypeError`          | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D36` | `confirmed`           | [DevTool.svelte:97](../../../../src/lib/SideBars/DevTool.svelte#L97)                                                       | Autopilot 임포트·미리보기 본문의 `JSON.parse` 예외 처리 누락                                             | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D37` | `confirmed`           | [DropList.svelte:16-28](../../../../src/lib/SideBars/DropList.svelte#L16-L28)                                              | 길이 1 배열에서 Up/Down 클릭 시 `undefined` 원소로 배열 오염                                             | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D38` | `confirmed`           | [TriggerV2List.svelte:502-532](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L502-L532)                        | 모드 복원 `$effect`의 중첩 `setTimeout` 미정리로 빠른 전환 시 최신 선택 덮어쓰기                         | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D39` | `confirmed`           | [CharConfig.svelte:1362](../../../../src/lib/SideBars/CharConfig.svelte#L1362)                                             | `getVOICEVOXVoices()` 및 `{#await}` 예외 처리 누락으로 연결 실패·잘못된 URL 시 미처리 거부               | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D40` | `confirmed`           | [Sidebar.svelte:339-347](../../../../src/lib/SideBars/Sidebar.svelte#L339-L347)                                            | `querySelector`의 `CSS.escape(characterId)` 누락 및 100 ms 타이머 언마운트 미정리                        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s5-7건)                               |
| `W1-D41` | `confirmed`           | [OptionalInput.svelte:15-17](../../../../src/lib/UI/GUI/OptionalInput.svelte#L15-L17)                                      | 불리언 모드 True/False 버튼이 모두 토글(`!value`)에 연결되어 동일 버튼 클릭 시 반전                      | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D42` | `confirmed`           | [tag-manager-modal.svelte:51-54](../../../../src/lib/Others/HypaV3Modal/tag-manager-modal.svelte#L51-L54)                  | "Add New Tag"와 인라인 "Edit Tag" 입력란이 동일 `editingTag` 상태 공유                                   | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D43` | `confirmed`           | [modal-header.svelte:53-73](../../../../src/lib/Others/HypaV3Modal/modal-header.svelte#L53-L73)                            | `toggleSearch()`가 `await tick()` 뒤 `searchState` null 가드 없이 역참조                                 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D44` | `confirmed`           | [PlaygroundMCP.svelte:16](../../../../src/lib/Playground/PlaygroundMCP.svelte#L16)                                         | `JSON.parse(toolInputs[tool.name])` 예외 처리 누락 및 `refresh()` 오류·중복 가드 누락                    | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D45` | `confirmed`           | [PlaygroundSubtitle.svelte:253-255](../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L253-L255)                    | Whisper 모드 `audio/wav` 하드코딩으로 비디오 미리보기 파손 및 `webVttToSrt` 주석 블록 `TypeError`        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D46` | `confirmed`           | [RealmMain.svelte:46-53](../../../../src/lib/UI/Realm/RealmMain.svelte#L46-L53)                                            | 임포트 취소 빈 문자열 호출·잘못된 URL `TypeError`, `getHub()` 시퀀스 가드 및 메뉴 `stopPropagation` 누락 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D47` | `confirmed`           | [RealmPopUp.svelte:28-36](../../../../src/lib/UI/Realm/RealmPopUp.svelte#L28-L36)                                          | 다이얼로그 카드·배지 버튼 `stopPropagation()` 누락으로 내부 클릭 시 팝업 즉시 종료                       | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s6-7건)                               |
| `W1-D48` | `confirmed`           | [StructuredMemoryPanel.svelte:603-627](../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L603-L627) | `pressChoice`/`pressRun` 확인 후 `mounted`/`identity`/`readOnly` 재검사 누락                             | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s7-2건)                               |
| `W1-D49` | `confirmed`           | [TimelineTab.svelte:469-496](../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L469-L496)                     | `readStory()`가 409 `changed` 시 재시도 없이 영구 실패 상태로 고정                                       | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#w1-s7-2건)                               |

### Wave 2 `P3` 결함 (27건)

| ID       | 판정                  | 핵심 위치                                                                                                  | 1줄 요약                                                                                                   | 상세                                                                                                           |
| -------- | --------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `W2-D11` | `confirmed, narrower` | [v3.svelte.ts:835](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L835)                                     | `makeMenuUnloadCallback`이 객체 동일성 대신 `id`만으로 제거해 단독 언로드 시 타 플러그인 항목 삭제 (P2→P3) | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D12` | `confirmed`           | [factory.ts:199-219](../../../../src/ts/plugins/apiV3/factory.ts#L199-L219)                                | `collectTransferables` 순환 참조·중복 `ArrayBuffer` 미처리 및 동기 실패 시 `pendingRequests` 누수          | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D13` | `confirmed, narrower` | [server/src/data/chatStore.ts:1936-1938](../../../../server/src/data/chatStore.ts#L1936-L1938)             | `readRecentMessages`(MCP `risu-get-chat-history`)가 `trashedAt`을 무시해 휴지통 채팅 메시지 반환(`D7`)     | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D14` | `confirmed`           | [shared/cbs/evaluator.ts:784](../../../../shared/cbs/evaluator.ts#L784)                                    | `stackType = Uint8Array(512)` 경계 검사 부재로 깊이 512 이상 CBS 블록 무음 손상·분기 유출                  | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D15` | `confirmed`           | [shared/cbs/calc.ts:61](../../../../shared/cbs/calc.ts#L61)                                                | `parseFloat(token) \|\| token === "0"` 판별로 `0.0`·`-0`·`00`·`.0`·`0e5` 토큰이 탈락해 `NaN`/오비교        | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D16` | `confirmed`           | [shared/cbs/registry.ts:2348-2358](../../../../shared/cbs/registry.ts#L2348-L2358)                         | 2인자 `{{codeblock::lang::code}}` 선이스케이프 후 렌더러 재이스케이프로 이중 HTML 엔티티 출력              | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D17` | `confirmed`           | [shared/logRedaction.ts:5-36](../../../../shared/logRedaction.ts#L5-L36)                                   | `risu-auth`·`ticket`·`x-goog-api-key` 레닥션 누락 및 `consoleOutput.ts` `Map` 비밀 값 미마스킹(`S4`)       | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D18` | `confirmed`           | [storedTranslation.svelte.ts:468-474](../../../../src/ts/translator/storedTranslation.svelte.ts#L468-L474) | 409 `staleEditedTranslation` 확인 재귀 호출이 새 `handEdit`을 재캡처해 동시 수동 편집을 `force` 덮어씀     | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건) |
| `W2-D19` | `confirmed`           | [AlertComp.svelte:1180](../../../../src/lib/Others/AlertComp.svelte#L1180)                                 | 브랜치 모달 닫기 버튼 `z-50` → `x-50` 오타로 툴팁·노드 뒤에 가려짐                                         | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D20` | `confirmed`           | [ChatCheckpointsDialog.svelte:189-195](../../../../src/lib/Others/ChatCheckpointsDialog.svelte#L189-L195)  | 미로드 채팅 체크포인트 로드 대기 중 리비전 설치 시 `loadChangedConfirm` 경고 생략(`D4`)                    | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D21` | `confirmed`           | [HypaV3Modal.svelte:170-184](../../../../src/lib/Others/HypaV3Modal.svelte#L170-L184)                      | 채팅 전환 시 진행 중 `bulkResummaryRequest` 미중단으로 이전 채팅 결과 알림이 새 채팅 위에 노출             | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D22` | `confirmed`           | [PromptDiffModal.svelte:1275-1293](../../../../src/lib/Others/PromptDiffModal.svelte#L1275-L1293)          | Diff/Format/View 라디오 `<input class="hidden">` 사용으로 키보드 Tab 접근 불가                             | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D23` | `confirmed`           | [PromptDiffModal.svelte:24-27](../../../../src/lib/Others/PromptDiffModal.svelte#L24-L27)                  | 동적 `import("diff")` 실패 시 미처리 거부 및 실패 프로미스 영구 캐시                                       | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D24` | `confirmed`           | [ChatList.svelte:17-23](../../../../src/lib/Others/ChatList.svelte#L17-L23)                                | 키 없는 `{#each chats}` 편집 입력 전이 위험 및 `currentCharacter` null 가드 누락                           | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s1-6건)                               |
| `W2-D25` | `confirmed`           | [characterCards.ts:181-191](../../../../src/ts/characterCards.ts#L181-L191)                                | 드롭 임포트 확장자 대소문자 구분으로 `.PNG`/`.CHARX`/`.JSON` 거절 및 `imports` 카운터 오증가               | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s2-4건)                               |
| `W2-D26` | `confirmed`           | [characterCards.ts:1319-1331](../../../../src/ts/characterCards.ts#L1319-L1331)                            | 쉼표 없는 `data:` URI에서 `b64.length` 미처리 `TypeError`로 V3 카드 임포트 전체 중단                       | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s2-4건)                               |
| `W2-D27` | `confirmed`           | [characterCards.ts:1218](../../../../src/ts/characterCards.ts#L1218)                                       | 초상화 없는 V3 JSON의 선행 `ccdefault:` 에셋이 `undefined` 저장 후 내보내기 시 `TypeError`                 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s2-4건)                               |
| `W2-D28` | `confirmed`           | [characterCards.ts:2472-2486](../../../../src/ts/characterCards.ts#L2472-L2486)                            | `downloadRisuHub` 레거시 JSON이 `extensions` 생략 카드에서 `TypeError`로 실패                              | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s2-4건)                               |
| `W2-D29` | `confirmed`           | [v3.svelte.ts:4243-4260](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4243-L4260)                        | `parseRisuChat`이 `pinChat(ref)` 없이 `ensureChatLoaded`를 호출해 LRU 축출 경합 노출(`D1`)                 | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s3-1건)                               |
| `W2-D30` | `confirmed`           | [src/ts/process/mcp/risuaccess/host.ts:165](../../../../src/ts/process/mcp/risuaccess/host.ts#L165)        | RisuAccess 탭·서버 동의 문구 `.replace` 문자열 직접 전달로 `$&`/`$'` 등 특수 패턴 왜곡                     | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s4-4건)                               |
| `W2-D31` | `confirmed`           | [mcplib.ts:900-913](../../../../src/ts/process/mcp/mcplib.ts#L900-L913)                                    | 탭 MCP OAuth 로그인 HTTP 200 응답에서 `access_token` 문자열 유효성 검증 누락                               | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s4-4건)                               |
| `W2-D32` | `confirmed`           | [mcplib.ts:482-500](../../../../src/ts/process/mcp/mcplib.ts#L482-L500)                                    | 탭 `MCPClient` 비정상 Content-Type·상태 오류 응답에서 `response.body?.cancel()` 누락 (Med→P3)              | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s4-4건)                               |
| `W2-D33` | `confirmed`           | [filesystemclient.ts:590-593](../../../../src/ts/process/mcp/filesystemclient.ts#L590-L593)                | `FileSystemClient` 쓰기·복사 예외 시 `writable.abort()` 누락으로 스왑 파일·잠금 잔류 (Med→P3)              | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s4-4건)                               |
| `W2-D34` | `confirmed`           | [translator.ts:125](../../../../src/ts/translator/translator.ts#L125)                                      | 동시 DeepLX 번역 일괄 중단 시 `waitTrans` 슬롯이 마지막 1건만 환불되어 유령 대기 누적                      | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s6-3건)                               |
| `W2-D35` | `confirmed`           | [browserLog.ts:132-150](../../../../src/ts/diagnostics/browserLog.ts#L132-L150)                            | 외부 `console` 래퍼 개입 후 로그 재활성화 시 `wrapper1`·`wrapper2` 이중 기록                               | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s6-3건)                               |
| `W2-D36` | `confirmed`           | [translator.ts:385](../../../../src/ts/translator/translator.ts#L385)                                      | DeepL/DeepLX 오류 객체 `"[object Object]"` 문자열화 및 HTTP 200 응답 형태 미검증 `TypeError`               | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s6-3건)                               |
| `W2-D37` | `confirmed`           | [modules.ts:243-257](../../../../src/ts/process/modules.ts#L243-L257)                                      | `readModule` 에셋 루프 버퍼 경계 검사 누락으로 잘린 `.risum`에서 미처리 `RangeError` 전파                  | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#w2-s7-1건)                               |

### Wave 3 `P3` 결함 (14건)

| ID       | 판정                  | 핵심 위치                                                                                               | 1줄 요약                                                                                                         | 상세                                                                                                           |
| -------- | --------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `W3-D6`  | `confirmed, narrower` | [transformers.ts:132-163](../../../../src/ts/process/transformers.ts#L132-L163)                         | `runEmbedding` 전환 시 실행 중 파이프라인 조기 `dispose()` 및 중첩 로드 파이프라인 누수 (P2→P3)                  | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#refuter-프로브로-검증하향된-p3-결함-5건) |
| `W3-D7`  | `confirmed, narrower` | [transformers.ts:27](../../../../src/ts/process/transformers.ts#L27)                                    | `runVITS` 모델 전환·중첩 로드 시 이전 `TextToAudioPipeline.dispose()` 누락 및 `tfMap` 누적 (P2→P3)               | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#refuter-프로브로-검증하향된-p3-결함-5건) |
| `W3-D8`  | `confirmed`           | [resourceSync.svelte.ts:2553-2557](../../../../src/ts/storage/resourceSync.svelte.ts#L2553-L2557)       | `trashTime` 캐릭터 생성의 200 유실 → 409 재시도 시 `ownCharacterTrashTime` 차이로 자사 생성 폐기(`D4`)           | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#refuter-프로브로-검증하향된-p3-결함-5건) |
| `W3-D9`  | `confirmed, narrower` | [draftJournal.ts:576](../../../../src/ts/storage/draftJournal.ts#L576)                                  | `updateComposerRequest` 메모리 분기가 에포크 변경 후 `requestEpoch`를 재스탬핑해 구 `requestId` 오재사용         | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#refuter-프로브로-검증하향된-p3-결함-5건) |
| `W3-D10` | `confirmed, narrower` | [characterVersions.svelte.ts:604-625](../../../../src/ts/storage/characterVersions.svelte.ts#L604-L625) | `resolveEffectiveCharacter` 4라운드 후 재검사 생략으로 삭제 시 `DetachedWrapperError`, 재핀 시 구버전 반환(`U5`) | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#refuter-프로브로-검증하향된-p3-결함-5건) |
| `W3-D11` | `confirmed`           | [tts.ts:859-861](../../../../src/ts/process/tts.ts#L859-L861)                                           | `gptsovits`/`fishspeech` 오류 분기가 `response.data.buffer` 가정으로 네트워크 실패 시 `TypeError`                | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s1-4건)                               |
| `W3-D12` | `confirmed`           | [stableDiff.ts:189-196](../../../../src/ts/process/stableDiff.ts#L189-L196)                             | `stability` 이미지 생성 분기 `try/catch` 누락으로 네트워크·412 실패가 미처리 거부로 탈출                         | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s1-4건)                               |
| `W3-D13` | `confirmed`           | [prompt.ts:68](../../../../src/ts/process/prompt.ts#L68)                                                | `promptConvertion`이 `samplers` 미존재 `PARAMETERS` JSON에서 `samplers.includes` `TypeError`                     | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s1-4건)                               |
| `W3-D14` | `confirmed`           | [processzip.ts:35](../../../../src/ts/process/processzip.ts#L35)                                        | `CharXWriter.writeJpeg`의 `canvas.toBlob` null 미검사 `TypeError` 및 `.jpg`의 `image/png` 오지정                 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s1-4건)                               |
| `W3-D15` | `confirmed, narrower` | [draftJournal.ts:511-519](../../../../src/ts/storage/draftJournal.ts#L511-L519)                         | `writeBatch`가 `drafts` 복제 실패를 개별 격리하지 않아 배치 전체 실패 (잠재 계약 결함)                           | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s4-2건)                               |
| `W3-D16` | `confirmed`           | [journalRecovery.ts:1675-1680](../../../../src/ts/storage/journalRecovery.ts#L1675-L1680)               | 부분 계층 이동(`layers: ["pending"]`)의 IDB 실패를 `journalSkipped` (`reason: "format"`)로 오기록                | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s4-2건)                               |
| `W3-D17` | `confirmed`           | [shared/localNetwork.ts:6-12](../../../../shared/localNetwork.ts#L6-L12)                                | `normalizeHost` 말미 DNS 점 미제거로 `localhost.`/`*.local.` URL이 로컬 네트워크 라우트 우회                     | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s5-1건)                               |
| `W3-D18` | `confirmed`           | [shared/promptCacheDiff.ts:530-560](../../../../shared/promptCacheDiff.ts#L530-L560)                    | `detectLeadingTurnTrim`의 비-턴 프리픽스 변경 오분류 및 `shift` 원시 인덱스 혼용                                 | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s6-1건)                               |
| `W3-D19` | `confirmed`           | [server/src/jobs/generationJobs.ts:1197](../../../../server/src/jobs/generationJobs.ts#L1197)           | 생성 잡 `WebSocketServer` `maxPayload` 미지정(100 MiB 기본값 상속) 및 무제한 동기 `JSON.parse`                   | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#w3-s7-1건)                               |

### Wave 4 `P3` 결함 (18건)

| ID       | 판정                  | 핵심 위치                                                                                                                              | 1줄 요약                                                                                                    | 상세                                                                                                         |
| -------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `W4-D10` | `confirmed`           | [server/src/data/promptSnapshots.ts:85-103](../../../../server/src/data/promptSnapshots.ts#L85-L103)                                   | 삽입 시 `chaId`/`chatId` 256 UTF-8 바이트 절단으로 256B 초과 유효 ID 프루닝·조회·삭제 불일치                | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D11` | `confirmed`           | [server/src/data/chatHistoryFile/validate.ts:470-474](../../../../server/src/data/chatHistoryFile/validate.ts#L470-L474)               | `fields.message` 키 금지 누락으로 `openCapture`가 `corrupt`로 거부할 히스토리 파일 설치 허용                | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D12` | `confirmed, narrower` | [server/src/prompt/assemble.ts:1744-1757](../../../../server/src/prompt/assemble.ts#L1744-L1757)                                       | 부분 `newGenData: {}` 또는 `newGenData` 미포함 고정 버전 스냅샷에서 `currentChar.newGenData!` 크래시        | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D13` | `confirmed, narrower` | [server/src/prompt/triggers.ts:695](../../../../server/src/prompt/triggers.ts#L695)                                                    | `v2ReplaceString`·`v2ExtractRegex` 사전 `checkText` 누락으로 V8 상한 초과 시 `RangeError` 삼킴/원시 전파    | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D14` | `confirmed`           | [server/src/prompt/memory/structured/inherit.ts:242-255](../../../../server/src/prompt/memory/structured/inherit.ts#L242-L255)         | `rewindPageHeadings`가 관계 64건 상한·대상 키 유일성 검사 없이 중복·초과 관계 영속화                        | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D15` | `confirmed`           | [server/src/prompt/memory/structured/pages.ts:2045-2055](../../../../server/src/prompt/memory/structured/pages.ts#L2045-L2055)         | `mergedPages`가 잠긴 레거시 `relationships` 섹션을 거부·`merge` 이력 없이 변환·삭제                         | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D16` | `confirmed`           | [server/src/prompt/memory/structured/pages.ts:60-65](../../../../server/src/prompt/memory/structured/pages.ts#L60-L65)                 | `changeEntry`가 동일 본문 업서트에서 `userCorrected` 링크를 강조·플래그 해제 없이 덮어씀                    | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D17` | `confirmed`           | [server/src/llm/openAI/requests.ts:940-947](../../../../server/src/llm/openAI/requests.ts#L940-L947)                                   | OpenAI Chat/Responses 도구 루프가 `CallbackFailedError`·`LuaRunEndedError`를 삼켜 잡 허위 `alertError` 유발 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#refuter-프로브로-검증된-p3-결함-8건) |
| `W4-D18` | `confirmed`           | [server/src/routes/structuredMemory.ts:1593](../../../../server/src/routes/structuredMemory.ts#L1593)                                  | `/relationship-standings`가 `aliases: []` 고정 전달로 별칭 참조 레거시 관계를 이름으로 격하                 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s1-5건)                           |
| `W4-D19` | `confirmed`           | [server/src/routes/backupsUpstream.ts:298-303](../../../../server/src/routes/backupsUpstream.ts#L298-L303)                             | `backupsUpstream.ts`·`importCharx.ts`의 미검증 `Content-Length` → `ensureFreeSpace` HTTP 500                | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s1-5건)                           |
| `W4-D20` | `confirmed, narrower` | [server/src/routes/storage.ts:701-711](../../../../server/src/routes/storage.ts#L701-L711)                                             | `GET /api/remove`가 `withAssetLocks` 없이 삭제·검증 해제 수행 (현재 제품 클라이언트 미호출)                 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s1-5건)                           |
| `W4-D21` | `confirmed`           | [server/src/routes/promptSnapshots.ts:145-164](../../../../server/src/routes/promptSnapshots.ts#L145-L164)                             | `GET /api/prompt-snapshots/chat/...` 병합 정렬 비교기가 비추이적이어서 엄격한 약순서 위반                   | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s1-5건)                           |
| `W4-D22` | `confirmed`           | [server/src/routes/importModule.ts:86-150](../../../../server/src/routes/importModule.ts#L86-L150)                                     | `importModule`·`importPng`·`importRealm`의 `ensureFreeSpace` 사전 검사 및 507 매핑 누락                     | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s1-5건)                           |
| `W4-D23` | `confirmed`           | [server/src/data/exportScrub/runner.ts:16](../../../../server/src/data/exportScrub/runner.ts#L16)                                      | `exportScrub` 워커 `resourceLimits`·OOM 처리 누락 및 `worker.ts` 무제한 중첩 `JSON.parse`                   | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s3-2건)                           |
| `W4-D24` | `confirmed`           | [server/src/data/upstream/importDatabase.ts:477-482](../../../../server/src/data/upstream/importDatabase.ts#L477-L482)                 | `migrateRoot`가 `root.jailbreak` 대신 `root.mainPrompt === oldJailbreak`를 비교·덮어씀                      | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s3-2건)                           |
| `W4-D25` | `confirmed`           | [server/src/prompt/triggers.ts:1764-1791](../../../../server/src/prompt/triggers.ts#L1764-L1791)                                       | `v2QuickSearchChat`가 `depth === 0`/음수에서 `slice(0 - depth)`로 전체 채팅 이력 스캔                       | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s4-1건)                           |
| `W4-D26` | `confirmed, narrower` | [server/src/prompt/memory/structured/importPackage.ts:25-28](../../../../server/src/prompt/memory/structured/importPackage.ts#L25-L28) | 중복 `timeline.md`/`threads.md`/`facts.md` 엔트리 무음 덮어쓰기 (직접 API·파서 경로)                        | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s5-1건)                           |
| `W4-D27` | `confirmed`           | [server/src/llm/openAI/requests.ts:883-901](../../../../server/src/llm/openAI/requests.ts#L883-L901)                                   | OpenAI Chat 도구 루프가 비정형 `tool_calls` 건너뛰기 시 대응 `role: "tool"` 누락으로 후속 400               | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#w4-s7-1건)                           |

---

## 전체 `Med` 비효율 빠른 색인 (22건)

| ID      | 판정                  | 핵심 위치                                                                                                                        | 1줄 요약                                                                                              | 상세                                                                                    |
| ------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `W1-E1` | `confirmed, narrower` | [MemoryRelationshipGraph.svelte:137-159](../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L137-L159)   | `keepLayout` 확인 전 180틱 $O(V^2)$ 시뮬레이션 실행 후 좌표 전량 폐기 (High→Med)                      | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E2` | `confirmed`           | [PartialEditController.svelte:608-694](../../../../src/lib/ChatScreens/PartialEditController.svelte#L608-L694)                   | 가시 메시지 행마다 전역 `document` `mousemove`/`scroll`/`selectionchange` 리스너 중복 등록            | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E3` | `confirmed`           | [SideChatList.svelte:426](../../../../src/lib/SideBars/SideChatList.svelte#L426)                                                 | 매 렌더마다 폴더별 $O(F^2 \times C)$ 필터 및 행별 `chats.indexOf`($O(C^2)$) 반복                      | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E4` | `confirmed`           | [Sidebar.svelte:175-227](../../../../src/lib/SideBars/Sidebar.svelte#L175-L227)                                                  | `roundIcons` 토글·이름 1자 입력마다 전체 카탈로그 재구성 및 `lodash/isEqual` 심층 비교                | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E5` | `confirmed`           | [LoreOverrideList.svelte:174-194](../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L174-L194)                       | 재귀 폴더 행마다 `changedIds`·`entriesOn`이 하위 트리를 중복 순회                                     | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E6` | `confirmed`           | [MemoryRelationshipGraph.svelte:84-94](../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L84-L94)       | 간선 호버마다 노드당 2회 `graph.pairs.find`($2VP$) 및 전체 이벤트 재평탄화·정렬                       | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E7` | `confirmed`           | [FactsTab.svelte:792-793](../../../../src/lib/Others/StructuredMemory/FactsTab.svelte#L792-L793)                                 | 팩트 매트릭스 뷰가 가상화 없이 최대 256×캐릭터 수 `<td>` 동기 일괄 렌더 및 행별 `Map` 재할당          | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E8` | `confirmed`           | [ThreadsTab.svelte:144-148](../../../../src/lib/Others/StructuredMemory/ThreadsTab.svelte#L144-L148)                             | 마지막 유효 ID 1개 추출에 `eligibleHistory(messages)`로 전체 채팅 배열 복사·`reverse()`               | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W1-E9` | `confirmed`           | [PagesTab.svelte:1482-1507](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1482-L1507)                             | `overBudgetOnly` 다음 페이지 탐색에서 `contents.pages`×`listedPages` $O(P \times F)$ 중첩 탐색        | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#med-비효율-9건)           |
| `W2-E2` | `confirmed`           | [backuplocal.ts:119-128](../../../../src/ts/drive/backuplocal.ts#L119-L128)                                                      | 아카이브 매니페스트(최대 16 MiB) 수신 청크마다 누적 프리픽스 전체 복사($O(N^2)$)                      | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#med-비효율-4건)   |
| `W2-E3` | `confirmed`           | [factory.ts:149-153](../../../../src/ts/plugins/apiV3/factory.ts#L149-L153)                                                      | 장기 `AbortSignal`에 등록한 `"abort"` 포워딩 리스너 미제거로 `SandboxHost`·`iframe` 참조 누수         | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#med-비효율-4건)   |
| `W2-E4` | `confirmed`           | [detachedChatCache.ts:231-273](../../../../src/ts/plugins/apiV3/detachedChatCache.ts#L231-L273)                                  | Structured Memory 프로젝션 갱신을 단일 데드라인 내 1건씩 순차 HTTP GET으로 처리해 폴백 유발           | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#med-비효율-4건)   |
| `W2-E5` | `confirmed`           | [partialEdit.ts:608-699](../../../../src/ts/parser/partialEdit.ts#L608-L699)                                                     | 2단계 앵커 매칭이 최대 250,000쌍마다 바이그램 유사도를 클릭 핸들러에서 동기 실행                      | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#med-비효율-4건)   |
| `W3-E1` | `confirmed`           | [chatStore.svelte.ts:832](../../../../src/ts/storage/chatStore.svelte.ts#L832)                                                   | `ensureChatMetaLoaded`가 `canRefreshChat === false` 시 동일 구 리비전으로 `chatRows` 2회 중복 요청    | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#med-비효율-3건)   |
| `W3-E2` | `confirmed`           | [resourceSync.svelte.ts:5446-5450](../../../../src/ts/storage/resourceSync.svelte.ts#L5446-L5450)                                | `refreshIdleSummaries`가 최대 1,000건에 대해 `includes`/`some`/`find` $O(W^2)$ 선형 탐색              | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#med-비효율-3건)   |
| `W3-E3` | `confirmed`           | [shared/logRedaction.ts:97-112](../../../../shared/logRedaction.ts#L97-L112)                                                     | `redactBodyText` 모든 문자열 리프 재귀 `JSON.parse` 예외 흐름 및 `redactFormText` $O(N^2)$ 재파싱     | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#med-비효율-3건)   |
| `W4-E1` | `confirmed`           | [server/src/data/resourceStore.ts:2964-3013](../../../../server/src/data/resourceStore.ts#L2964-L3013)                           | `readAssetReferenceText`가 `/api/asset/`·`/sw/img/` 선행 가드 없이 24개 컬럼 전체 `lower()` 스캔      | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |
| `W4-E2` | `confirmed`           | [server/src/prompt/embeddings.ts:1206-1252](../../../../server/src/prompt/embeddings.ts#L1206-L1252)                             | `HypaProcessorV2.getEmbeds`가 SQLite 캐시 히트 벡터를 매번 동기 `BEGIN IMMEDIATE`로 재기록            | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |
| `W4-E3` | `confirmed`           | [server/src/prompt/assemble.ts:3457](../../../../server/src/prompt/assemble.ts#L3457)                                            | `removableEntryKey`가 보호 엔트리 존재 시 전체 base64 미디어 페이로드를 매번 `JSON.stringify`+SHA-256 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |
| `W4-E4` | `confirmed`           | [server/src/prompt/assemble.ts:1681-1705](../../../../server/src/prompt/assemble.ts#L1681-L1705)                                 | Snapshot 로어 모드가 `overBudget` 재구축 확정 후에도 폐기 예정 `retained` 슬롯을 전부 CBS 파싱        | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |
| `W4-E5` | `confirmed`           | [server/src/prompt/memory/hypav3.ts:1651](../../../../server/src/prompt/memory/hypav3.ts#L1651)                                  | `selectStandard`·`selectExperimental` 매 전송 `includes`·`sort(indexOf)`($O(N^2\log N)$)·`findIndex`  | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |
| `W4-E6` | `confirmed`           | [server/src/prompt/memory/structured/retrieve.ts:805-830](../../../../server/src/prompt/memory/structured/retrieve.ts#L805-L830) | 정렬 비교기 내부 벡터 키 문자열 반복 생성 및 상위 24건 슬라이스 전 전체 매칭 페이지 `shownLine` 렌더  | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#med-비효율-6건) |

---

## 반증/기각(`Refuted`) 및 기등록 제외(`Already Recorded`) 종합 요약

### 반증/기각 항목 (`Refuted`, 총 8건)

동일 가설의 중복 추적을 방지하기 위해 4개 Wave에서 반박된 8건을 종합 기록한다.

| 원 후보 ID | 원 제안 | 검증 주체      | 대상 위치                                                                                                       | 반증 핵심 근거                                                                                              | 상세                                                                                               |
| ---------- | ------- | -------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `W1-S3-E1` | `Med`   | `w1-skeptic`   | [plugins.svelte.ts:84](../../../../src/ts/plugins/plugins.svelte.ts#L84)                                        | 업데이트 헤더 실패·누락 미캐시는 `plugin-sandbox.md`·`plugins.test.ts:305-310` 고정 계약                    | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#반증기각-항목-refuted-5건)           |
| `W1-S4-E1` | `Med`   | `w1-skeptic`   | [Chats.svelte:427-442](../../../../src/lib/ChatScreens/Chats.svelte#L427-L442)                                  | 동일 함수 참조 `lifted`를 등록하므로 DOM `addEventListener` 표준이 중복 튜플을 자동 제거                    | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#반증기각-항목-refuted-5건)           |
| `W1-S5-D2` | `P2`    | `w1-refuter-2` | [CharConfig.svelte:1361-1379](../../../../src/lib/SideBars/CharConfig.svelte#L1361-L1379)                       | Svelte 5 `<option {value}>`이 `"None"`이 아닌 `null`을 설정해 `JSON.parse`를 안전 건너뜀                    | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#반증기각-항목-refuted-5건)           |
| `W1-S5-E1` | `High`  | `w1-refuter-2` | [RegexData.svelte:91-105](../../../../src/lib/SideBars/Scripts/RegexData.svelte#L91-L105)                       | `TextAreaInput` 기본값 `optimaizedInput = true`가 12키마다 1회로 스로틀링함                                 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#반증기각-항목-refuted-5건)           |
| `W1-S6-D1` | `P2`    | `w1-refuter-1` | [modal-summary-item.svelte:193-250](../../../../src/lib/Others/HypaV3Modal/modal-summary-item.svelte#L193-L250) | 첫 `await` 전 동기 캡처 완료 및 채팅 전환 시 `rowKey` 언마운트·`rerollRequest.abort()` 차단                 | [Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#반증기각-항목-refuted-5건)           |
| `W2-S3-D3` | `P2`    | `w2-refuter-2` | [factory.ts:142-159](../../../../src/ts/plugins/apiV3/factory.ts#L142-L159)                                     | 객체 스프레드 `{ ...arg }`가 쓰기 가능 자체 데이터 속성 `"__proto__"`를 먼저 생성해 프로토타입 불변         | [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#반증기각-항목-refuted-1건)   |
| `W3-S1-D4` | `P2`    | `w3-refuter-1` | [request.ts:430-434](../../../../src/ts/process/request/request.ts#L430-L434)                                   | 동일 프로필 재시도 훅 유지·폴백 시 초기화는 `outer.ts`·`llm-requests.md`·`llmCharsetRetries.test.ts` 계약   | [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#반증기각-항목-refuted-1건)   |
| `W4-S5-D2` | `P2`    | `w4-refuter-1` | [server/src/prompt/memory/memoryTasks.ts:901](../../../../server/src/prompt/memory/memoryTasks.ts#L901)         | 윈도우 경계 명시적 `memoryEnabled === false`만 경량 재검사하는 것은 `docs/structure/memory.md:189-194` 계약 | [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#반증기각-항목-refuted-1건) |

### 기등록 제외 항목 (`Already Recorded`)

- **접수 후보 중 기등록 제외 (1건):**
  - **`W2-S6-D3`** ([oocSession.svelte.ts:423-454](../../../../src/ts/ooc/oocSession.svelte.ts#L423-L454)) — OOC 재시도 수락 거절 시 이전 부분 응답 삭제 경로는 [`docs/backlog/found-issues.md`](../../../backlog/found-issues.md#L468-L476)에 이미 추적 중([Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#접수-후보-중-기등록-제외-1건)).
- **교차 Wave 중복 방지 조정:**
  - `W3-S5-D1`의 `x-goog-api-key` 쿼리 누락은 [Wave 2 `W2-D17`](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#refuter-프로브로-검증하향된-p3-결함-8건)과 겹쳐 [`W3-D4`](static-audit-2026-12-20/wave3-process-storage-shared-http.md#이전-웨이브-중복-범위-조정-1건-부분-중복)에서 신규 하이픈 키(`api-key`, `x-api-key`)로 축소했다.
  - Wave 4 파일 연관 항목 중 이전 Wave에 이미 확정된 3건(`chatStore.ts` `W2-D13`, `resourceStore.ts` `W3-D8`, `redact.ts`/`exportDatabase.ts`/`embeddings.ts` `W2-D17`·`W3-D4`)은 [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#이전-웨이브에-이미-기록된-wave-4-파일-연관-항목)에서 중복 제외했다.
- **백로그·가이드 사전 제외:** 각 샤드 완독 중 확인된 기존 [`known-issues.md`](../../../backlog/known-issues.md)·[`found-issues.md`](../../../backlog/found-issues.md)·가이드 `Known Hazards` 항목은 각 Wave 리포트 하단에 샤드별로 정리했다([Wave 1](static-audit-2026-12-20/wave1-ui-settings-screens.md#기등록문서화-제외-항목-already-recorded), [Wave 2](static-audit-2026-12-20/wave2-content-plugins-cbs-network.md#샤드별-사전-제외백로그가이드-기등록-항목), [Wave 3](static-audit-2026-12-20/wave3-process-storage-shared-http.md#샤드별-사전-제외백로그가이드-기등록-항목), [Wave 4](static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md#샤드별-사전-제외백로그가이드-기등록-항목)).
