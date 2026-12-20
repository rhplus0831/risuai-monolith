# Wave 4 정적 감사 보고서 — 서버 라우트·데이터 스토어·프롬프트/로어/트리거·메모리·LLM 어댑터 (2026-12-20)

- **기준 커밋:** `66967648e` (`docs(structure): clarify proxy body buffering and Gemini tool follow-up returns`, 브랜치 `dev`)
- **감사 일자:** `2026-12-20`
- **범위:** 4-Wave 28-Shard 전체 코드베이스 정적 감사 중 **Wave 4** — **7개 샤드(`W4-S1`~`W4-S7`), 230개 파일 / 115,850 LOC** (100% 매니페스트 완독)
  - **`W4-S1`** (38파일, 15,671 LOC): `server/src/routes/*` 전체 (`assetLifecycle.ts`, `auth.ts`, `backups*.ts`, `chatHistory.ts`, `events.ts`, `generations.ts`, `import*.ts`, `llm*.ts`, `ooc.ts`, `promptSnapshots.ts`, `proxy.ts`, `resources.ts`, `storage.ts`, `structuredMemory.ts`, `transform.ts`, `translate.ts` 등)
  - **`W4-S2`** (14파일, 16,768 LOC): `server/src/data/*` 핵심 스토어·수명주기·체크포인트·요청 이력 (`resourceStore.ts`, `chatStore.ts`, `assetLifecycle.ts`, `requestHistory.ts`, `checkpointStore.ts`, `checkpointService.ts`, `kinds.ts`, `durableWrite.ts`, `recordPatchText.ts` 등)
  - **`W4-S3`** (57파일, 17,335 LOC): `server/src/data/*` 잔여 (`memoryStore.ts`, `chatHistoryStore.ts`, `chatHistoryCapture.ts`, `promptSnapshots.ts`, `snapshots.ts`, `vectorCache.ts`, `tokenCountCache.ts`, `chatHistoryFile/*`, `exportScrub/*`, `migrations/*`, `normalize/*`, `restore/*`, `upstream/*`)
  - **`W4-S4`** (36파일, 19,462 LOC): `server/src/prompt/*` 루트·토크나이저·트리거·임베딩(`assemble.ts`, `runner.ts`, `triggers.ts`, `embeddings.ts`, `lorePlacement.ts`, `postProcess.ts`, `transform.ts`, `tokenizers/*` 등), `shared/lore/*` (`activation.ts`, `overrides.ts`), `shared/prompt/*` (6개)
  - **`W4-S5`** (17파일, 11,129 LOC): `server/src/prompt/memory/*` (`hypav3.ts`, `memoryTasks.ts`, `memoryTaskHost.ts`, `host.ts`, `storedAlgorithm.ts`) 및 `server/src/prompt/memory/structured/*` 전반 A–L (`adopt.ts`, `analysis.ts`, `card.ts`, `chapters.ts`, `compact*.ts`, `edits.ts`, `facts.ts`, `flushJob.ts`, `importPackage.ts`, `inherit.ts`, `lanes.ts`)
  - **`W4-S6`** (19파일, 16,572 LOC): `server/src/prompt/memory/structured/*` 후반 P–W (`pages.ts`, `patches.ts`, `placement*.ts`, `prompts.ts`, `rebuild.ts`, `reconcile.ts`, `recordJob.ts`, `restore.ts`, `retrieve.ts`, `step.ts`, `window.ts`, `writer.ts` 등)
  - **`W4-S7`** (49파일, 18,913 LOC): `server/src/llm/*` (`anthropic.ts`, `google.ts`, `jsonSchema.ts`, `outer.ts`, `request.ts`, `requests.ts`, `transport.ts`, `openAI/*` 등 32개) 및 `shared/llm/*` (`providers/*` 포함 17개)
- **감사 렌즈 및 컷오프:** 실재 **결함(`P1` / `P2` / `P3`)** 및 **비효율(`High` / `Med`)**만 채택. `Low` 미세 최적화, Dead code, 단순 스타일·네이밍 지적, [`known-issues.md`](../../../../backlog/known-issues.md)·[`found-issues.md`](../../../../backlog/found-issues.md)·가이드 `Known Hazards`·이전 웨이브 보고서([Wave 1](wave1-ui-settings-screens.md), [Wave 2](wave2-content-plugins-cbs-network.md), [Wave 3](wave3-process-storage-shared-http.md)) 기등록 항목은 제외.
- **검증 방식:**
  - **Finders (7명, 읽기 전용):** 각 샤드 매니페스트의 모든 파일을 처음부터 끝까지 완독하고 소비자 코드(`file:line`), [`STRUCTURE.md`](../../../../../STRUCTURE.md) 불변식(`D1`~`D7`, `P1`~`P2`, `S1`~`S4`, `U1`~`U5`), 담당 가이드 `Known Hazards`, 백로그를 대조해 34건의 후보를 접수.
  - **Skeptic (`w4-skeptic`, Gemini Neon XHigh):** 7개 샤드의 100% 매니페스트 커버리지(230/230 파일, 115,850 LOC)를 검증하고, 모든 `P1`/`P2` 및 SQLite 트랜잭션·메모리 태스크·프롬프트 조립·Structured Memory·LLM 스트림 도달성이 비자명한 `P3` 후보 18건을 두 Refuter에 균등 분배(각 9건)했으며, 나머지 `P3`/`Med` 16건을 사이트·소비자·가이드·백로그 원문 대조로 직접 검증.
  - **Refuters (`w4-refuter-1`·`w4-refuter-2`, Gemini Neon XHigh, 격리 `share` 워크트리):** 배정된 18건 전량에 대해 `V2`/`V3`/`V7` 준수 결정론적 Vitest 프로브 테스트를 작성·실행(총 31개 프로브 테스트 통과: `w4-refuter-1` 19/19, `w4-refuter-2` 12/12)한 뒤 임시 프로브 파일을 전부 삭제하고 `git status --short` 클린 상태를 확인.
- **등급 및 판정 기준:** [2026-12-19 정적 감사 보고서](../static-audit-2026-12-19.md)의 결함(`P1`/`P2`/`P3`)·비효율(`High`/`Med`)·판정(`confirmed`/`confirmed, narrower`/`refuted`) 기준을 따른다.

---

## 샤드별 커버리지 및 집계 요약

총 **230개 파일(115,850 LOC)**을 완독해 **34건**의 후보(결함 28, 비효율 6)가 접수되었으며, 검증 결과 **33건 확정**(결함 **27건**: `P1` 0, `P2` 9, `P3` 18; 비효율 **6건**: `High` 0, `Med` 6), **1건 기각(`Refuted`)**으로 최종 정리되었다.

### 샤드별 집계

| 샤드     | 담당 영역                                                     | 파일 수 |         LOC | 접수   | 확정   | 기각(`Refuted`) | P1    | P2    | P3     | High  | Med   |
| -------- | ------------------------------------------------------------- | ------: | ----------: | ------ | ------ | --------------- | ----- | ----- | ------ | ----- | ----- |
| `W4-S1`  | `server/src/routes/*` 전체                                    |      38 |      15,671 | 5      | 5      | 0               | 0     | 0     | 5      | 0     | 0     |
| `W4-S2`  | `server/src/data/*` 핵심 스토어·수명주기·체크포인트·요청 이력 |      14 |      16,768 | 1      | 1      | 0               | 0     | 0     | 0      | 0     | 1     |
| `W4-S3`  | `server/src/data/*` 잔여 (`chatHistory*`, `normalize/*`, 등)  |      57 |      17,335 | 4      | 4      | 0               | 0     | 0     | 4      | 0     | 0     |
| `W4-S4`  | `server/src/prompt/*` 루트·토크나이저·트리거·임베딩, `shared` |      36 |      19,462 | 11     | 11     | 0               | 0     | 5     | 3      | 0     | 3     |
| `W4-S5`  | `server/src/prompt/memory/*` (`hypav3`, `memoryTasks`, A–L)   |      17 |      11,129 | 5      | 4      | 1               | 0     | 1     | 2      | 0     | 1     |
| `W4-S6`  | `server/src/prompt/memory/structured/*` 후반 P–W              |      19 |      16,572 | 3      | 3      | 0               | 0     | 0     | 2      | 0     | 1     |
| `W4-S7`  | `server/src/llm/*` (`openAI/*` 포함), `shared/llm/*`          |      49 |      18,913 | 5      | 5      | 0               | 0     | 3     | 2      | 0     | 0     |
| **합계** | **Wave 4 전체 (100% 매니페스트 커버)**                        | **230** | **115,850** | **34** | **33** | **1**           | **0** | **9** | **18** | **0** | **6** |

### 검증 주체별 판정 집계

| 검증 주체                         | 대상   | `confirmed` | `confirmed, narrower` | `refuted` | 등급 조정                                          |
| --------------------------------- | ------ | ----------- | --------------------- | --------- | -------------------------------------------------- |
| `w4-refuter-1` (Vitest 프로브)    | 9      | 6           | 2                     | 1         | 없음 (`W4-S5-D2` 기각, `W4-S5-D1`·`W4-S4-D6` 축소) |
| `w4-refuter-2` (Vitest 프로브)    | 9      | 7           | 2                     | 0         | 없음 (`W4-S4-D4`·`W4-S4-D7` 축소)                  |
| `w4-skeptic` (소스·소비자·가이드) | 16     | 14          | 2                     | 0         | 없음 (`W4-S1-D3`·`W4-S5-D4` 축소)                  |
| **전체 합계**                     | **34** | **27**      | **6**                 | **1**     | **등급 조정 없음 (기각 1건, 범위 축소 6건)**       |

---

## 확정 결함 (27건: `P1` 0건, `P2` 9건, `P3` 18건)

### `P1` 결함 (0건)

Wave 4에서는 확정된 `P1` 결함이 없다. `server/src/routes/*`의 인증·에포크·유지보수 게이트·프록시 SSRF 경계, `server/src/data/resourceStore.ts`·`chatStore.ts`·`memoryStore.ts`의 리비전·에포크·트랜잭션 격리, `server/src/data/restore/*`·`upstream/*` 스테이징 검증, `server/src/llm/credentials.ts`·`transport.ts`의 자격 증명 쓰기 전용 경계(`P2`/`S4`)는 모두 정상 유지됨을 확인했다.

---

### `P2` 결함 (9건)

#### `W4-D1` (`W4-S7-D1`) · `P2` · `confirmed` (`w4-refuter-1`) — Gemini/Vertex `getGeneralJSONSchema`가 원시 JSON Schema 내 `null` 값에서 `TypeError`로 크래시

- **위치:**
  - [server/src/llm/jsonSchema.ts:147-165](../../../../../server/src/llm/jsonSchema.ts#L147-L165) (`getGeneralJSONSchema`, 특히 `:150-161` `process`)
  - 소비자: [server/src/llm/google.ts:575-581](../../../../../server/src/llm/google.ts#L575-L581) (`requestGoogleCloudVertex`), [server/src/llm/request.ts:767](../../../../../server/src/llm/request.ts#L767), [server/src/llm/outer.ts:231](../../../../../server/src/llm/outer.ts#L231)
- **위반 불변식:** [llm-requests.md](../../../../structure/llm-requests.md) 구조화 출력(JSON Schema) 요청 빌드 안전성
- **원인 및 consumer 흐름:** `getGeneralJSONSchema` 내부 재귀 `process(data)`는 `:156`에서 `if (typeof data[key] === "object")`만 검사하고 `data[key] !== null`을 확인하지 않는다. 유효한 JSON Schema에 `"default": null`, `"const": null`, `"examples": [null]` 등 `null` 속성 값이 포함되면 `process(null)`이 호출되어 `:151`의 `Object.keys(null)`에서 `TypeError: Cannot convert undefined or null to object`가 발생한다. 이 예외는 `requestChatDataMain`과 `requestChatDataOuter`에서 포착되지 않아 업스트림 호출 전에 요청 전체가 실패한다. (OpenAI Chat·Responses는 `getOpenAIJSONSchema`를 사용하므로 영향받지 않는다.)
- **검증 근거 (`w4-refuter-1`, `_w4_refute_batch1.test.ts` 통과):** `gemini-2.5-flash` 요청에 `"default": null`이 포함된 원시 JSON Schema를 전달한 결과, 업스트림 전송 전(`upstreamCalled === false`)에 `TypeError`로 즉시 거부됨을 확인.
- **영향:** `null` 값을 포함한 합법적 JSON Schema를 Gemini/Vertex 요청(`jsonSchemaEnabled` 또는 `arg.schema`)에 사용할 때마다 요청이 업스트림 도달 전에 크래시한다.

#### `W4-D2` (`W4-S7-D3`) · `P2` · `confirmed` (`w4-refuter-1`) — OpenAI Chat 스트리밍이 복수 SSE `usage` 청크마다 `reportUsage`를 호출해 토큰 사용량과 비용을 중복 누적함

- **위치:**
  - [server/src/llm/openAI/requests.ts:1202-1206](../../../../../server/src/llm/openAI/requests.ts#L1202-L1206) (`getTranStream`)
  - 소비자: [server/src/llm/requests.ts:618-626](../../../../../server/src/llm/requests.ts#L618-L626), [643](../../../../../server/src/llm/requests.ts#L643), [766](../../../../../server/src/llm/requests.ts#L766) (`tracker.recordUsage`), [shared/llm/usage.ts:186-200](../../../../../shared/llm/usage.ts#L186-L200) (`mergeTokenUsages`)
  - 대조: [server/src/llm/google.ts:989-991](../../../../../server/src/llm/google.ts#L989-L991), [1051](../../../../../server/src/llm/google.ts#L1051); [server/src/llm/anthropic.ts:1068-1073](../../../../../server/src/llm/anthropic.ts#L1068-L1073), [1131-1132](../../../../../server/src/llm/anthropic.ts#L1131-L1132); [server/src/llm/openAI/responses.ts:898-902](../../../../../server/src/llm/openAI/responses.ts#L898-L902)
- **위반 불변식:** [llm-requests.md](../../../../structure/llm-requests.md) 스트리밍 교환당 1회 누적 사용량 보고 계약
- **원인 및 consumer 흐름:** Gemini·Anthropic·OpenAI Responses 스트림 어댑터는 최종 사용량 스냅샷을 유지하다가 스트림 완료 시점에 `reportUsage`를 1회만 호출한다. 반면 OpenAI Chat 스트림 파서 `getTranStream`(`:1202-1206`)은 `readed["__usage"]`는 최신 값으로 덮어쓰면서도 같은 SSE 라인 루프 안에서 `event.usage`가 나타날 때마다 `arg.ctx.reportUsage?.(parsedUsage)`를 매번 호출한다. `requests.ts:766` → `tracker.recordUsage`는 매 보고를 `exchangeUsages` 배열에 푸시하고 `mergeTokenUsages`(`shared/llm/usage.ts:186-200`)가 배열의 모든 항목을 합산한다. 따라서 `stream_options.continuous_usage_stats=true`를 사용하거나 `finish_reason` 청크와 후속 `choices: []` 청크 양쪽에 누적 `usage`를 송출하는 OpenAI 호환 프록시·프로바이더에서 `inputTokens`, `uncachedInputTokens`, `cacheReadTokens`, `outputTokens`, `totalTokens`, `calls`, USD 비용이 모두 `usage` 청크 수만큼 중복 가산된다.
- **검증 근거 (`w4-refuter-1`, `_w4_refute_batch1.test.ts` 통과):** `createLlmRequests` 프로브에서 누적 사용량 `[100/5/105/$0.001, 100/10/110/$0.002, 100/15/115/$0.003]` 3개 SSE 청크를 송신한 결과 `{ inputTokens: 300, uncachedInputTokens: 300, outputTokens: 30, totalTokens: 330, calls: 3, providerCostUsd: 0.006 }`으로 보고되며 프로바이더·카탈로그(`gpt-4.1`) USD 비용 모두 3배 부풀려짐을 확인.
- **영향:** 연속/중복 `usage` 청크를 반환하는 OpenAI 호환 스트리밍 응답마다 채팅 사용량 통계, 프롬프트 스냅샷, 요청 이력 및 비용 계산이 과다 집계된다.

#### `W4-D3` (`W4-S7-D2`) · `P2` · `confirmed` (`w4-refuter-1`) — Anthropic 스트리밍·배치 제출·Bedrock 실패 경로가 `providerFailureOptions`와 `failByServerError`를 누락함

- **위치:**
  - [server/src/llm/anthropic.ts:1043-1048](../../../../../server/src/llm/anthropic.ts#L1043-L1048) (`requestClaudeHTTP` 스트리밍 `res.status !== 200`), [632-663](../../../../../server/src/llm/anthropic.ts#L632-L663) (배치 제출 `resp.status !== 200`), [488-499](../../../../../server/src/llm/anthropic.ts#L488-L499) (Bedrock `!res.ok` / `res.data.error`)
  - 소비자: [server/src/llm/outer.ts:267-287](../../../../../server/src/llm/outer.ts#L267-L287) (`requestChatDataOuter` `da.noRetry`, `da.failByServerError`)
  - 대조: [server/src/llm/anthropic.ts:982-1000](../../../../../server/src/llm/anthropic.ts#L982-L1000) (`claudeBufferedFailure`), [server/src/llm/google.ts:677-688](../../../../../server/src/llm/google.ts#L677-L688), [711-723](../../../../../server/src/llm/google.ts#L711-L723), [server/src/llm/shared.ts:118](../../../../../server/src/llm/shared.ts#L118)
- **위반 불변식:** [llm-requests.md](../../../../structure/llm-requests.md#streaming-and-retries) 영구 실패(`noRetry`) 즉시 중단·폴백 전환 및 과부하(`failByServerError`) 백오프 계약 (가이드 [Known Hazards](../../../../structure/llm-requests.md#known-hazards)는 HTTP 200 진입 후 SSE 내부 `error` 이벤트만 예외로 두며 HTTP 핸드셰이크 실패는 포함하지 않음)
- **원인 및 consumer 흐름:** 동일 파일의 버퍼드 경로 `claudeBufferedFailure`(`:982-1000`)와 Gemini·OpenAI 어댑터는 비-200 HTTP 오류에 `providerFailureOptions(data, status)`(`noRetry`)와 `failByServerError`를 설정한다. 그러나 Anthropic 스트리밍 핸드셰이크(`:1043-1048`), 배치 제출(`:632-663`), Bedrock(`:488-499`)은 단순 `{ type: "fail", result }`만 반환한다. 그 결과 `requestChatDataOuter`(`outer.ts:267-287`)는 영구적 4xx 오류(`400`/`401`/`403`/`404`/`413`/`422`, `authentication_error`, `invalid_request_error`)에서도 주 프로필을 `db.requestRetrys`회 모두 재시도한 뒤에야 오류를 반환하거나 `fallbackProfileId`로 전환하며, HTTP 529 / `overloaded_error`에서는 과부하 지연과 `antiServerOverloads` 재시도를 누락한다.
- **검증 근거 (`w4-refuter-1`, `_w4_refute_batch1.test.ts` 통과):** 스트리밍 HTTP 401 `authentication_error`가 버퍼드 1회와 달리 주 프로필을 3회 시도한 뒤 폴백으로 전환했고, 스트리밍 HTTP 529 `overloaded_error`(`antiServerOverloads: true`, `requestRetrys: 1`)는 버퍼드 3회와 달리 2회만 시도했으며, `/batches` 400/529와 Bedrock 403/529 모두 `noRetry: undefined`, `failByServerError: undefined`를 반환함을 확인.
- **영향:** Anthropic 스트리밍·배치·Bedrock에서 영구 오류 시 불필요한 재시도로 오류 피드백과 폴백 전환이 지연되고, 529 과부하 시 `antiServerOverloads` 보호가 작동하지 않는다.

#### `W4-D4` (`W4-S4-D1`) · `P2` · `confirmed` (`w4-refuter-2`) — 인자 없는 `@@position` 로어북 데코레이터가 `activateLore`에서 `TypeError`로 프롬프트 조립을 중단시킴

- **위치:**
  - [shared/lore/activation.ts:585-594](../../../../../shared/lore/activation.ts#L585-L594) (`case "position"`)
  - 소비자: [server/src/prompt/assemble.ts:1591-1593](../../../../../server/src/prompt/assemble.ts#L1591-L1593), [src/ts/process/lorebook.svelte.ts:174](../../../../../src/ts/process/lorebook.svelte.ts#L174)
- **위반 불변식:** [chat-pipeline.md](../../../../structure/chat-pipeline.md) 로어북 데코레이터 파싱 안전성(유효하지 않은 인자는 `role`/`disable_ui_prompt`처럼 무시해야 함)
- **원인 및 consumer 흐름:** `CCardLib.decorator.parse`는 인자 없는 `@@position\n...` 줄을 만나면 콜백에 `arg = []`을 전달한다. `shared/lore/activation.ts:586`은 `arg[0]` 존재 여부를 확인하지 않고 `if (arg[0].startsWith("pt_") || ...)`를 직접 호출해 `TypeError: Cannot read properties of undefined (reading 'startsWith')`를 던진다. `assemblePrompt`(`assemble.ts:1591-1593`)와 클라이언트 로어북 실행(`lorebook.svelte.ts:174`) 모두 이 예외를 포착하지 않는다.
- **검증 근거 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과):** `"@@position\nLore body"` 엔트리를 포함한 `activateLore` 호출이 `/startsWith/` `TypeError`로 거부됨을 확인.
- **영향:** 스캔 대상 로어북에 인자 없는 `@@position` 한 줄만 있어도 해당 채팅의 전송, 프롬프트 미리보기, `/test_lorebook` 전체가 실패한다.

#### `W4-D5` (`W4-S4-D2`) · `P2` · `confirmed` (`w4-refuter-2`) — `<|im_start|>`로 시작하지 않는 `chatML` 프롬프트 카드(UI 기본 빈 카드 포함)가 `assemblePrompt`를 크래시시킴

- **위치:**
  - [server/src/prompt/assemble.ts:2034-2038](../../../../../server/src/prompt/assemble.ts#L2034-L2038) (`tokenizeChatArray(prompts!)` → [:1945](../../../../../server/src/prompt/assemble.ts#L1945)), [2757-2761](../../../../../server/src/prompt/assemble.ts#L2757-L2761) (`pushPrompts(prompts!)` → [:2603](../../../../../server/src/prompt/assemble.ts#L2603))
  - 생산자/소비자: [server/src/prompt/triggers.ts:151-159](../../../../../server/src/prompt/triggers.ts#L151-L159) (`parseChatML`), [src/lib/Setting/Pages/PromptSettings.svelte:44](../../../../../src/lib/Setting/Pages/PromptSettings.svelte#L44)
- **위반 불변식:** [chat-pipeline.md](../../../../structure/chat-pipeline.md) 프롬프트 템플릿 조립 null 안전성
- **원인 및 consumer 흐름:** `PromptSettings.svelte:44`에서 사용자가 새 `chatML` 프롬프트 카드를 추가하면 `{ type: "chatML", text: "" }`가 생성되며 서버 정규화도 이를 제거·변환하지 않는다. `parseChatML`(`triggers.ts:151-159`)은 `data.trim()`이 `"<|im_start|>"`로 시작하지 않으면 `null`을 반환한다. 그런데 `assemble.ts:2036`과 `:2759`는 반환값을 `prompts!` 단언으로 곧바로 `tokenizeChatArray`/`pushPrompts`에 전달해 `for (const chat of prompts)`에서 `TypeError: prompts is not iterable`을 던진다.
- **검증 근거 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과):** `{ type: "chatML", text: "" }` 및 `"Hello without opener"` 카드 각각에 대해 `assemblePrompt`가 `/is not iterable/` `TypeError`로 거부됨을 확인.
- **영향:** 프롬프트 설정 UI에서 `chatML` 카드를 추가해 비워 두거나 `<|im_start|>` 없이 작성한 프리셋으로 전송·미리보기할 때마다 HTTP 500 크래시가 발생한다.

#### `W4-D6` (`W4-S4-D3`) · `P2` · `confirmed` (`w4-refuter-2`) — `runEmotionMode` 서브모델 경로가 제거·미등록 감정 이력에 `NaN`(`JSON null`) `logit_bias`를 송신함

- **위치:**
  - [server/src/prompt/postProcess.ts:173-196](../../../../../server/src/prompt/postProcess.ts#L173-L196)
  - 소비자/생산자: [server/src/jobs/runSetup.ts:235](../../../../../server/src/jobs/runSetup.ts#L235), [server/src/prompt/runner.ts:2728-2744](../../../../../server/src/prompt/runner.ts#L2728-L2744), [server/src/llm/request.ts:672](../../../../../server/src/llm/request.ts#L672), [server/src/llm/openAI/requests.ts:518-524](../../../../../server/src/llm/openAI/requests.ts#L518-L524)
- **위반 불변식:** [media-aux.md](../../../../structure/media-aux.md) / [llm-requests.md](../../../../structure/llm-requests.md) 유효 숫자 `logit_bias` 직렬화 계약
- **원인 및 consumer 흐름:** `postProcess.ts:175-181`은 현재 캐릭터 `emotionImages`의 감정 토큰에 대해서만 `emobias[token] = 10`을 초기화한다. 이어 `:183-194`가 최근 5개 감정 이력(`history()`, `context.client.emotions` 기원)을 순회하며 `emobias[token] -= modifier`를 수행한다. 카드 편집·버전 핀 차이 등으로 이력 속 감정 이름이 현재 `emotionImages`에 없으면 `undefined - modifier === NaN`이 되고, `:190`의 `if (emobias[token] < -100)`도 `false`로 통과한다. 이 `bias` 맵은 그대로 `runner.ts:2736-2744` → `openAI/requests.ts:518`의 `logit_bias`에 전달되어 `JSON.stringify`에서 `null`로 직렬화된다.
- **검증 근거 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과):** `history: () => ["removed_emotion"]`로 `runEmotionMode` 서브모델 경로를 실행한 결과 `emobias[999]`가 `NaN`이 되며 요청 본문 `logit_bias`가 `{"101": 10, "999": null}`로 송신됨을 확인.
- **영향:** 감정 목록이 변경된 카드나 버전 핀 전환 직후 감정 모드 서브모델 요청이 OpenAI 호환 엔드포인트에서 `logit_bias` 타입 오류(HTTP 400)로 거절된다.

#### `W4-D7` (`W4-S4-D4`) · `P2` · `confirmed, narrower` (`w4-refuter-2`) — 비스트리밍 자동 이어쓰기(Auto-continue)가 이전 라운드 토큰을 이중 합산해 `autoContinueMinTokens`를 조기 종료함

- **위치:**
  - [server/src/prompt/runner.ts:2486-2501](../../../../../server/src/prompt/runner.ts#L2486-L2501), [2589-2601](../../../../../server/src/prompt/runner.ts#L2589-L2601), [2625](../../../../../server/src/prompt/runner.ts#L2625)
  - 대조: [server/src/prompt/runner.ts:2379](../../../../../server/src/prompt/runner.ts#L2379), [2840](../../../../../server/src/prompt/runner.ts#L2840); [server/src/tests/promptTail.test.ts:22-27](../../../../../server/src/tests/promptTail.test.ts#L22-L27), [121-128](../../../../../server/src/tests/promptTail.test.ts#L121-L128), [191-192](../../../../../server/src/tests/promptTail.test.ts#L191-L192)
- **위반 불변식:** [chat-pipeline.md](../../../../structure/chat-pipeline.md) `autoContinueMinTokens` 누적 토큰 회계 정합성
- **원인 및 consumer 흐름:** 비스트리밍 이어쓰기(`useStreaming: false`, `arg.continueSend === true`)에서 `runner.ts:2486-2501`은 `result`를 이번 라운드의 증분 `mess`가 아니라 누적 전체 응답 `(lastMessage?.data ?? "") + mess`의 후처리 결과로 대입한다. 그런데 `:2590`은 스트리밍 경로(증분 `stream.result`만 보유)와 동일한 식 `resultTokens = (await services.tokenize(result)) + arg.usedContinueTokens`을 계산해 `:2625`로 넘긴다. 따라서 라운드 1이 $T_1$, 라운드 2가 $T_2$를 생성하면 라운드 2에서 $(T_1 + T_2) + T_1 = 2T_1 + T_2$로 이중 합산되며, 라운드가 거듭될수록 이전 토큰이 기하급수적으로 중복 누적되어 `resultTokens < db.autoContinueMinTokens` 조건을 조기 탈출한다.
- **검증 근거 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과) 및 좁혀진 범위:**
  - **반박된 하위 주장:** 원 후보(#101)의 스트리밍 테일(`result = stream.result`)이 `editoutput`/트리거/이전 `prefix`를 반영하지 않는다는 하위 주장은 `server/src/tests/promptTail.test.ts:22-27,121-128,191-192`에 의해 의도된 업스트림 `sendChatInner` 동등성 계약으로 명시 고정되어 있으며, `prefix`를 제외한 덕분에 스트리밍 경로는 `:2590`을 정확히 계산하므로 **반박됨**.
  - **확정된 경로:** `createPromptTailHarness`(`autoContinueMinTokens: 15`, 라운드 1=8토큰, 라운드 2=3토큰, 라운드 3=5토큰)에서 `useStreaming: true`는 3라운드(총 16토큰)를 모두 실행한 반면, `useStreaming: false`는 라운드 2에서 `11 + 8 = 19 >= 15`로 오계산해 실제 11토큰만에 조기 종료함을 실증.
- **영향:** 비스트리밍 모델에서 `autoContinueMinTokens` 설정이 실제 생성 길이보다 훨씬 짧게 동작해 자동 이어쓰기가 조기 중단된다.

#### `W4-D8` (`W4-S4-D5`) · `P2` · `confirmed` (`w4-refuter-2`) — `assemblePrompt`가 `{{inlayeddata::id}}` 처리 후 어시스턴트 본문에서 리터럴 인레이 ID 부분 문자열을 무음 삭제함

- **위치:**
  - [server/src/prompt/assemble.ts:2174-2226](../../../../../server/src/prompt/assemble.ts#L2174-L2226) (특히 `:2179-2181`, `:2215`, `:2225`)
  - 대조: [server/src/lua/bindings.ts:1449-1461](../../../../../server/src/lua/bindings.ts#L1449-L1461)
- **위반 불변식:** [chat-pipeline.md](../../../../structure/chat-pipeline.md) 인레이 마커 제거 시 일반 대화 본문 보존 계약
- **원인 및 consumer 흐름:** 어시스턴트(`msg.role === "char"`) 메시지 처리 블록(`assemble.ts:2174-2183`)은 `formatedChat.replace(inlayeddataRegex, (match, p2) => { inlays.push(p2); return ""; })`로 이미 전체 `{{inlayeddata::id}}` 마커를 제거하면서 순수 ID `p2`를 `inlays`에 넣는다. 이어 이미지/멀티모달 조립 루프 끝의 `:2225`가 다시 `formatedChat = formatedChat.replace(inlay, "")`를 실행한다. 마커는 이미 제거되었으므로 `:2225`는 어시스턴트 본문(또는 `:2215`에 삽입된 캡션) 안에 우연히 등장한 리터럴 `<id>` 부분 문자열의 첫 번째 출현을 무음 삭제한다.
- **검증 근거 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과):** 이미지 인레이 `"cat"`이 포함된 어시스턴트 메시지 `"The cat sat on the mat. {{inlayeddata::cat}}"`를 조립한 결과 모델로 전송되는 텍스트가 `"The  sat on the mat."`로 변조됨을 확인.
- **영향:** 서술형 ID나 일반 단어와 겹치는 `{{inlayeddata::id}}`를 포함한 어시스턴트 이력이 모델에 전송될 때 본문 단어가 무음 삭제된다.

#### `W4-D9` (`W4-S5-D1`) · `P2` · `confirmed, narrower` (`w4-refuter-1`) — 분리 메모리 태스크 자동 챕터(`makeTaskChapter`)가 실행 중 휴지통 이동된 채팅에 `store.memory.appendRun` 쓰기·영수증 정리를 수행함 (`D7`)

- **위치:**
  - [server/src/prompt/memory/memoryTasks.ts:1202-1253](../../../../../server/src/prompt/memory/memoryTasks.ts#L1202-L1253) (`makeTaskChapter`), [server/src/prompt/memory/structured/chapters.ts:182-204](../../../../../server/src/prompt/memory/structured/chapters.ts#L182-L204) (`finally` `:195`)
  - 소비자/스토어: [server/src/data/resourceStore.ts:3173-3180](../../../../../server/src/data/resourceStore.ts#L3173-L3180) (`store.memory.appendRun`), [server/src/data/memoryStore.ts:1378](../../../../../server/src/data/memoryStore.ts#L1378) (`selectChat`에 `trashedAt IS NULL` 필터 없음), [2071-2089](../../../../../server/src/data/memoryStore.ts#L2071-L2089) (`appendRun`·`pruneRunReceipts`)
  - 대조(차단된 잡 경로): [server/src/jobs/generationJobs.ts:3165](../../../../../server/src/jobs/generationJobs.ts#L3165), [3813-3815](../../../../../server/src/jobs/generationJobs.ts#L3813-L3815); [server/src/app.ts:1309-1310](../../../../../server/src/app.ts#L1309-L1310); [server/src/data/resourceStore.ts:4287](../../../../../server/src/data/resourceStore.ts#L4287) (`chatHeld`)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D7` (휴지통 채팅에 대한 일반 쓰기 차단)
- **원인 및 consumer 흐름:** `memoryTables.appendRun`(`memoryStore.ts:2071-2089`)은 `:1378`의 `SELECT seq FROM chats WHERE characterId = ? AND id = ?`만 조회하며 `trashedAt IS NULL`을 검사하지 않고, `resourceStore.ts:3173-3180`도 `assertWritable()`·`assertEpochNow(epoch)`만 확인한다. 분리 백그라운드 `memoryTasks`는 `chatSlots`(`chatHeld`)를 점유하지 않으므로, 자동 챕터 생성 `makeTaskChapter`의 LLM 호출이 진행 중일 때 사용자가 채팅을 휴지통으로 이동하면 휴지통 이동이 성공하고 태스크가 취소된다. 이때 `chapters.ts:195`의 `finally` 블록이 가드 실패 후에도 무조건 `store.memory.appendRun(...)`을 호출해, 이미 휴지통에 들어간 채팅의 `memory_runs`에 실패 실행 행을 삽입하고 `live.pruneRunReceipts(chat.seq)`를 실행하며 `countWrite()`를 증가시킨다.
- **검증 근거 (`w4-refuter-1`, `_w4_refute_batch1.test.ts` 통과) 및 좁혀진 범위:**
  - **반박된 하위 주장:** 원 후보(#99)에 함께 제기된 생성 커맨드 잡(`memoryCompactPreview`, 수동 `memoryChapters`, `memoryFlush`, `memoryThreadReview`)의 실행 중 휴지통 이동은 모든 잡이 `chatSlots` → `chatHeld`를 잡아 `store.changeChatTrash`가 `{ error: "generating" }`으로 거절함을 실증해 제외했다.
  - **확정된 경로:** 분리 `memoryTasks`의 `makeTaskChapter` 실행 중 채팅 `k1`을 휴지통으로 이동한 프로브에서, 휴지통 채팅 `k1`에 `{ kind: "chapter", trigger: "auto", result: "failed" }` 행이 삽입되고 `store.writeCount()`가 증가함을 확인.
- **영향:** 백그라운드 자동 챕터 생성 중 휴지통으로 보낸 채팅에 실패 실행 행 쓰기·영수증 정리·스토어 쓰기 카운트 증가가 발생해 `D7` 불변식을 위반한다.

---

### `P3` 결함 (18건)

#### Refuter 프로브로 검증된 `P3` 결함 (8건)

- **`W4-D10` (`W4-S3-D1`)** · `P3` · `confirmed` (`w4-refuter-1`) — [server/src/data/promptSnapshots.ts:85-103](../../../../../server/src/data/promptSnapshots.ts#L85-L103), [256-268](../../../../../server/src/data/promptSnapshots.ts#L256-L268), [289-313](../../../../../server/src/data/promptSnapshots.ts#L289-L313), [390-402](../../../../../server/src/data/promptSnapshots.ts#L390-L402), [417-430](../../../../../server/src/data/promptSnapshots.ts#L417-L430) (계약/소비자: [shared/resources.ts:83](../../../../../shared/resources.ts#L83), [92-96](../../../../../shared/resources.ts#L92-L96), [server/src/llm/historyObserver.ts:82-89](../../../../../server/src/llm/historyObserver.ts#L82-L89), [server/src/routes/promptSnapshots.ts:242-248](../../../../../server/src/routes/promptSnapshots.ts#L242-L248), [270-278](../../../../../server/src/routes/promptSnapshots.ts#L270-L278))
  - **내용:** 유효한 리소스 ID는 최대 `MAX_RESOURCE_ID_LENGTH = 512` UTF-16 코드 단위(최대 1,536 UTF-8 바이트)까지 허용되며 라우트도 원문 ID로 조회·삭제한다. 그러나 `createPromptSnapshots.begin`은 `cha_id`·`chat_id` 컬럼에 `boundShort(..., 256)`(256 UTF-8 바이트 절단)으로 삽입한 뒤, 직후의 `pruneChat`(`:310`)과 `listByChat`(`:390-402`)·`deleteByChat`(`:417-430`)은 절단되지 않은 원문 ID로 `WHERE cha_id = ? AND chat_id = ?`를 질의한다.
  - **프로브 (`w4-refuter-1`, `_w4_refute_batch2.test.ts` 통과):** 실제 SQLite `createPromptSnapshots(perChatLimit: 2)`에서 300자 ASCII ID와 100자 한글 ID(300 UTF-8 바이트) 모두 3회 삽입 시 `req-1`이 프루닝되지 않고, `listByChat`이 `[]`를 반환하며, `deleteByChat`이 `0`을 반환하고 3행 모두 잔류함을 확인.

- **`W4-D11` (`W4-S3-D2`)** · `P3` · `confirmed` (`w4-refuter-1`) — [server/src/data/chatHistoryFile/validate.ts:470-474](../../../../../server/src/data/chatHistoryFile/validate.ts#L470-L474), [516-522](../../../../../server/src/data/chatHistoryFile/validate.ts#L516-L522); 소비자: [server/src/data/chatHistoryStore.ts:2162-2168](../../../../../server/src/data/chatHistoryStore.ts#L2162-L2168), [server/src/data/chatHistoryCapture.ts:81-84](../../../../../server/src/data/chatHistoryCapture.ts#L81-L84), [server/src/routes/chatHistory.ts:494](../../../../../server/src/routes/chatHistory.ts#L494)
  - **내용:** `validateChatHistoryFile`은 `historyCaptures.fields`가 `Record<string, string>` 해시 맵인지만 확인하고 `Object.hasOwn(fields, "message")`를 금지하지 않는다. `chatHistoryStore.install`은 해당 `fields`를 그대로 복사 설치하지만, 이후 다운로드·복원 시 호출되는 `openCapture`는 `Object.hasOwn(fields, "message")`를 발견하면 `CaptureRefusal("corrupt")`를 던져 해당 캡처를 영구히 열거나 복원할 수 없게 된다.
  - **프로브 (`w4-refuter-1`, `_w4_refute_batch2.test.ts` 통과):** 내보낸 히스토리 SQLite에 유효한 JSON 페이지를 `fields.message`로 추가하고 `contentHash`를 재계산한 파일이 `validateChatHistoryFile`을 통과해 `{ outcome: "installed" }`로 설치된 뒤 `openCapture`에서 `CaptureRefusal(code: "corrupt")`를 던짐을 확인.

- **`W4-D12` (`W4-S4-D6`)** · `P3` · `confirmed, narrower` (`w4-refuter-1`) — [server/src/prompt/assemble.ts:1744-1757](../../../../../server/src/prompt/assemble.ts#L1744-L1757) (대조: [server/src/prompt/postProcess.ts:44-46](../../../../../server/src/prompt/postProcess.ts#L44-L46); 정규화·오버레이: [server/src/data/normalize/characters.ts:27](../../../../../server/src/data/normalize/characters.ts#L27), [shared/characters.ts:244-246](../../../../../shared/characters.ts#L244-L246), [server/src/data/normalize/characterVersions.ts:12-14](../../../../../server/src/data/normalize/characterVersions.ts#L12-L14), [shared/characterVersions.ts:178-188](../../../../../shared/characterVersions.ts#L178-L188), [server/src/jobs/jobScope.ts:427-438](../../../../../server/src/jobs/jobScope.ts#L427-L438))
  - **내용:** `assemblePrompt`가 `inlayViewScreen` 활성화 시 `currentChar.newGenData!.emotionInstructions.replaceAll(...)`(`:1748`)와 `currentChar.newGenData!.instructions`(`:1755`)를 가드 없이 접근한다.
  - **프로브 (`w4-refuter-1`, `_w4_refute_batch2.test.ts` 통과) 및 좁혀진 범위:** 원 후보(#101)의 "서버 정규화가 `newGenData` 기본값을 채우지 않는다"는 전제는 일반 헤드 캐릭터에서 **반박됨**(`normalizeCharacter`가 `missing(out.newGenData)` 시 `inlayScreenGenData`를 채우므로 정상 조립됨). 확정된 크래시 경로는 (1) `newGenData: {}`처럼 하위 필드가 누락된 부분 객체를 가진 헤드 캐릭터, (2) `newGenData`가 생략된 `characterVersions` 고정 버전 스냅샷(`normalizeCharacterVersionRecord`가 기본값을 채우지 않고 `overlayCharacterVersion`이 스냅샷에 없는 `CARD_SNAPSHOT_FIELDS` 키를 삭제함) 두 경로이며, 양쪽 모두 `"emotion"`·`"imggen"` 모드에서 `TypeError`가 발생함을 실증.

- **`W4-D13` (`W4-S4-D7`)** · `P3` · `confirmed, narrower` (`w4-refuter-2`) — [server/src/prompt/triggers.ts:695](../../../../../server/src/prompt/triggers.ts#L695), [1191-1205](../../../../../server/src/prompt/triggers.ts#L1191-L1205) (`v2ExtractRegex`), [2130-2167](../../../../../server/src/prompt/triggers.ts#L2130-L2167) (`v2ReplaceString`), [419-423](../../../../../server/src/prompt/triggers.ts#L419-L423) (`rethrowFatal`); 대조: [359](../../../../../server/src/prompt/triggers.ts#L359), [386](../../../../../server/src/prompt/triggers.ts#L386), [1374](../../../../../server/src/prompt/triggers.ts#L1374), [1584](../../../../../server/src/prompt/triggers.ts#L1584); 워커 한도: [server/src/scripts/worker.ts:83-85](../../../../../server/src/scripts/worker.ts#L83-L85), [142-153](../../../../../server/src/scripts/worker.ts#L142-L153)
  - **내용:** `v2ReplaceString`과 `v2ExtractRegex`는 형제 문자열 빌더(`setCharAt`, `fillLoreSlot`, `v2JoinArrayVar`, `v2ConcatString`)와 달리 결과를 조합하기 전에 `checkText` 출력 길이 검사를 하지 않는다.
  - **프로브 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과) 및 좁혀진 범위:** `setVar`(`:695`)가 저장 시점에 사후 `checkText`를 수행하므로 `limits.valueChars`와 V8 문자열 상한 사이의 중간 초과는 `TriggerEffectLimitError`로 차단된다(단, 먼저 전체 대용량 문자열을 힙에 할당한 뒤 거부). 그러나 워커 한도(`MAX_REGEX_MATCHES = 100_000`, `MAX_REGEX_OUTPUT_CHARS = 16 MiB`)와 `valueChars = 10_000_000` 내에서 결과가 V8 최대 문자열 길이를 넘기면, (1) `v2ReplaceString`(`:2163-2167`)은 `rethrowFatal`이 `RangeError`를 통과시키지 않아 예외를 삼키고 원본 `source`를 오류 없이 기록하며, (2) `v2ExtractRegex`(`:1191-1205`)는 `TriggerEffectLimitError` 대신 원시 `RangeError`를 던짐을 확인(60×10M `v2ReplaceString` 폴백 기록, 70×8M `v2ExtractRegex` 원시 `RangeError`).

- **`W4-D14` (`W4-S5-D3`)** · `P3` · `confirmed` (`w4-refuter-1`) — [server/src/prompt/memory/structured/inherit.ts:242-255](../../../../../server/src/prompt/memory/structured/inherit.ts#L242-L255) (`rewindPageHeadings`), [421](../../../../../server/src/prompt/memory/structured/inherit.ts#L421), [505-520](../../../../../server/src/prompt/memory/structured/inherit.ts#L505-L520); 소비자: [server/src/prompt/memory/structured/reconcile.ts:672](../../../../../server/src/prompt/memory/structured/reconcile.ts#L672), [756-758](../../../../../server/src/prompt/memory/structured/reconcile.ts#L756-L758), [server/src/data/memoryStore.ts:394-470](../../../../../server/src/data/memoryStore.ts#L394-L470); 대조: [inherit.ts:193-196](../../../../../server/src/prompt/memory/structured/inherit.ts#L193-L196), [262-289](../../../../../server/src/prompt/memory/structured/inherit.ts#L262-L289), [pages.ts:1497-1505](../../../../../server/src/prompt/memory/structured/pages.ts#L1497-L1505)
  - **내용:** `rewindPageHeadings`가 삭제·되감기된 관계를 복원할 때 `retainEntry`(`:262-289`), `rewindConvertedRelationships`(`:193-196`), 수동 되돌리기(`pages.ts:1497-1505`)와 달리 `relationshipTargetKey` 중복 검사와 `LIMITS.relationshipsPerPage`(64) 상한 검사를 모두 생략한다. `checkMemoryRow`도 관계 배열 검증을 하지 않으므로 비정상 데이터가 SQLite에 그대로 영속화된다.
  - **프로브 (`w4-refuter-1`, `_w4_refute_batch1.test.ts` 통과, 실제 SQLite `ResourceStore`):** 확정 꼬리 삭제(`reconcile.ts:672`)가 `p1`에 중복 `name:bob` 관계 2건과 `p2`에 65건(>64)을 영속화했고, 브랜치 상속(`inherit.ts:421,505-520`)은 `inheritedRelationships`에서 `p1` 중복은 제거했으나 `p2`에 65건(>64)을 그대로 영속화함을 확인.

- **`W4-D15` (`W4-S6-D1`)** · `P3` · `confirmed` (`w4-refuter-2`) — [server/src/prompt/memory/structured/pages.ts:2045-2055](../../../../../server/src/prompt/memory/structured/pages.ts#L2045-L2055) (`mergedPages`); 소비자: [shared/structuredMemory.ts:1217-1249](../../../../../shared/structuredMemory.ts#L1217-L1249), [1264-1289](../../../../../shared/structuredMemory.ts#L1264-L1289) (`convertLegacyRelationshipsSection`); 대조: [pages.ts:2041-2044](../../../../../server/src/prompt/memory/structured/pages.ts#L2041-L2044), [2152-2157](../../../../../server/src/prompt/memory/structured/pages.ts#L2152-L2157), [patches.ts:228](../../../../../server/src/prompt/memory/structured/patches.ts#L228), [897](../../../../../server/src/prompt/memory/structured/patches.ts#L897), [rebuild.ts:650](../../../../../server/src/prompt/memory/structured/rebuild.ts#L650)
  - **내용:** `mergedPages`는 잠긴 레거시 엔트리 슬롯 섹션에 대해서는 바로 위 `:2041-2044`에서 병합을 거부하고 삭제된 레거시 엔트리 섹션은 `:2152-2157`에서 `merge` 이력을 기록하는 반면, 구조화 관계가 있는 페이지와 잠긴 레거시 `relationships` 섹션 페이지를 병합할 때는 잠금 검사 없이 `convertLegacyRelationshipsSection`을 실행한다. 이 과정에서 `(was: ...)` 줄과 64개 초과 대상이 무음 탈락하고 `target`의 레거시 `relationships` 섹션이 `merge` 이력(`before !== null`) 없이 제거된다.
  - **프로브 (`w4-refuter-2`, `_w4_batch2_probe.test.ts` 통과):** 잠긴 레거시 `goals` 섹션은 `MemoryPageToolRefusal`로 거부된 반면, `(was: ...)`와 66개 대상이 든 잠긴 레거시 `relationships` 섹션은 양방향 병합 모두 성공해 `(was: ...)`와 65~66번 대상을 유실하고 `merge` 이력 없이 섹션을 제거함을 확인.

- **`W4-D16` (`W4-S6-D2`)** · `P3` · `confirmed` (`w4-refuter-2`) — [server/src/prompt/memory/structured/pages.ts:60-65](../../../../../server/src/prompt/memory/structured/pages.ts#L60-L65), [1064-1101](../../../../../server/src/prompt/memory/structured/pages.ts#L1064-L1101) (`changeEntry`); 호출자/소비자: [patches.ts:866-875](../../../../../server/src/prompt/memory/structured/patches.ts#L866-L875), [1214](../../../../../server/src/prompt/memory/structured/patches.ts#L1214), [rebuild.ts:477-494](../../../../../server/src/prompt/memory/structured/rebuild.ts#L477-L494); 대조: [pages.ts:1940-1944](../../../../../server/src/prompt/memory/structured/pages.ts#L1940-L1944)
  - **내용:** `changeEntry`는 `:1067`에서 `sameText = edit.text === before?.text`만 비교하고 `targetPageId`/`targetThreadId` 변경을 확인하지 않는다. 잠기지 않은 `userCorrected` 엔트리에 대해 라이터가 본문은 같지만 다른 `targetPageId`·`targetThreadId`로 업서트하면 `replacesCorrection`과 `entry.highlighted`가 모두 `false`가 되며, `:1087-1089`의 `{ ...before, ...edit.target }`이 링크를 조용히 덮어쓰면서도 `userCorrected: true`를 유지한다. 이후 리빌드(`rebuildSeed` → `rebuildChanges`)는 라이터가 덮어쓴 링크를 보호된 사용자 수정 상태로 간주해 새 대상 페이지·스레드를 시드에 끌어들이고 기존 사용자 대상을 탈락시킨다.
  - **프로브 (`w4-refuter-2`, `_w4_batch2_probe.test.ts` 통과):** `showTargets` → `applyPatches` → `rebuildSeed` → `rebuildChanges` 전 과정에서 `warnings: []`, `targetPageId: "p2"`, `targetThreadId: "t2"`, `userCorrected: true`, `hist.highlighted: false`, `seed.pages = ["ada", "p2"]`, `seed.threads = ["t2"]`가 스왑 후에도 보존됨을 확인.

- **`W4-D17` (`W4-S7-D4`)** · `P3` · `confirmed` (`w4-refuter-2`) — [server/src/llm/openAI/requests.ts:940-947](../../../../../server/src/llm/openAI/requests.ts#L940-L947), [981](../../../../../server/src/llm/openAI/requests.ts#L981), [1414-1421](../../../../../server/src/llm/openAI/requests.ts#L1414-L1421), [1464](../../../../../server/src/llm/openAI/requests.ts#L1464), [server/src/llm/openAI/responses.ts:574-577](../../../../../server/src/llm/openAI/responses.ts#L574-L577), [1059](../../../../../server/src/llm/openAI/responses.ts#L1059); 소비자: [server/src/llm/requests.ts:892-894](../../../../../server/src/llm/requests.ts#L892-L894), [922-924](../../../../../server/src/llm/requests.ts#L922-L924), [1468-1472](../../../../../server/src/llm/requests.ts#L1468-L1472), [1660-1668](../../../../../server/src/llm/requests.ts#L1660-L1668), [1706](../../../../../server/src/llm/requests.ts#L1706), [server/src/lua/runEnded.ts:2-6](../../../../../server/src/lua/runEnded.ts#L2-L6), [server/src/lua/bindings.ts:1299](../../../../../server/src/lua/bindings.ts#L1299); 대조: [anthropic.ts:125-132](../../../../../server/src/llm/anthropic.ts#L125-L132), [google.ts:136-143](../../../../../server/src/llm/google.ts#L136-L143)
  - **내용:** Anthropic·Gemini 도구 루프가 `ctx.signal.aborted || arg.abortSignal?.aborted || hasNoRetry(error) || error.name === "AbortError"`를 모두 재던지기하는 것과 달리, OpenAI Chat(버퍼드·스트리밍)과 Responses 도구 루프는 `hasNoRetry(error)`만 재던지기한다. 탭 요청 중단 시 `CallbackFailedError("The request ended")`를 삼켜 오류 텍스트로 이력에 추가한 뒤 `beforeDispatch`에서 멈추며, 더 나아가 `runInJob`에서 `noRetry`가 없는 `LuaRunEndedError`가 도구 실행 중 발생하면 이를 삼켜 후속 실패 경로(`openAI/requests.ts:981,1464`, `responses.ts:1059`)가 `job.channel`에 허위 `alertError("Failed to fetch model response after tool execution")`를 발행한다.
  - **프로브 (`w4-refuter-2`, `_w4_batch1_probe.test.ts` 통과):** 4개 OpenAI 경로의 탭 중단 동작과 `runInJob` Chat 버퍼드·스트리밍 및 Responses 스트리밍에서 `LuaRunEndedError` 시 허위 `alertError`가 실제 발행됨을 검증.

#### Skeptic 소스·소비자 검증 `P3` 결함 (10건)

##### `W4-S1` (5건)

- **`W4-D18` (`W4-S1-D1`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/routes/structuredMemory.ts:1593](../../../../../server/src/routes/structuredMemory.ts#L1593), [1635](../../../../../server/src/routes/structuredMemory.ts#L1635) (소비자: [shared/structuredMemory.ts:1217-1244](../../../../../shared/structuredMemory.ts#L1217-L1244), [src/lib/Others/StructuredMemory/RelationshipsTab.svelte:50](../../../../../src/lib/Others/StructuredMemory/RelationshipsTab.svelte#L50); 대조: [structuredMemory.ts:2196-2203](../../../../../server/src/routes/structuredMemory.ts#L2196-L2203))
  - `GET /api/memory/structured/:characterId/:chatId/relationship-standings`가 레거시 `relationships` 섹션 해석을 위해 `livePages`를 구성할 때 `aliases: []`를 고정 전달한다(`POST /edits`의 `relationshipAdd`는 `:2196-2203`에서 실제 `aliases`를 포함한 전체 페이지를 로드함). 다른 라이브 페이지의 별칭(alias)으로 참조된 레거시 관계가 `{ kind: "page" }` 대신 `{ kind: "name" }`으로 격하되어 표시된다.
- **`W4-D19` (`W4-S1-D2`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/routes/backupsUpstream.ts:298-303](../../../../../server/src/routes/backupsUpstream.ts#L298-L303), [319-332](../../../../../server/src/routes/backupsUpstream.ts#L319-L332), [server/src/routes/importCharx.ts:135-140](../../../../../server/src/routes/importCharx.ts#L135-L140), [474-482](../../../../../server/src/routes/importCharx.ts#L474-L482) (소비자: [server/src/http/diskSpace.ts:56](../../../../../server/src/http/diskSpace.ts#L56), [server/src/http/fileImport.ts:183](../../../../../server/src/http/fileImport.ts#L183), [209-211](../../../../../server/src/http/fileImport.ts#L209-L211), [366-380](../../../../../server/src/http/fileImport.ts#L366-L380); 대조: [backups.ts:518-524](../../../../../server/src/routes/backups.ts#L518-L524), [chatHistory.ts:767-772](../../../../../server/src/routes/chatHistory.ts#L767-L772))
  - `backups.ts`·`chatHistory.ts`와 달리 `backupsUpstream.ts`와 `importCharx.ts`의 `beforeSpool`은 `Number.isFinite(declared) && declared >= 0` 검사 없이 `Number(declaredLength)`를 `ensureFreeSpace`에 넘긴다. HTTP/2·프록시·인프로세스 요청으로 비숫자·음수 `Content-Length`가 들어오면 `ensureFreeSpace`가 `Error("Invalid disk space estimate")`를 던지고 양 라우트의 `refusal()`이 이를 잡지 않아 HTTP 500으로 실패한다.
- **`W4-D20` (`W4-S1-D3`)** · `P3` · `confirmed, narrower` (`w4-skeptic`) — [server/src/routes/storage.ts:701-711](../../../../../server/src/routes/storage.ts#L701-L711) (계약/동료 경로: [storage.ts:148-195](../../../../../server/src/routes/storage.ts#L148-L195), [799-808](../../../../../server/src/routes/storage.ts#L799-L808), [934-941](../../../../../server/src/routes/storage.ts#L934-L941), [1064-1075](../../../../../server/src/routes/storage.ts#L1064-L1075), [server/src/routes/assetLifecycle.ts:93-146](../../../../../server/src/routes/assetLifecycle.ts#L93-L146), [server/src/data/assetLifecycle.ts:1465](../../../../../server/src/data/assetLifecycle.ts#L1465))
  - `GET /api/remove`가 키별 잠금(`withAssetLocks([fullPath], ...)`)을 획득하지 않고 `fs.rm(fullPath)`과 `assetVerification.forgetVerification(fullPath)`을 실행한다. `/api/write`·`/api/assets/write`·`/api/assets/missing`과 동시에 실행되면 삭제 직후 파일 존재 오판·리스 갱신 또는 잔류 검증 캐시가 발생할 수 있다. **좁혀진 범위:** [self-host-server.md:178](../../../../structure/self-host-server.md#L178)에 기록된 대로 현재 프로덕션 클라이언트는 `GET /api/remove`를 호출하지 않으나, 인증된 활성 엔드포인트로 노출되어 있다.
- **`W4-D21` (`W4-S1-D4`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/routes/promptSnapshots.ts:145-164](../../../../../server/src/routes/promptSnapshots.ts#L145-L164)
  - `GET /api/prompt-snapshots/chat/:chaId/:chatId`의 병합 정렬 비교기(`:159-164`)가 양쪽 `messageIndex`가 non-null일 때만 `a.messageIndex - b.messageIndex`를 비교하고 어느 한쪽이 `null`(분리·리롤 스냅샷)이면 `a.createdAt - b.createdAt`을 비교한다. `messageIndex` 순서와 `createdAt` 순서가 엇갈린 두 라이브 항목 사이에 `messageIndex: null` 스냅샷의 `createdAt`이 놓이면 `a < b`, `b < c`, `c < a` 순환이 생겨 엄격한 약순서(strict weak ordering)를 위반하고 엔진 의존적인 정렬 결과를 낸다.
- **`W4-D22` (`W4-S1-D5`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/routes/importModule.ts:86-150](../../../../../server/src/routes/importModule.ts#L86-L150), [265-273](../../../../../server/src/routes/importModule.ts#L265-L273); [server/src/routes/importPng.ts:162-245](../../../../../server/src/routes/importPng.ts#L162-L245); [server/src/routes/importRealm.ts:239-270](../../../../../server/src/routes/importRealm.ts#L239-L270), [629-638](../../../../../server/src/routes/importRealm.ts#L629-L638) (대조: [importCharx.ts:135-140](../../../../../server/src/routes/importCharx.ts#L135-L140), [213](../../../../../server/src/routes/importCharx.ts#L213); [backups.ts:523](../../../../../server/src/routes/backups.ts#L523), [544](../../../../../server/src/routes/backups.ts#L544), [585](../../../../../server/src/routes/backups.ts#L585); [backupsUpstream.ts:301](../../../../../server/src/routes/backupsUpstream.ts#L301), [315](../../../../../server/src/routes/backupsUpstream.ts#L315); [chatHistory.ts:665](../../../../../server/src/routes/chatHistory.ts#L665), [768-780](../../../../../server/src/routes/chatHistory.ts#L768-L780))
  - `importCharx.ts`·백업·히스토리 임포트와 달리 `importModule.ts`·`importPng.ts`·`importRealm.ts` 준비 경로가 `ensureFreeSpace` 디스크 여유 사전 검사(`beforeSpool` 및 에셋·스테이징 쓰기 전)와 `InsufficientStorageError` → `507` 매핑을 모두 생략한다. 디스크 여유가 부족한 볼륨에서 사전 거절 없이 `ENOSPC`까지 쓰기를 진행한 뒤 일반 500 오류로 실패한다.

##### `W4-S3` (2건)

- **`W4-D23` (`W4-S3-D3`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/data/exportScrub/runner.ts:16](../../../../../server/src/data/exportScrub/runner.ts#L16), [53](../../../../../server/src/data/exportScrub/runner.ts#L53), [server/src/data/exportScrub/worker.ts:75-81](../../../../../server/src/data/exportScrub/worker.ts#L75-L81), [91-120](../../../../../server/src/data/exportScrub/worker.ts#L91-L120) (소비자: [server/src/routes/backups.ts:355](../../../../../server/src/routes/backups.ts#L355); 대조: [server/src/data/restore/validateRunner.ts:42](../../../../../server/src/data/restore/validateRunner.ts#L42), [server/src/data/upstream/importRunner.ts:71](../../../../../server/src/data/upstream/importRunner.ts#L71), [server/src/data/upstream/exportRunner.ts:58](../../../../../server/src/data/upstream/exportRunner.ts#L58), [server/src/data/chatHistoryFile/runner.ts:45](../../../../../server/src/data/chatHistoryFile/runner.ts#L45), [server/src/data/upstream/assetReferences.ts:16-17](../../../../../server/src/data/upstream/assetReferences.ts#L16-L17))
  - 다른 모든 데이터 워커 러너가 `resourceLimits`와 `ERR_WORKER_OUT_OF_MEMORY` 처리를 두는 것과 달리 `exportScrub/runner.ts`는 힙 제한 없이 워커를 생성하며, `exportScrub/worker.ts:75-81`은 `{`/`[`로 시작하는 문자열에 대해 중첩 깊이 제한 없이(`assetReferences.ts:16-17`은 깊이 2 제한) 반복 `JSON.parse()`를 수행해 대형 전체 내보내기 시 워커 메모리 급증·프로세스 OOM 위험을 높인다.
- **`W4-D24` (`W4-S3-D4`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/data/upstream/importDatabase.ts:477-482](../../../../../server/src/data/upstream/importDatabase.ts#L477-L482) (참조: [shared/presetTemplates.ts:388-398](../../../../../shared/presetTemplates.ts#L388-L398), [server/src/tests/upstreamImportSettings.test.ts:829-856](../../../../../server/src/tests/upstreamImportSettings.test.ts#L829-L856))
  - `migrateRoot`가 `:480-481`에서 `if (root.mainPrompt === oldJailbreak) { root.mainPrompt = defaultJailbreak; }`를 실행해 `root.jailbreak` 대신 `root.mainPrompt`를 비교·치환한다. 레거시 업스트림 백업의 `root.jailbreak === oldJailbreak`가 마이그레이션되지 않고, 반대로 `mainPrompt`가 `oldJailbreak`과 일치하면 `defaultJailbreak`으로 덮어써진다. _(참고: 업스트림 RisuAI 원코드에서 유래한 패턴으로 보이나 테스트·가이드에 의도적 보존으로 명시되어 있지 않다.)_

##### `W4-S4` (1건)

- **`W4-D25` (`W4-S4-D8`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/prompt/triggers.ts:1764-1791](../../../../../server/src/prompt/triggers.ts#L1764-L1791) (특히 `:1777-1780`; UI 기본값: [src/lib/SideBars/Scripts/TriggerV2List.svelte:1385-1396](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1385-L1396); 테스트: [server/src/tests/triggerRuntime.dataEffects.test.ts:318-343](../../../../../server/src/tests/triggerRuntime.dataEffects.test.ts#L318-L343))
  - `v2QuickSearchChat`가 최근 `depth`개 메시지를 추출할 때 `chat.message.slice(0 - depth)`를 사용한다. `depth === 0`(예: 변수 깊이 `"0"` 또는 명시적 `"0"`)이면 `slice(0)`이 되어 0건이 아니라 전체 채팅 이력을 스캔하고, 음수 `depth`에서도 `slice(|depth|)`로 뒤쪽 이력을 스캔한다.

##### `W4-S5` (1건)

- **`W4-D26` (`W4-S5-D4`)** · `P3` · `confirmed, narrower` (`w4-skeptic`) — [server/src/prompt/memory/structured/importPackage.ts:25-28](../../../../../server/src/prompt/memory/structured/importPackage.ts#L25-L28), [342-357](../../../../../server/src/prompt/memory/structured/importPackage.ts#L342-L357) (소비자: [server/src/routes/structuredMemory.ts:327-339](../../../../../server/src/routes/structuredMemory.ts#L327-L339), [2707-2711](../../../../../server/src/routes/structuredMemory.ts#L2707-L2711); 클라이언트: [src/ts/process/structuredMemory.svelte.ts:1722-1739](../../../../../src/ts/process/structuredMemory.svelte.ts#L1722-L1739))
  - `parseMemoryPackage`는 `files` 배열에 동일한 `timeline.md`·`threads.md`·`facts.md` 경로가 중복 존재할 때 거부하지 않고 나중 항목으로 조용히 덮어쓴다(`parseImportFiles`도 중복 경로를 거부하지 않음). 두 번째 항목이 파싱 불가하면 `read()`가 `undefined`를 반환해 앞선 정상 파일을 소실시키며, `threads.md`의 경우 `missingThreads`를 유발해 `openThreads.close`/`transitions`까지 제거된다. **좁혀진 범위:** 클라이언트 ZIP 업로더 `packageFiles`는 `fflate.unzipSync`가 경로 키 맵 객체를 반환하므로 중복 경로는 클라이언트 측에서 먼저 마지막 항목으로 접히고, 배열 중복은 `parseMemoryPackage` 직접 호출 및 `POST /import` API 페이로드에서 직접 재현된다.

##### `W4-S7` (1건)

- **`W4-D27` (`W4-S7-D5`)** · `P3` · `confirmed` (`w4-skeptic`) — [server/src/llm/openAI/requests.ts:883-901](../../../../../server/src/llm/openAI/requests.ts#L883-L901) (버퍼드), [1349-1374](../../../../../server/src/llm/openAI/requests.ts#L1349-L1374) (스트리밍)
  - OpenAI Chat 도구 루프가 `messages`에 원본 `tool_calls` 전체를 포함한 어시스턴트 메시지를 먼저 푸시한 뒤(`:883`, `:1365`), `function.name`이 없거나(버퍼드·스트리밍) `function.arguments`가 누락된(버퍼드) `tool_calls` 항목을 만나면 대응 `role: "tool"` 메시지를 추가하지 않고 `continue`로 건너뛴다. 그 결과 후속 턴 요청(`:959`, `:1435`)에 `tool_call_id` 짝이 맞지 않는 `assistant(tool_calls)` 시퀀스가 전송되어 프로바이더가 HTTP 400으로 거절한다.

---

## 확정 비효율 (6건: `High` 0건, `Med` 6건)

### `High` 비효율 (0건)

Wave 4에서는 확정된 `High` 등급 비효율이 없다.

---

### `Med` 비효율 (6건)

- **`W4-E1` (`W4-S2-E1`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/data/resourceStore.ts:2964-3013](../../../../../server/src/data/resourceStore.ts#L2964-L3013) (특히 `:2998-3008`; 유일 프로덕션 호출자 및 대조: [server/src/data/assetLifecycle.ts:161-175](../../../../../server/src/data/assetLifecycle.ts#L161-L175), [1299-1302](../../../../../server/src/data/assetLifecycle.ts#L1299-L1302), [1317-1333](../../../../../server/src/data/assetLifecycle.ts#L1317-L1333); 테스트: [server/src/tests/resourceStore.test.ts:1976-1993](../../../../../server/src/tests/resourceStore.test.ts#L1976-L1993))
  - **원인 및 영향:** `assetLifecycle.ts:161-175`의 `recognize`는 `"/api/asset/"`와 `"/sw/img/"` 접두사를 대소문자 구분으로 매칭(뒤따르는 hex만 대소문자 무관)하고 히스토리 조회(`:1331`)도 이를 사전 필터로 활용한다. 그러나 라이브 스토어 `readAssetReferenceText`(`resourceStore.ts:2998-3005`)는 `instr(${column}, '/api/asset/') > 0 OR instr(${column}, '/sw/img/') > 0` 선행 가드 없이 모든 24개 `(테이블, 컬럼)` 쌍에서 `EXISTS (SELECT 1 FROM (SELECT lower(${column}) AS folded LIMIT 1) WHERE ...)`를 실행한다. `sweep` 배치(최대 50키 → `lower.length` 최대 100)에서 일반 비매칭 행마다 수 MB 텍스트의 `lower()` 복사본을 만들고 최대 100회 `instr`을 서빙 스레드에서 동기 수행한다(문서화된 D6/D13 배치별 재실행 결정과 별개로 단일 `readAssetReferenceText` 스캔 자체의 불필요한 비용).

- **`W4-E2` (`W4-S4-E1`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/prompt/embeddings.ts:1206-1252](../../../../../server/src/prompt/embeddings.ts#L1206-L1252) (컨텍스트 경로), [1333-1356](../../../../../server/src/prompt/embeddings.ts#L1333-L1356) (비컨텍스트 API 경로); 소비자: [server/src/data/vectorCache.ts:387-437](../../../../../server/src/data/vectorCache.ts#L387-L437)
  - **원인 및 영향:** 동시 임베딩 작업이 `TaskRateLimiter` 대기 중 선행 작업이 SQLite `VectorCache`를 이미 채웠을 때, 후속 작업은 `this.env.cache.getMany(...)`로 캐시 히트를 감지해 HTTP 호출은 생략하지만 그 캐시된 벡터들을 여전히 `saveVector(...)` / `storeResults(...)`로 넘긴다. `vectorCache.set()`은 기존 키를 건너뛰지 않고 매 호출마다 동기 `BEGIN IMMEDIATE` → `bytesOf` 조회 → `INSERT OR REPLACE` → `COMMIT`을 수행해 메인 스레드에서 불필요한 SQLite 쓰기 트랜잭션을 반복한다.

- **`W4-E3` (`W4-S4-E2`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/prompt/assemble.ts:3457](../../../../../server/src/prompt/assemble.ts#L3457), [3510](../../../../../server/src/prompt/assemble.ts#L3510), [4845-4849](../../../../../server/src/prompt/assemble.ts#L4845-L4849) (대조: `entrySignature`·`signatureBuckets` [3997-4041](../../../../../server/src/prompt/assemble.ts#L3997-L4041))
  - **원인 및 영향:** 동일 파일의 `entrySignature`/`signatureBuckets`가 base64 미디어 문자열 직렬화·해싱을 명시적으로 회피하는 것과 달리, `protectedEntries.size > 0`(Structured Memory·HypaV3 활성 시)에서 호출되는 `removableEntryKey`는 `editRequest` 전후 모든 엔트리의 `chat.multimodals` 전체 base64 페이로드를 `JSON.stringify` + SHA-256 해싱한다. 인레이나 `{{asset_prompt::...}}` 이미지가 있는 채팅에서 매 전송마다 수 MB 동기 할당·해싱이 발생한다.

- **`W4-E4` (`W4-S4-E3`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/prompt/assemble.ts:1681-1705](../../../../../server/src/prompt/assemble.ts#L1681-L1705); 소비자: [server/src/prompt/lorePlacement.ts:229-273](../../../../../server/src/prompt/lorePlacement.ts#L229-L273), [325-355](../../../../../server/src/prompt/lorePlacement.ts#L325-L355)
  - **원인 및 영향:** Snapshot 로어 모드 주석(`:1682-1683`)은 카드 재구축이 확정되면 비활성 `retained` 슬롯에 CBS 시간을 쓰지 않는다고 명시하지만, `:1686`의 조건이 `reasons.size === 0` 대신 `!reasons.has("initial") && !reasons.has("expired")`로 되어 있다. `loreSnapshotReasons`가 이미 `"overBudget"`을 추가해 재구축이 확정된 경우에도(`composeLoreSnapshot` `:325-355`는 `reasons.size > 0`이면 모든 `retained`를 버리며 `"overBudget"`이 있으면 `"entryChanged"` 추가 여부와 무관하게 `:353` 분기를 탐) 모든 `retained` 슬롯을 CBS 파싱해 예산을 낭비하고(폐기될 슬롯의 CBS 오류가 전송을 중단시킬 수도 있음) 불필요한 CPU를 소모한다.

- **`W4-E5` (`W4-S5-E1`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/prompt/memory/hypav3.ts:1651](../../../../../server/src/prompt/memory/hypav3.ts#L1651), [1683](../../../../../server/src/prompt/memory/hypav3.ts#L1683), [1818](../../../../../server/src/prompt/memory/hypav3.ts#L1818), [1836](../../../../../server/src/prompt/memory/hypav3.ts#L1836), [1866-1877](../../../../../server/src/prompt/memory/hypav3.ts#L1866-L1877) (`selectStandard`); [1984](../../../../../server/src/prompt/memory/hypav3.ts#L1984), [2016](../../../../../server/src/prompt/memory/hypav3.ts#L2016), [2173](../../../../../server/src/prompt/memory/hypav3.ts#L2173), [2191](../../../../../server/src/prompt/memory/hypav3.ts#L2191), [2223-2234](../../../../../server/src/prompt/memory/hypav3.ts#L2223-L2234) (`selectExperimental`)
  - **원인 및 영향:** 두 HypaV3 선택기 모두 매 전송마다 (1) `!selectedSummaries.includes(e)` 3회 선형 필터($O(N^2)$), (2) `selectedSummaries.sort((a, b) => data.summaries.indexOf(a) - data.summaries.indexOf(b))`($O(N^2 \log N)$), (3) 4개 메트릭 버킷의 `data.summaries.findIndex((sum) => sum === selected)`($O(N^2)$)를 수행한다. `Set<Summary>`와 `Map<Summary, number>` 인덱싱으로 $O(N \log N)$ 축소 가능하다.

- **`W4-E6` (`W4-S6-E1`)** · `Med` · `confirmed` (`w4-skeptic`) — [server/src/prompt/memory/structured/retrieve.ts:805-830](../../../../../server/src/prompt/memory/structured/retrieve.ts#L805-L830) (`pageKnowledge`), [848-868](../../../../../server/src/prompt/memory/structured/retrieve.ts#L848-L868) (`unawareFacts`), [984-995](../../../../../server/src/prompt/memory/structured/retrieve.ts#L984-L995) (`relatedEntries`), [1359-1400](../../../../../server/src/prompt/memory/structured/retrieve.ts#L1359-L1400) (`relatedPages`) (소비자: [step.ts:456](../../../../../server/src/prompt/memory/structured/step.ts#L456))
  - **원인 및 영향:** 매 전송 핫 패스에서 `pageKnowledge`·`unawareFacts`·`relatedEntries`가 정렬 비교기 내부마다 `factVectorText`/`entryVectorText` 문자열을 반복 생성(`O(F log F)`·`O(E log E)`)하고, `relatedPages`가 상위 `RETRIEVAL_LIMITS.pageCandidates`(24)건으로 슬라이스(`:1396-1400`)하기 전에 매칭된 모든 자동 페이지에 대해 `shownLine`(`pageKnowledge`·`unawareFacts`·`relatedSections`·`relatedEntries` 포함)을 선행 계산한다. 유사도 점수를 사전 매핑하면 반복 문자열 할당과 불필요한 렌더링을 줄일 수 있다.

---

## 반증/기각 및 기등록 제외 항목 요약

### 반증/기각 항목 (`Refuted`, 1건)

추후 감사에서 동일 가설을 중복 추적하지 않도록 반증 근거와 프로브 결과를 기록한다.

1. **`W4-S5-D2`** (제안 `P2` → **`refuted`**, `w4-refuter-1`, Vitest 프로브) — [server/src/prompt/memory/memoryTasks.ts:901](../../../../../server/src/prompt/memory/memoryTasks.ts#L901), [1095](../../../../../server/src/prompt/memory/memoryTasks.ts#L1095), [1219](../../../../../server/src/prompt/memory/memoryTasks.ts#L1219)에서 분리 메모리 태스크가 실행 중 상속된 `owner.supaMemory`/`alwaysToggleOn` 해제를 재검사하지 않고 명시적 `current?.memoryEnabled === false`만 확인한다는 주장:
   - **반박 근거:** [docs/structure/memory.md:189-194](../../../../structure/memory.md#L189-L194)와 [memoryTasks.ts:344-346](../../../../../server/src/prompt/memory/memoryTasks.ts#L344-L346)이 수락 시점(`startChecks`)에만 전체 스코프로 스위치를 해석하고 윈도우·커밋 경계에서는 저장된 채팅의 명시적 `memoryEnabled: false`(`memoryOff`)와 `chat.memoryMode`만 경량 재검사함을 명시적 계약으로 문서화·고정하고 있다(커밋 `d52aa7964`, `af0c76c54`, `0c223691d`). 또한 UI 채팅 토글은 항상 명시적 `{ memoryEnabled: on }`을 기록하며([src/ts/storage/chatMemory.svelte.ts:21-23](../../../../../src/ts/storage/chatMemory.svelte.ts#L21-L23)), `character.supaMemory`에는 별도 UI 토글이 없다.
   - **프로브 (`_w4_refute_batch1.test.ts` 통과):** `chat.memoryEnabled === undefined` 상태에서 실행 중 `owner.supaMemory = false` 변경 후 HypaV3·Structured Memory 태스크가 문서화된 계약대로 계속 진행함을 실증.

---

### 기등록/문서화 제외 항목 (`Already Recorded`)

#### 이전 웨이브에 이미 기록된 Wave 4 파일 연관 항목

- **`server/src/data/chatStore.ts:1936-1938,4260-4265`** (`readRecentMessages`의 휴지통 채팅 반환, `D7`) — [Wave 2 `W2-D13`](wave2-content-plugins-cbs-network.md)에 기등록.
- **`server/src/data/resourceStore.ts:1844-1849`** (`ownCharacterTrashTime` 서버 시각 교체와 200 유실 409 재시도 충돌) — [Wave 3 `W3-D8`](wave3-process-storage-shared-http.md)에 기등록.
- **`server/src/llm/redact.ts:130`, `server/src/data/upstream/exportDatabase.ts:873`, `server/src/prompt/embeddings.ts:457`** (`SECRET_QUERY_FIELDS`의 `api-key`·`x-api-key`·`x-goog-api-key` 누락 소비자) — [Wave 2 `W2-D17`](wave2-content-plugins-cbs-network.md) 및 [Wave 3 `W3-D4`](wave3-process-storage-shared-http.md)에 기등록.

#### 샤드별 사전 제외(백로그·가이드 기등록) 항목

- **`W4-S1`:** `backups.ts:448` / `planImport:836` 16 MiB 매니페스트 초과 (`found-issues.md:575`), `generations.ts:264-269` `selectedPersonaId` 주석 (`found-issues.md:588`), `importCharx.ts:202` 비-카드 `.json` 에셋 무시 (`found-issues.md:137`), `resources.ts:524-546` `revisions` 라우트 충돌 (`found-issues.md:614`), `structuredMemory.ts:398-404` 쉼표 포함 ID 분할 (`found-issues.md:700`), `structuredMemory.ts:2109-2125` 스레드 이름 덮어쓰기 (`found-issues.md:760`), `resourceBoot.ts:164-169` 해시 재계산 (`server-resources.md` Known Hazards).
- **`W4-S2`:** `assetLifecycle.ts:1104-1108,1414-1420` `ASSET_LIST_CAP` 미보충 (`found-issues.md:63`), `kinds.ts:94` `revisions` 충돌 (`found-issues.md:614`), `chatStore.ts:2224-2225` 윈도우 플래너 메타 카운트 주석 (`found-issues.md:348`), `assets.md` D6/D13 배치 재마크 및 `server-resources.md` 문서화 제한.
- **`W4-S3`:** `normalize/characters.ts:27` `effect: [null]` (`found-issues.md:548`), `memoryStore.ts:73,2117`·`chatStore.ts:438-446` 주석 `facts` 누락 (`found-issues.md:738`), `exportScrub/worker.ts:19-26` `authRefreshes` 보존 (`backup-sync-hub.md`), `normalize/collections.ts:90-114` 레거시 폴더 (`server-resources.md` Known Hazards), `chatHistoryLoss.ts:72-87`·`snapshots.ts`·`chatHistoryStore.ts` 가이드 문서화 제한.
- **`W4-S4`:** `runner.ts:418-430`·`lorePlacement.ts:361` `presetChain` 스냅샷 재구축 (`found-issues.md:172`), `triggers.ts:738` `effect: [null]` (`found-issues.md:548`), `triggers.ts:1196,2155` `$$`/`$&` 치환 순서 (`triggerRuntime.dataEffects.test.ts:384-415` 오라클 고정), `v2Calculate` CBS 예산 외부 실행 (`scripts-triggers.md` Known Hazards), `gemma.ts` Llama 3 페이로드 (`tokenizers.md`).
- **`W4-S5`:** `facts.ts:106-107,159` 억제 팩트 임베딩 (`found-issues.md:713`).
- **`W4-S6`:** `writer.ts:1654,1713` 억제 팩트 임베딩 (`found-issues.md:713`), `patches.ts:857-860`·`prompts.ts:211,630` 미열거 스레드 링크 (`found-issues.md:726`), `pages.ts:2520-2524` 퍼지 리비전 경합 (`found-issues.md:687`), `rebuild.ts:477-481` 스레드 리빌드 확인 문구 (`found-issues.md:749`), `retrieve.ts:1761` flow 비활성 `MAX_SAFE_INTEGER` (`retrieve.test.ts:902-903` 테스트 고정), `writer.md` Known Hazards.
- **`W4-S7`:** `outer.ts:196,217-237`·`requests.ts:1096,1122-1134` 짧은 응답 재시도 도구 중복 실행 (`found-issues.md:411`), `credentials.ts:52` 공백 전용 API 키 (`found-issues.md:397`), Anthropic SSE 내부 `error` 이벤트 텍스트화 (`llm-requests.md` Known Hazards), Gemini 오디오 `setAsset`·NovelList 이중 슬래시·`requestOpenAILegacyInstruct`·레거시 포맷 분류 제외 (테스트 및 `llm-requests.md` 고정).
