# Wave 3 정적 감사 보고서 — 프로세스·채팅/리소스 스토어·초안 저널·공유 모듈·서버 HTTP/잡 (2026-12-20)

- **기준 커밋:** `66967648e` (`docs(structure): clarify proxy body buffering and Gemini tool follow-up returns`, 브랜치 `dev`)
- **감사 일자:** `2026-12-20`
- **범위:** 4-Wave 28-Shard 전체 코드베이스 정적 감사 중 **Wave 3** — **7개 샤드(`W3-S1`~`W3-S7`), 213개 파일 / 94,330 LOC** (100% 매니페스트 완독)
  - **`W3-S1`** (35파일, 15,220 LOC): `src/ts/process/*` 루트 N–Z(`prompt.ts`, `processzip.ts`, `rerollCandidates.ts`, `serverCommands.ts`, `stableDiff.ts`, `structuredMemory.svelte.ts`, `transformers.ts`, `tts.ts`, `webllm.ts` 등), `src/ts/process/dynamicutils/*`, `src/ts/process/files/*`, `src/ts/process/memory/*`, `src/ts/process/request/*`, `src/ts/process/templates/*`
  - **`W3-S2`** (14파일, 13,068 LOC): `src/ts/storage/chatStore.svelte.ts` (10,574 LOC), `chatBinding.svelte.ts`, `chatBindingPick.ts`, `chatEdits.ts`, `chatFieldDraft.svelte.ts`, `chatMemory.svelte.ts`, `chatSettingsCopy.ts`, `messageEditorDrafts.svelte.ts`, `messagePositions.ts`, `selection.svelte.ts`, `src/ts/checkpoints/*` (4개)
  - **`W3-S3`** (8파일, 15,302 LOC): `src/ts/storage/resourceSync.svelte.ts` (7,646 LOC), `records.svelte.ts` (3,430 LOC), `settingsViews.svelte.ts` (1,093 LOC), `bootCache.ts` (1,027 LOC), `resourceClient.ts` (937 LOC), `collectionStore.svelte.ts` (932 LOC), `recordMerge.ts` (209 LOC), `resourceFlushWait.ts` (28 LOC)
  - **`W3-S4`** (32파일, 10,366 LOC): `src/ts/storage/*` 잔여 32개 파일(`draftJournal.ts`, `journalRecovery.ts`, `journalEligibility.ts`, `recoveryDrafts.svelte.ts`, `characterStore.svelte.ts`, `characterVersions.svelte.ts`, `characterOrder.ts`, `assetClient.ts`, `assetQueue.ts`, `assetLifecycleClient.ts`, `llmSecrets.svelte.ts`, `auxSecrets.ts`, `presets.svelte.ts`, `snapshots.svelte.ts`, `serverAuth.ts`, 각종 임포트 클라이언트 등)
  - **`W3-S5`** (46파일, 11,064 LOC): `shared/*` 루트 파일 A–M (`assetBatch.ts`, `characters.ts`, `characterVersions.ts`, `charxImport.ts`, `chats.ts`, `chatValidation.ts`, `cssImportPolicy.ts`, `database.ts`, `diagnostics*.ts`, `jobs.ts`, `llmSecrets.ts`, `localNetwork.ts`, `logRedaction.ts`, `memory.ts`, `mutationValidation.ts` 등)
  - **`W3-S6`** (37파일, 12,290 LOC): `shared/*` 루트 파일 N–Z (`presets.ts`, `presetTemplates.ts`, `prompt.ts`, `promptCacheDiff.ts`, `recordPatch.ts`, `remoteCommands.ts`, `rerollCandidates.ts`, `resources.ts`, `sections.ts`, `structuredMemory.ts`, `taskRateLimiter.ts`, `triggers.ts`, `upstreamBackup.ts` 등)
  - **`W3-S7`** (41파일, 17,020 LOC): `server/src/*` 루트 (`app.ts`, `main.ts`, `remoteCommands.ts`, `listenConfig.ts` 등 7개), `server/src/http/*` (16개), `server/src/jobs/*` (13개), `server/src/push/*` (2개), `server/src/diagnostics/*` (3개)
- **감사 렌즈 및 컷오프:** 실재 **결함(`P1` / `P2` / `P3`)** 및 **비효율(`High` / `Med`)**만 채택. `Low` 미세 최적화, Dead code, 단순 스타일·네이밍 지적, [`known-issues.md`](../../../../backlog/known-issues.md)·[`found-issues.md`](../../../../backlog/found-issues.md)·가이드 `Known Hazards`·이전 웨이브 보고서([Wave 1](wave1-ui-settings-screens.md), [Wave 2](wave2-content-plugins-cbs-network.md)) 기등록 항목은 제외.
- **검증 방식:**
  - **Finders (7명, 읽기 전용):** 각 샤드 매니페스트의 모든 파일을 처음부터 끝까지 완독하고 소비자 코드(`file:line`), [`STRUCTURE.md`](../../../../../STRUCTURE.md) 불변식(`D1`~`D7`, `P1`~`P2`, `S1`~`S4`, `U1`~`U5`, `T2`), 담당 가이드 `Known Hazards`, 백로그를 대조해 23건의 후보를 접수.
  - **Skeptic (`w3-skeptic`, Gemini Neon XHigh):** 7개 샤드의 100% 매니페스트 커버리지(213/213 파일, 94,330 LOC)를 검증하고, 모든 `P1`/`P2` 및 동시성·동기화·저널·서버 가드 도달성이 비자명한 `P3` 후보 11건을 두 Refuter에 균등 분배했으며, 나머지 `P3`/`Med` 12건을 사이트·소비자·가이드·백로그 원문 대조로 직접 검증.
  - **Refuters (`w3-refuter-1`·`w3-refuter-2`, Gemini Neon XHigh, 격리 `share` 워크트리):** 배정된 11건 전량에 대해 `V2`/`V3`/`V7` 준수 결정론적 Vitest 프로브 테스트를 작성·실행(`w3-refuter-1` 5개 프로브 파일 전량 통과, `w3-refuter-2` 4개 프로브 파일 11/11 통과)한 뒤 임시 프로브 파일을 전부 삭제하고 `git status --short` 클린 상태를 확인.
- **등급 및 판정 기준:** [2026-12-19 정적 감사 보고서](../static-audit-2026-12-19.md)의 결함(`P1`/`P2`/`P3`)·비효율(`High`/`Med`)·판정(`confirmed`/`confirmed, narrower`/`refuted`) 기준을 따른다.

---

## 샤드별 커버리지 및 집계 요약

총 **213개 파일(94,330 LOC)**을 완독해 **23건**의 후보(결함 20, 비효율 3)가 접수되었으며, 검증 결과 **22건 확정**(결함 **19건**: `P1` 0, `P2` 5, `P3` 14; 비효율 **3건**: `High` 0, `Med` 3), **1건 기각(`Refuted`)**으로 최종 정리되었다. (`W3-S5-D1`의 `x-goog-api-key` 쿼리 누락은 [Wave 2 `W2-D17`](wave2-content-plugins-cbs-network.md)에 이미 기록되어 있어 신규 범위인 `api-key`·`x-api-key`로 축소 확정했다.)

### 샤드별 집계

| 샤드     | 담당 영역                                                      | 파일 수 |        LOC | 접수   | 확정   | 기각(`Refuted`) | P1    | P2    | P3     | High  | Med   |
| -------- | -------------------------------------------------------------- | ------: | ---------: | ------ | ------ | --------------- | ----- | ----- | ------ | ----- | ----- |
| `W3-S1`  | `src/ts/process/*` (N–Z, `dynamicutils`/`files`/`memory`/요청) |      35 |     15,220 | 8      | 7      | 1               | 0     | 1     | 6      | 0     | 0     |
| `W3-S2`  | `chatStore.svelte.ts` 등 채팅 스토어·바인딩·`checkpoints/*`    |      14 |     13,068 | 2      | 2      | 0               | 0     | 1     | 0      | 0     | 1     |
| `W3-S3`  | `resourceSync`, `records`, `settingsViews`, `bootCache` 등     |       8 |     15,302 | 2      | 2      | 0               | 0     | 0     | 1      | 0     | 1     |
| `W3-S4`  | `src/ts/storage/*` 잔여 (`draftJournal`, `character*`, 에셋)   |      32 |     10,366 | 5      | 5      | 0               | 0     | 1     | 4      | 0     | 0     |
| `W3-S5`  | `shared/*` 루트 (A–M)                                          |      46 |     11,064 | 3      | 3      | 0               | 0     | 1     | 1      | 0     | 1     |
| `W3-S6`  | `shared/*` 루트 (N–Z)                                          |      37 |     12,290 | 1      | 1      | 0               | 0     | 0     | 1      | 0     | 0     |
| `W3-S7`  | `server/src/*` 루트, `http/*`, `jobs/*`, `push/*`, `diag/*`    |      41 |     17,020 | 2      | 2      | 0               | 0     | 1     | 1      | 0     | 0     |
| **합계** | **Wave 3 전체 (100% 매니페스트 커버)**                         | **213** | **94,330** | **23** | **22** | **1**           | **0** | **5** | **14** | **0** | **3** |

### 검증 주체별 판정 집계

| 검증 주체                         | 대상   | `confirmed` | `confirmed, narrower` | `refuted` | 등급 조정                                             |
| --------------------------------- | ------ | ----------- | --------------------- | --------- | ----------------------------------------------------- |
| `w3-refuter-1` (Vitest 프로브)    | 6      | 3           | 2                     | 1         | `W3-S1-D1` (`P2→P3`), `W3-S1-D2` (`P2→P3`)            |
| `w3-refuter-2` (Vitest 프로브)    | 5      | 2           | 3                     | 0         | 없음 (`W3-S5-D1`은 Wave 2 중복 `x-goog-api-key` 제외) |
| `w3-skeptic` (소스·소비자·가이드) | 12     | 11          | 1                     | 0         | 없음                                                  |
| **전체 합계**                     | **23** | **16**      | **6**                 | **1**     | **2건 하향** (`P2→P3` 2건)                            |

---

## 확정 결함 (19건: `P1` 0건, `P2` 5건, `P3` 14건)

### `P1` 결함 (0건)

Wave 3에서는 확정된 `P1` 결함이 없다. `shared/*` 전 파일의 `T2` 규칙(클라이언트/서버 임포트 격리·확장자 명시·지워지는 TypeScript 구문) 및 `D3` 영속 철자 보존, `server/src/http/pluginProxyGuard.ts` SSRF·DNS 핀닝·리다이렉트 헤더 제거, `server/src/jobs/generationJobs.ts` `D6`/`D7` 게이트 및 `S2` `lowLevelAccess` 전파, `server/src/diagnostics/*` 파일 경계는 모두 정상 유지됨을 확인했다.

---

### `P2` 결함 (5건)

#### `W3-D1` (`W3-S2-D1`) · `P2` · `confirmed` (`w3-refuter-2`) — 거절·격리된 신규 채팅 생성을 폐기(Discard)하면 저장 불가 유령 채팅이 남아 후속 편집 유실 및 `flushResources()` 영구 거부 발생

- **위치:**
  - [chatStore.svelte.ts:6484-6500](../../../../../src/ts/storage/chatStore.svelte.ts#L6484-L6500) (`discardRefusedChat`), [8147-8156](../../../../../src/ts/storage/chatStore.svelte.ts#L8147-L8156) (`applyRemoteChat`), [8718-8740](../../../../../src/ts/storage/chatStore.svelte.ts#L8718-L8740) (`removeRemoteChat`, 특히 `:8724-8725`), [9049-9052](../../../../../src/ts/storage/chatStore.svelte.ts#L9049-L9052) (`applyRemoteCollection`), [7084-7092](../../../../../src/ts/storage/chatStore.svelte.ts#L7084-L7092) (`takeChatWork`)
  - 소비자/진입 경로: [RefusedDataBanner.svelte:154](../../../../../src/lib/UI/RefusedDataBanner.svelte#L154), [resourceSync.svelte.ts:2822-2841](../../../../../src/ts/storage/resourceSync.svelte.ts#L2822-L2841) (`discardRefused`), [3513](../../../../../src/ts/storage/resourceSync.svelte.ts#L3513), [3605](../../../../../src/ts/storage/resourceSync.svelte.ts#L3605), [4009](../../../../../src/ts/storage/resourceSync.svelte.ts#L4009) (`quarantineChat`), [7268-7280](../../../../../src/ts/storage/resourceSync.svelte.ts#L7268-L7280) (`flushResources`); [chatStore.svelte.ts:7875-7880](../../../../../src/ts/storage/chatStore.svelte.ts#L7875-L7880) (`recoverChatConflicts`), [10457-10464](../../../../../src/ts/storage/chatStore.svelte.ts#L10457-L10464) (`finishDeferredReload`)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` / `D4` (거절된 로컬 생성 폐기 시 미러를 서버 상태와 일치시켜 미저장 멤버가 남지 않게 해야 함)
- **원인 및 consumer 흐름:** 서버에 한 번도 커밋되지 않은 신규 채팅(`chatRevisions`·`trashRevisions` 항목 없음)의 생성이 `quarantineChat`(예: `413`/`400` 크기·검증 거절) 또는 `quarantineRefusedCreate`(409/지연 리로드 후 0 ms `"hydrate"` 완료 뒤)로 격리된 상태에서 사용자가 Discard(`RefusedDataBanner.svelte:154` → `discardRefused` → `discardRefusedChat`)를 실행하면 다음이 연쇄 발생한다.
  1. `readRefs`가 `{ revision: null, data: null }`을 반환한다.
  2. `discardRefusedChat`(`:6498`) → `acceptRemoteChat(..., { capture: false })` → `discardChatWork`(초기 `create` 작업 폐기) → `applyRemoteChat`(`:8151-8155`)가 `removeRemoteChat(ref.chaId, ref.chatId)`를 호출한다.
  3. `removeRemoteChat`(`:8724-8725`)은 `const revision = latestChatRevision(key); if (index === -1 || !revision || ...) return false;`에서 미생성 채팅의 `revision === undefined`를 만나 **미러에서 채팅을 제거하지 않고 즉시 반환**한다.
  4. 이어 `clearChatRefusal(chatKey)`(`:6499`)가 격리 배너를 해제하고, `applyRemoteChat:8154`가 예약한 `"listRefresh"`의 `applyRemoteCollection`(`:9049-9052`)은 `!chatRevisions.has(key)`를 근거로 해당 채팅을 계속 유지한다.
  5. 이후 사용자가 해당 유령 채팅에 메시지나 메타데이터를 편집하면 `entry.create === false`인 by-id op가 `pending`에 들어가지만, `takeChatWork`(`:7084-7092`)는 `base === undefined && isMember(ref)` 상태에서 작업을 **영구히 건너뛴다**. 게다가 `chatHasUnackedWork`·`warnsOnUnload()`가 `true`로 고착되고 `flushResources()`(`resourceSync.svelte.ts:7268-7280`)가 10회 시도 후 매번 거부되어 휴지통·버전 관리·백업 등 후속 플러시 의존 작업까지 연쇄 차단된다.
- **검증 근거 (`w3-refuter-2`, `w3RefuteBatch2GhostChat.probe.test.ts` 2/2 통과):** 경로 1(`413` `quarantineChat`)과 경로 2(`409` `quarantineRefusedCreate` + 0 ms hydrate 완료) 모두 `discardRefused` → 컬렉션 갱신 뒤에도 유령 채팅이 유지되고 `refusedItems`가 비워지며, 후속 편집 시 전송 배치 0건(`takeChatWork().groups === []`), `warnsOnUnload() === true`, `flushResources()` 영구 거부가 발생함을 실증.
- **영향:** 사용자가 정상 표시되는 채팅에서 계속 대화를 입력해도 모든 편집이 무음 유실되고, 탭 종료 경고 고착 및 `flushResources()` 영구 실패를 초래한다.

#### `W3-D2` (`W3-S7-D1`) · `P2` · `confirmed` (`w3-refuter-1`) — 잡 소켓 `sendResource`가 `snapshot = false`로 호출되어 `4 MiB` 초과 비-잡-채팅 리소스 전송 직후 WebSocket 강제 종료 및 무한 재연결 루프 발생

- **위치:**
  - [server/src/jobs/generationJobs.ts:1318-1333](../../../../../server/src/jobs/generationJobs.ts#L1318-L1333) (`sendResource`, `:1325`에서 기본 `snapshot = false`로 `sendSocket` 호출), [1366-1395](../../../../../server/src/jobs/generationJobs.ts#L1366-L1395) (`sendSocket`·`bytesAfterSnapshot`), [2874](../../../../../server/src/jobs/generationJobs.ts#L2874), [2898](../../../../../server/src/jobs/generationJobs.ts#L2898) (`emitRecords`), [3468-3482](../../../../../server/src/jobs/generationJobs.ts#L3468-L3482) (`attach`/`snapshot`)
  - 대조: [generationJobs.ts:2037-2038](../../../../../server/src/jobs/generationJobs.ts#L2037-L2038) (`deliverJobChat`), [2173](../../../../../server/src/jobs/generationJobs.ts#L2173) (`attachChat`)
  - 소비자/생산자: [server/src/lua/bindings.ts:801](../../../../../server/src/lua/bindings.ts#L801), [827](../../../../../server/src/lua/bindings.ts#L827), [1064](../../../../../server/src/lua/bindings.ts#L1064); [server/src/mcp/internal.ts:186](../../../../../server/src/mcp/internal.ts#L186); [serverCommands.ts:984-987](../../../../../src/ts/process/serverCommands.ts#L984-L987) (`followOnce`)
- **위반 불변식:** [server-generation.md](../../../../structure/server-generation.md) 잡 WebSocket 과대 스냅샷 허용(`bytesAfterSnapshot`) 계약
- **원인 및 consumer 흐름:** `sendSocket`(`:1366-1388`)은 빈 큐에서 `MAX_BUFFERED_BYTES`(`4 MiB`)를 초과하는 단일 스냅샷을 허용할 때 `snapshot === true`일 경우에만 `bytesAfterSnapshot`을 장전해 후속 소형 프레임이 스냅샷 본체 바이트 때문에 즉시 차단되지 않게 보호한다. `deliverJobChat`과 `attachChat`은 `snapshot = true`를 넘기지만, `sendResource`(`:1325`)는 `snapshot = false` 기본값으로 호출한다. 따라서 Lua/MCP가 수정한 대형 `characters`·`personas`·보조 `chats` 등 `4 MiB` 초과 비-잡-채팅 리소스가 `emitRecords`나 재연결 `snapshot()`(`:3474`)을 통해 전송되면 `ws.bufferedAmount`가 `4 MiB`를 초과한 채 `bytesAfterSnapshot`이 미장전 상태로 남는다. 직후 전송되는 `stage`·`retry`·`currentReply`(`:3474`), `terminal`(`:3492`), 또는 임의의 후속 프레임이 `:1378-1379`의 `(following !== undefined || buffered > 0) && buffered + bytes > MAX_BUFFERED_BYTES`에 걸려 즉시 `ws.terminate()`를 호출한다. 더구나 `attach`(`:3480`)가 먼저 `roleEvent` (`handoff`)를 보내 클라이언트의 `closed.received`가 `true`가 되므로, `followOnce`(`serverCommands.ts:984-987`)가 매 끊김마다 `attach = 0; failures = 0;`으로 재시도 카운터를 초기화해 잡 종료 시까지 무한 재연결·강제 종료 루프가 반복된다.
- **검증 근거 (`w3-refuter-1`, `w3RefuteBatch2GenerationJobs.test.ts` 1/1 통과):** (1) 실행 중 `emitRecords({ refs: [{ kind: "characters", id: "c" }] })`(`> 4 MiB`) 직후 `stage` 프레임에서 `ws.terminate()` 호출 및 소켓 종료를 확인했고, (2) `handleUpgrade`로 2회 연속 재연결할 때마다 `handoff` → 채팅 하이드레이션 → `resource:characters` 직후 `stage` 전송 시 동기 `ws.terminate()`가 반복되어 `stage`/`accepted`가 영구 미전달됨을 검증.
- **영향:** `4 MiB` 초과 리소스를 추적하는 생성 잡에서 클라이언트가 스트림·콜백·종료 이벤트를 수신하지 못하고 무한 재연결 루프에 빠진다.

#### `W3-D3` (`W3-S4-D1`) · `P2` · `confirmed` (`w3-refuter-2`) — `draftJournal.putComposer`가 트랜잭션 커밋 전에 메모리 `handoffs`/`memoryDrafts`를 먼저 삭제해 takeover 실패·스킵 시 전송 초안과 인레이 클레임 유실

- **위치:**
  - [draftJournal.ts:2108-2145](../../../../../src/ts/storage/draftJournal.ts#L2108-L2145) (`putComposer`, 특히 `:2111-2114` vs IDB 커밋 후 삭제 `:2142`), [562-565](../../../../../src/ts/storage/draftJournal.ts#L562-L565) (계약)
  - 소비자: [composerDrafts.svelte.ts:137-153](../../../../../src/ts/process/composerDrafts.svelte.ts#L137-L153) (`listComposerValues` 인레이 클레임), [340-345](../../../../../src/ts/process/composerDrafts.svelte.ts#L340-L345) (`outcome === "written"` 게이트), [519-526](../../../../../src/ts/process/composerDrafts.svelte.ts#L519-L526) (`placeSend`), [584-590](../../../../../src/ts/process/composerDrafts.svelte.ts#L584-L590) (`restore`), [702-703](../../../../../src/ts/process/composerDrafts.svelte.ts#L702-L703) (`destroy`); [recoveryDrafts.svelte.ts:158](../../../../../src/ts/storage/recoveryDrafts.svelte.ts#L158) (`listDrafts`)
- **위반 불변식:** [draft-recovery.md](../../../../structure/draft-recovery.md) Invariants (`putComposer` takeover는 대체 초안이 `outcome === "written"`으로 커밋된 뒤에만 기존 hand-off/displaced 복구 사본을 제거해야 함)
- **원인 및 consumer 흐름:** 이전 IDB 쓰기 실패·스킵으로 전송 hand-off나 displaced 전송이 메모리 `handoffs`/`memoryDrafts`에만 보관된 상태에서 `putComposer(chatKey, value, takeOver)`가 호출되면, `:2111-2114`가 `composerTransaction` 진입 **이전에** `handoffs.delete(chatKey)`와 `memoryDrafts.delete(...)`를 무조건 실행한다. 트랜잭션이 `"skipped"`(예산·용량·포맷), `"failed"`, `"stale"`(더 높은 `writerVersion` 존재)을 반환하면 IDB 경로(`:2142`)는 `sourceKey`를 보존하지만 메모리 사본은 이미 소실된다. 그 결과 `composerDrafts.svelte.ts:340-345`는 `outcome !== "written"`이므로 send-hold를 유지하지만 `listComposerValues()`(`:138,150`)가 첨부 파일 인레이 클레임을 떨어뜨리고(화면 언마운트 `:702-703` 시 마지막 클레임 해제), `recoveryDrafts.svelte.ts:158`의 `listDrafts()`가 displaced 복구 초안을 잃으며, `restore()` → skipped takeover → 언마운트/재마운트 시 실패한 전송 텍스트와 첨부가 완전히 사라진다. _(수정 시 주의: `placeSend` `:519-526`의 저널 `"off"` 경로는 라이브 컴포저로 소유권을 넘기는 의도적 동작이므로, 저널 활성 상태의 `"skipped"`/`"failed"`/`"stale"` 및 미배치 `"off"` `memoryDrafts`에서 선행 삭제를 막아야 한다.)_
- **검증 근거 (`w3-refuter-2`, `w3RefuteBatch1DraftJournal.probe.test.ts` 3/3 통과):** `"skipped"` 및 `"stale"` 결과에서 IDB `sourceKey`는 유지되면서 `handoffs`/`memoryDrafts`가 삭제됨을 확인했고, `createComposer`의 `restore()` → `"skipped"` takeover → `destroy()` → `restore()` 시나리오에서 텍스트와 인레이 클레임이 모두 유실됨을 검증.
- **영향:** 저널 예산 초과·쓰기 오류·버전 경합 시 메모리 폴백에 남아 있던 미전송 텍스트와 첨부 인레이 클레임이 조기 삭제되어 복구 불능 상태가 된다.

#### `W3-D4` (`W3-S5-D1`) · `P2` · `confirmed, narrower` (`w3-refuter-2`) — `SECRET_QUERY_FIELDS`가 하이픈 쿼리 키(`api-key`, `x-api-key`)를 누락해 MCP·페치 로그·설정 리포트·업스트림 내보내기·서버 이력에 URL 자격 증명이 평문 유출됨 (`S4`)

- **위치:**
  - [shared/logRedaction.ts:19-36](../../../../../shared/logRedaction.ts#L19-L36) (`SECRET_QUERY_FIELDS`), [42-61](../../../../../shared/logRedaction.ts#L42-L61) (`redactUrlCredentials`) (대조: `SECRET_HEADERS` [:5-16](../../../../../shared/logRedaction.ts#L5-L16), [consoleOutput.ts:48](../../../../../src/ts/diagnostics/consoleOutput.ts#L48))
  - 소비자: [mcplib.ts:633](../../../../../src/ts/process/mcp/mcplib.ts#L633), [globalApi.svelte.ts:74](../../../../../src/ts/globalApi.svelte.ts#L74), [snapshots.svelte.ts:233](../../../../../src/ts/storage/snapshots.svelte.ts#L233), [server/src/data/upstream/exportDatabase.ts:873](../../../../../server/src/data/upstream/exportDatabase.ts#L873), [server/src/llm/redact.ts:130](../../../../../server/src/llm/redact.ts#L130), [server/src/prompt/embeddings.ts:457](../../../../../server/src/prompt/embeddings.ts#L457), [shared/auxTargets.ts:31](../../../../../shared/auxTargets.ts#L31)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `S4` ("Never print credentials") 및 [llm-credentials.md](../../../../structure/llm-credentials.md) URL 자격 증명 마스킹 계약
- **원인 및 consumer 흐름:** `SECRET_HEADERS`(`:8,10`)와 브라우저 콘솔 마스커 `consoleOutput.ts:48`은 모두 하이픈 형태 `api-key`·`x-api-key`를 비밀로 인식하지만(`browserLog.test.ts:361-363` 검증), 공유 `SECRET_QUERY_FIELDS`에는 `api_key`와 `apikey`만 있고 `api-key`·`x-api-key`가 빠져 있다. 따라서 Azure OpenAI·MCP 등 실사용 URL에 흔한 `?api-key=...`, `?x-api-key=...`가 `llmSecrets`/`secrets`에 별도 저장되지 않은 자유 입력 URL에 포함되면, (1) `mcplib.ts:633`의 `debugLog` 원시 콘솔 출력, (2) 플러그인 읽기 가능한 `globalApi.svelte.ts:74` 페치 로그, (3) 공유용 설정 리포트(`snapshots.svelte.ts:233`), (4) 업스트림 백업 내보내기(`exportDatabase.ts:873`), (5) 서버 요청 이력·공유 본문(`server/src/llm/redact.ts:130`), (6) 임베딩 오류 로그(`server/src/prompt/embeddings.ts:457`), (7) 커스텀 임베딩 캐시 다이제스트 입력(`shared/auxTargets.ts:31`) 전 경로에서 마스킹 없이 평문 노출된다.
- **검증 근거 (`w3-refuter-2`, `w3RefuteBatch1Redaction.probe.test.ts` 1/1 통과) 및 좁혀진 범위:**
  - **이전 웨이브 중복 제외:** 원 후보(#80)에 함께 제기된 `x-goog-api-key` 누락은 [Wave 2 `W2-D17`](wave2-content-plugins-cbs-network.md)에 이미 기록되어 있으므로 본 항목은 신규 `api-key`·`x-api-key`로 범위를 한정한다.
  - **확정된 경로:** `redactUrlCredentials`, `createRedactor([]).text`, `customEmbeddingRoute` 모두 `?api-key=`·`?x-api-key=` 값을 평문 유지함을 실증(대조: `consoleOutput.maskSecrets` 및 저장 시크릿 기반 `createRedactor(["SECRET1"])`는 마스킹).
- **영향:** Azure·MCP 등의 URL 쿼리 API 키가 공유 가능한 설정 리포트, 지원 공유본, 업스트림 백업 파일, 요청 로그에 평문 유출된다.

#### `W3-D5` (`W3-S1-D3`) · `P2` · `confirmed` (`w3-refuter-1`) — ComfyUI 출력 조회가 `flatMap(o => o.images)[0]`을 사용해 비-이미지 출력 노드가 선행할 때 완료된 생성이 `TypeError`로 실패함

- **위치:**
  - [stableDiff.ts:676-677](../../../../../src/ts/process/stableDiff.ts#L676-L677), [778-785](../../../../../src/ts/process/stableDiff.ts#L778-L785), [802-805](../../../../../src/ts/process/stableDiff.ts#L802-L805)
  - 소비자: [jobChannel.ts:1136](../../../../../src/ts/network/jobChannel.ts#L1136), [PlaygroundImageGen.svelte:26](../../../../../src/lib/Playground/PlaygroundImageGen.svelte#L26), [stableDiff.ts:114](../../../../../src/ts/process/stableDiff.ts#L114)
- **위반 불변식:** [media-aux.md](../../../../structure/media-aux.md) ComfyUI 히스토리 출력 파싱 안전성
- **원인 및 consumer 흐름:** `stableDiff.ts:778`은 `const genImgInfo = Object.values(item.outputs).flatMap((output: any) => output.images)[0];`로 첫 번째 생성 이미지를 찾는다. JS `Array.prototype.flatMap`은 콜백이 `undefined`를 반환하면 배열에서 제거하지 않고 `[undefined]`를 유지하며, `Object.values`는 ComfyUI의 정수 문자열 노드 ID 키(`"3"`, `"9"` 등)를 오름차순으로 순회한다. 따라서 `ShowText`/`Display Any`/마스크 등 `images` 속성이 없는 출력 노드의 ID가 `SaveImage` 노드 ID보다 작으면 `genImgInfo`가 `undefined`가 되어, 이미지 생성을 끝까지 완료하고도 `:782`의 `genImgInfo.filename`에서 `TypeError`가 발생해 `/view`를 호출하지 못하고 `alertError` + `false`로 실패한다(`"comfyui"`와 레거시 `"comfy"` 모드 모두 영향).
- **검증 근거 (`w3-refuter-1`, `w3RefuteBatch1Comfy.test.ts` 3/3 통과):** `outputs: { "3": { text: ["ok"] }, "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } }` 입력에서 `"comfyui"`·`"comfy"` 양쪽 모두 `/view` 미호출·`TypeError (...filename)` 알림·`false` 반환을 확인했고, 이미지 노드가 앞선 대조군에서는 `data:image/png;base64,AQID` 정상 반환을 검증.
- **영향:** 보조 텍스트·미리보기 출력 노드를 포함한 일반 ComfyUI 워크플로우가 매번 생성 완료 직후 크래시로 실패한다.

---

### `P3` 결함 (14건)

#### Refuter 프로브로 검증·하향된 `P3` 결함 (5건)

- **`W3-D6` (`W3-S1-D1`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w3-refuter-1`) — [transformers.ts:132-163](../../../../../src/ts/process/transformers.ts#L132-L163) (대조: `runTransformers` [68-114](../../../../../src/ts/process/transformers.ts#L68-L114); 소비자: [hypamemory.ts:152](../../../../../src/ts/process/memory/hypamemory.ts#L152), [multisend.ts:199-201](../../../../../src/ts/process/files/multisend.ts#L199-L201), [PlaygroundEmbedding.svelte:36-38](../../../../../src/lib/Playground/PlaygroundEmbedding.svelte#L36-L38))
  - **내용:** `runEmbedding`은 (1) 호출 A가 `:154` 추론 중 `await`에 양보한 사이 다른 `(model, device)`의 호출 B가 `:139-142`에 진입하면 실행 중인 A의 `previous.pipeline.dispose()`를 즉시 호출하고(사용 중 해제), (2) 두 콜드/전환 로드가 `:139-143`에 중첩 진입하면 먼저 끝난 파이프라인이 `:151`에서 덮어써져 `dispose()` 없이 누수된다.
  - **프로브 (`w3-refuter-1`, `w3RefuteBatch1Transformers.test.ts` 4/4 통과) 및 하향 사유:** 원 주장의 `cachedExtractor.pipeline` null 역참조 크래시와 `HypaProcesser.addText` 교차 모델 벡터 오염은 `:139`/`:151`과 `:154` 사이에 `await`가 없어 단일 스레드 JS에서 **발생 불가능(반박됨)**하다. 무음 데이터 오염·크래시가 배제되었으므로 `P3`로 하향.

- **`W3-D7` (`W3-S1-D2`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w3-refuter-1`) — [transformers.ts:27](../../../../../src/ts/process/transformers.ts#L27), [173-199](../../../../../src/ts/process/transformers.ts#L173-L199) (대조: `:72`, `:142`; 소비자: [tts.ts:532-536](../../../../../src/ts/process/tts.ts#L532-L536))
  - **내용:** `runVITS`가 VITS 모델을 전환하거나 중첩 로드할 때 `:193`에서 `synthesizer`를 덮어쓰면서 이전 `TextToAudioPipeline`의 `.dispose()`를 전혀 호출하지 않아 ONNX/WASM 세션이 영구 누수되며(`@huggingface/transformers@4.3.2`의 `TextToAudioPipeline.prototype.dispose`가 `this.model.dispose()`를 수행함을 확인), `tfMap`(`:27,188-189`)에도 이전 모델의 URL→assetId 매핑이 누적 잔류한다.
  - **프로브 (`w3-refuter-1`, `w3RefuteBatch1Transformers.test.ts` 통과) 및 하향 사유:** 원 주장의 교차 음성 합성 경합은 `:184`/`:193`과 `:195` 사이에 `await`가 없어 **발생 불가능(반박됨)**하다(B가 먼저 로드되어도 `speakA`는 `"text-A"`, `speakB`는 `"text-B"`를 처리). 모델 전환 시 세션 누수 결함이므로 `P3`로 하향.

- **`W3-D8` (`W3-S3-D1`)** · `P3` · `confirmed` (`w3-refuter-1`) — [resourceSync.svelte.ts:2553-2557](../../../../../src/ts/storage/resourceSync.svelte.ts#L2553-L2557), [3098-3124](../../../../../src/ts/storage/resourceSync.svelte.ts#L3098-L3124), [3664-3673](../../../../../src/ts/storage/resourceSync.svelte.ts#L3664-L3673), [4927-4964](../../../../../src/ts/storage/resourceSync.svelte.ts#L4927-L4964); 서버: [server/src/data/resourceStore.ts:1844-1849](../../../../../server/src/data/resourceStore.ts#L1844-L1849), [2481-2485](../../../../../server/src/data/resourceStore.ts#L2481-L2485), [3783](../../../../../server/src/data/resourceStore.ts#L3783); 생산자: [v3.svelte.ts:2784-2806](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L2784-L2806), [characterStore.svelte.ts:150-198](../../../../../src/ts/storage/characterStore.svelte.ts#L150-L198), [journalRecovery.ts:1311](../../../../../src/ts/storage/journalRecovery.ts#L1311)
  - **내용:** 서버 `ownCharacterTrashTime`(`resourceStore.ts:1847`)은 유효한 `trashTime`을 가진 캐릭터 생성 시 타임스탬프를 서버 `now()`로 교체한다. 정상 200 응답 경로(`:3664-3673`)는 이를 인지해 `characterTrashReadbacks`를 예약하지만, 200 응답이 유실되어 `resendInDoubt`가 원래 `trashTime`을 포함한 `op.text`(`baseRevision: null`)로 409 재시도를 수행하면 `recoverConflictedWork`(`:4927,:4940`)의 `sameJson(op.text, text)`·`adoptInDoubt`가 타임스탬프 차이로 모두 `false`를 반환한다. 이어 `persisted` 베이스가 없어 `mergeConcurrentChange`도 실패하고 `:4951-4964`가 자사 커밋 생성을 타 작성자 ID 충돌로 오인해 `forgetCharacter(item.id, { capture: true })`로 로컬 채팅을 폐기·드래프트화하고 허위 `resourceReloaded` 알림을 띄운다(`D4` 위반; 플러그인 `setDatabase`/`setDatabaseLite` 및 부팅 저널 복구 경로에서 `trashTime` 보존 생성 도달 가능).
  - **프로브 (`w3-refuter-1`, `w3RefuteBatch2ResourceSync.test.ts` 2/2 통과, 실제 SQLite `StoreBackedServer` + `fake-indexeddb`):** `trashTime: 1000` 캐릭터 생성의 200 유실 → 409 재시도에서 `alertReloadNotice` 1회 발화, `journal.listDrafts()` 충돌 드래프트 생성, 활성 채팅의 `"local-edit"` 유실을 확인(비휴지통 대조군은 알림 0건·드래프트 0건·편집 유지).

- **`W3-D9` (`W3-S4-D2`)** · `P3` · `confirmed, narrower` (`w3-refuter-2`) — [draftJournal.ts:576](../../../../../src/ts/storage/draftJournal.ts#L576), [2223-2249](../../../../../src/ts/storage/draftJournal.ts#L2223-L2249); 소비자: [composerDrafts.svelte.ts:269-272](../../../../../src/ts/process/composerDrafts.svelte.ts#L269-L272), [506-510](../../../../../src/ts/process/composerDrafts.svelte.ts#L506-L510), [599](../../../../../src/ts/process/composerDrafts.svelte.ts#L599); [sendDraft.ts:317-321](../../../../../src/ts/process/sendDraft.ts#L317-L321)
  - **내용:** `updateComposerRequest`의 IDB 경로(`:2244-2246`)는 계약(`:576`)대로 `row.value.requestId === undefined`일 때만 `retained` 식별자를 기록하지만, 메모리 분기(`:2232-2239`)는 `pending.requestId === requestId`일 때도 기존 `requestId`/`requestEpoch`를 지우고 `Object.assign(pending, identity)`로 덮어쓴다.
  - **프로브 (`w3-refuter-2`, `w3RefuteBatch1DraftJournal.probe.test.ts` 2/2 통과) 및 좁혀진 범위:** 유일한 프로덕션 소비자(`composerDrafts.svelte.ts:506-510`)는 `sendDrafts.settle` 직후 호출하므로 서로 다른 `requestId`를 넘기지는 않으나, `requestIdentity()`(`:269-272`)가 라이브 `getResourceEpoch()`를 읽으므로 에포크가 `E1→E2`로 바뀐 뒤 불확실 정산(`settleSend`)이 일어나면 IDB는 `requestEpoch: "E1"`을 유지해 `restore()` 재사용을 차단하는 반면 메모리 분기는 `requestEpoch: "E2"`로 재스탬핑해 `E1`의 `requestId`를 `E2`에서 오재사용하게 만든다.

- **`W3-D10` (`W3-S4-D4`)** · `P3` · `confirmed, narrower` (`w3-refuter-2`) — [characterVersions.svelte.ts:604-625](../../../../../src/ts/storage/characterVersions.svelte.ts#L604-L625); 소비자: [characterVersions.svelte.ts:673-680](../../../../../src/ts/storage/characterVersions.svelte.ts#L673-L680), [records.svelte.ts:1372](../../../../../src/ts/storage/records.svelte.ts#L1372), [2741](../../../../../src/ts/storage/records.svelte.ts#L2741), [3280-3295](../../../../../src/ts/storage/records.svelte.ts#L3280-L3295), [request.ts:931-934](../../../../../src/ts/process/request/request.ts#L931-L934), [ChatBindingPanel.svelte:149-153](../../../../../src/lib/SideBars/ChatBindingPanel.svelte#L149-L153)
  - **내용:** `resolveEffectiveCharacter`가 `if (round < 3 && ...)`(`:617`)로 재시도를 3회로 제한하면서 4번째 라운드(`round === 3`) 이후에는 `now`와 `chatVersionPin(ref)`의 변경을 확인하지 않고 `:620-623`으로 통과한다(`U5` 위반).
  - **프로브 (`w3-refuter-2`, `w3RefuteBatch1CharVersions.probe.test.ts` 3/3 통과) 및 좁혀진 범위:** 동일 `chaId`의 `updateCharacter`는 래퍼 정체성을 유지하므로(`records.svelte.ts:3280-3295`) 4라운드 도달에는 3회 연속 핀 변경 또는 캐릭터 제거·재설치가 필요하다. 4라운드 `await` 중 캐릭터가 **삭제**되면 원 주장처럼 `effectiveView`를 반환하는 대신 `:620`의 `belongsTo(record, head)`가 분리 래퍼에서 **`DetachedWrapperError`를 던져** 허위 `loadFailed` 오류나 미처리 거부를 유발하며, 4라운드 중 **언핀·재핀**되면 `:623`으로 떨어져 구버전 `{ character: effectiveView(head, record), versionId }`를 반환함을 확인.

#### Skeptic 소스·소비자 검증 `P3` 결함 (9건)

##### `W3-S1` (4건)

- **`W3-D11` (`W3-S1-D5`)** · `P3` · `confirmed` (`w3-skeptic`) — [tts.ts:859-861](../../../../../src/ts/process/tts.ts#L859-L861), [889-891](../../../../../src/ts/process/tts.ts#L889-L891) (대조: [tts.ts:617](../../../../../src/ts/process/tts.ts#L617), [767](../../../../../src/ts/process/tts.ts#L767); 생산자: [globalApi.svelte.ts:1013](../../../../../src/ts/globalApi.svelte.ts#L1013), [1038](../../../../../src/ts/globalApi.svelte.ts#L1038), [1112](../../../../../src/ts/globalApi.svelte.ts#L1112))
  - `gptsovits`와 `fishspeech`(비-`auxFetch` `globalFetch` 경로) 오류 분기가 `const textBuffer = response.data.buffer; Buffer.from(textBuffer).toString("utf-8")`을 수행한다. `globalFetch`는 `rawResponse: true`여도 네트워크·중단·프록시 오류 `catch` 시 문자열 `data: "${error}"`를 반환하므로 `response.data.buffer`가 `undefined`가 되어 `Buffer.from(undefined)` `TypeError`가 원래 오류 메시지를 덮어쓰며, 슬라이스된 `Uint8Array` 뷰에서도 전체 backing buffer를 디코딩한다.
- **`W3-D12` (`W3-S1-D6`)** · `P3` · `confirmed` (`w3-skeptic`) — [stableDiff.ts:189-196](../../../../../src/ts/process/stableDiff.ts#L189-L196), [653-658](../../../../../src/ts/process/stableDiff.ts#L653-L658) (소비자: [PlaygroundImageGen.svelte:25-32](../../../../../src/lib/Playground/PlaygroundImageGen.svelte#L25-L32), [auxFetch.ts:156-167](../../../../../src/ts/network/auxFetch.ts#L156-L167))
  - `stability` 이미지 생성 분기가 `webui`/`novelai`/`fal`/`openai-compat`/`comfyui`/`wavespeed`와 달리 `auxFetch`/`fetchNative`/`da.arrayBuffer()` 주위에 `try/catch`를 두지 않는다(`generateAIImage` `:193-196`도 그대로 재throw). 네트워크 실패·키 저장 거절·에포크 불일치(412) 시 `alertError` + `false` 반환 대신 미처리 프로미스 거부가 `PlaygroundImageGen.svelte:26`(`try/finally`만 존재) 바깥으로 탈출한다.
- **`W3-D13` (`W3-S1-D7`)** · `P3` · `confirmed` (`w3-skeptic`) — [prompt.ts:68](../../../../../src/ts/process/prompt.ts#L68), [222](../../../../../src/ts/process/prompt.ts#L222), [247](../../../../../src/ts/process/prompt.ts#L247), [257](../../../../../src/ts/process/prompt.ts#L257) (소비자: [ToolConversion.svelte:53](../../../../../src/lib/Playground/ToolConversion.svelte#L53))
  - `detectPromptJSONType`은 `temp`·`rep_pen`·`min_length`가 null이 아니면 `samplers` 존재 여부와 무관하게 `"PARAMETERS"`로 분류하지만, `promptConvertion`은 `samplers = data.samplers`(`:247`) 직후 `:222`·`:257`에서 `samplers.includes(...)`를 무조건 호출해 `samplers`가 없거나 배열이 아닌 JSON에서 `ToolConversion.svelte:53`(`try/catch` 없음)이 동기 `TypeError`로 크래시한다.
- **`W3-D14` (`W3-S1-D8`)** · `P3` · `confirmed` (`w3-skeptic`) — [processzip.ts:35](../../../../../src/ts/process/processzip.ts#L35), [103-107](../../../../../src/ts/process/processzip.ts#L103-L107) (소비자: [characterCards.ts:1889-1891](../../../../../src/ts/characterCards.ts#L1889-L1891); 대조: [inlays.ts:756](../../../../../src/ts/process/files/inlays.ts#L756))
  - `CharXWriter.writeJpeg`이 `canvas.toBlob(res, "image/jpeg")`의 null 가능 결과(예: 브라우저 캔버스 픽셀 한도 초과)를 검사하지 않고 곧바로 `await blob.arrayBuffer()`(`:106`)를 호출해 CharX-JPEG 내보내기 시 `TypeError`를 던진다. (부수적으로 `processZip` `:35`는 `.jpg`/`.jpeg` 엔트리에도 `type: "image/png"`를 고정 부여한다.)

##### `W3-S4` (2건)

- **`W3-D15` (`W3-S4-D3`)** · `P3` · `confirmed, narrower` (`w3-skeptic`) — [draftJournal.ts:511-519](../../../../../src/ts/storage/draftJournal.ts#L511-L519), [1194-1215](../../../../../src/ts/storage/draftJournal.ts#L1194-L1215) (대조: `items` 개별 격리 [1218-1237](../../../../../src/ts/storage/draftJournal.ts#L1218-L1237); 유일 프로덕션 호출자: [resourceSync.svelte.ts:682](../../../../../src/ts/storage/resourceSync.svelte.ts#L682), [1169](../../../../../src/ts/storage/resourceSync.svelte.ts#L1169), [1341](../../../../../src/ts/storage/resourceSync.svelte.ts#L1341))
  - `writeBatch`는 `items`의 미복제 가능 항목은 개별 격리·펜스 처리하면서도 `drafts.map(...)`은 단일 `try/catch`로 감싸, `ConflictDraft` 1건이 `structuredClone`에서 실패하면 전체 배치가 `{ committed: false, ... "failed" }`로 중단되어 같은 배치의 정상 `items`·`removals`·다른 `drafts`와 펜스까지 모두 유실된다. **좁혀진 범위:** 현재 프로덕션의 유일한 `drafts` 공급자 `queueConflictDraft`(`resourceSync.svelte.ts:682`)가 삽입 시점에 이미 `structuredClone`을 수행하므로 현 프로덕션에서는 도달하지 않는 잠재 `DraftJournal.write` 계약 결함이다.
- **`W3-D16` (`W3-S4-D5`)** · `P3` · `confirmed` (`w3-skeptic`) — [journalRecovery.ts:1675-1680](../../../../../src/ts/storage/journalRecovery.ts#L1675-L1680), [1729-1731](../../../../../src/ts/storage/journalRecovery.ts#L1729-L1731), [1774-1775](../../../../../src/ts/storage/journalRecovery.ts#L1774-L1775), [1788-1789](../../../../../src/ts/storage/journalRecovery.ts#L1788-L1789); [draftJournal.ts:1732-1735](../../../../../src/ts/storage/draftJournal.ts#L1732-L1735)
  - 채팅 변이 행이 `resend`와 `pending`을 함께 가져 `layers: ["pending"]` 부분 이동(`splitIndex`)을 수행할 때 `journal.moveToDrafts(moves)`가 IDB 쓰기 오류 등으로 `null`을 반환하면, `:1729`의 전체 이동 실패 가드(`!move.layers`)가 이를 건너뛴 뒤 `:1774`가 `"Dependent chat work was not drafted"`를 던지고 `:1788-1789`의 범용 `catch`가 이를 데이터 손상 신호인 `journalSkipped` (`reason: "format"`)으로 오기록한다.

##### `W3-S5` (1건)

- **`W3-D17` (`W3-S5-D2`)** · `P3` · `confirmed` (`w3-skeptic`) — [shared/localNetwork.ts:6-12](../../../../../shared/localNetwork.ts#L6-L12), [88-126](../../../../../shared/localNetwork.ts#L88-L126) (대조: `isRestrictedNetworkHost` [279](../../../../../shared/localNetwork.ts#L279); 소비자: [server/src/llm/openAI/shared.ts:66](../../../../../server/src/llm/openAI/shared.ts#L66), [globalApi.svelte.ts:907](../../../../../src/ts/globalApi.svelte.ts#L907))
  - `normalizeHost`가 `isRestrictedNetworkHost`(`:279`)와 달리 말미 DNS 루트 점(`.replace(/\.+$/, "")`)을 제거하지 않아, `isLocalNetworkHost`/`isLocalNetworkUrl`이 `http://localhost./v1`, `http://ollama.local./v1` 등 FQDN 말미 점이 붙은 로컬 URL을 `false`로 분류한다. 결과적으로 서버 `getLocalNetworkRequestOptions`가 `localNetworkTimeoutSec`·`networkRoute: "local_network"`를 생략하고, 탭 `globalFetch`도 `useLocalNetworkRoute = false`로 로컬 네트워크 프록시 라우트를 우회한다.

##### `W3-S6` (1건)

- **`W3-D18` (`W3-S6-D1`)** · `P3` · `confirmed` (`w3-skeptic`) — [shared/promptCacheDiff.ts:530-560](../../../../../shared/promptCacheDiff.ts#L530-L560) (`detectLeadingTurnTrim`), [731-775](../../../../../shared/promptCacheDiff.ts#L731-L775), [827-828](../../../../../shared/promptCacheDiff.ts#L827-L828) (`analyzePromptCacheDiff`), [899-911](../../../../../shared/promptCacheDiff.ts#L899-L911) (`extractBaselinePrefixSplit`); 소비자: [PromptCacheInspectorModal.svelte:107](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L107), [132](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L132), [cacheDiagnostics.ts:942](../../../../../server/src/tests/fixtures/memory/structured/cacheDiagnostics.ts#L942), [1005](../../../../../server/src/tests/fixtures/memory/structured/cacheDiagnostics.ts#L1005)
  - (1) `detectLeadingTurnTrim`(`:535-537`)이 `bTurnStart !== fromIndex`를 검사하지 않아, `fromIndex` 위치의 비-턴 프리픽스(`system`/`tools`/`meta`)가 바뀐 동시에 뒤쪽 턴도 슬라이딩 윈도우로 밀리면 `bTurnStart === tTurnStart`를 통과해 `cause = "context_trimmed"`로 오분류하고, 변경된 `System Instruction` 행을 `status: "first_break", targetIndex: null`(잘림)으로 표시하며 후속 턴을 `System Instruction`과 어긋나게 짝짓고 `extractBaselinePrefixSplit`의 부분 일치 프리픽스를 0으로 만든다. (2) 같은 함수 `:539-540`이 `s.kind === "turn"`만 필터링해 계산한 `shift` 값을 `:738-759`에서 비-턴이 섞일 수 있는 원시 세그먼트 배열 인덱스에 그대로 사용한다.

##### `W3-S7` (1건)

- **`W3-D19` (`W3-S7-D2`)** · `P3` · `confirmed` (`w3-skeptic`) — [server/src/jobs/generationJobs.ts:1197](../../../../../server/src/jobs/generationJobs.ts#L1197), [3511-3519](../../../../../server/src/jobs/generationJobs.ts#L3511-L3519) (대조: [server/src/routes/events.ts:87](../../../../../server/src/routes/events.ts#L87) `maxPayload: 4096`; 정상 최대치 참고: [shared/jobs.ts:975](../../../../../shared/jobs.ts#L975) `MAX_PROVIDER_TEXT_CHARS = 4 * 1024 * 1024`)
  - 생성 잡 `WebSocketServer`가 `new WebSocketServer({ noServer: true })`에 `maxPayload`를 지정하지 않아 `ws` 라이브러리 기본값(`100 MiB`)을 그대로 상속하며, `ws.on("message")` 핸들러(`:3516`)도 바이트 길이 검사 없이 즉시 `JSON.parse(String(data))`를 메인 스레드에서 동기 실행한다. 정상 클라이언트 프레임(최대 4M자 프로바이더 응답/청크, 최악 ~24 MiB)보다 훨씬 큰 100 MiB 프레임이 인증된 잡 소켓을 통해 이벤트 루프 차단과 메모리 급증을 유발할 수 있다.

---

## 확정 비효율 (3건: `High` 0건, `Med` 3건)

### `High` 비효율 (0건)

Wave 3에서는 확정된 `High` 등급 비효율이 없다.

---

### `Med` 비효율 (3건)

- **`W3-E1` (`W3-S2-E1`)** · `Med` · `confirmed` (`w3-skeptic`) — [chatStore.svelte.ts:832](../../../../../src/ts/storage/chatStore.svelte.ts#L832), [8199-8209](../../../../../src/ts/storage/chatStore.svelte.ts#L8199-L8209), [9846-9892](../../../../../src/ts/storage/chatStore.svelte.ts#L9846-L9892) (특히 [9850-9874](../../../../../src/ts/storage/chatStore.svelte.ts#L9850-L9874))
  - **원인 및 영향:** `ensureChatMetaLoaded`가 `chatRows` 응답에서 `"moved"`(서버 리비전 전진)를 받았을 때 `canRefreshChat(ref)`가 `false`(보류/진행 중 저장, 스트림 생성, 지연, 격리, 재시도 차단)이면 `await loadChat(ref)`를 건너뛰고 곧바로 `continue`한다. 결과적으로 로컬 `chatReadRevision(ref)`가 전혀 변하지 않은 채 동일한 구 리비전으로 `chatRows` HTTP 요청을 `MAX_LOAD_READS - 1`(2)회 더 즉시 중복 전송한 뒤 예외를 던진다.

- **`W3-E2` (`W3-S3-E1`)** · `Med` · `confirmed` (`w3-skeptic`) — [resourceSync.svelte.ts:5446-5450](../../../../../src/ts/storage/resourceSync.svelte.ts#L5446-L5450), [5468-5471](../../../../../src/ts/storage/resourceSync.svelte.ts#L5468-L5471) (소비자: [chatStore.svelte.ts:8277-8279](../../../../../src/ts/storage/chatStore.svelte.ts#L8277-L8279); 대조: [resourceSync.svelte.ts:5410](../../../../../src/ts/storage/resourceSync.svelte.ts#L5410), [6396](../../../../../src/ts/storage/resourceSync.svelte.ts#L6396))
  - **원인 및 영향:** `refreshIdleSummaries`가 최대 `MAX_REMOTE_READS`(1,000)건의 캐릭터·요약에 대해 (1) `idleSummaryRefs().filter(ref => ids.includes(ref.chaId) ...)`($O(R \times I)$), (2) `ids.filter(id => ... || !eligible.some(ref => ref.chaId === id))`($O(I \times E)$), (3) `for (const ref of wanted)` 내부 `named.chatSummaries.find(...)`($O(W^2)$, 패스당 최대 100만 비교)를 선형 탐색으로 수행한다. `Set`/`Map` 인덱싱으로 $O(N + M)$ 축소 가능하다.

- **`W3-E3` (`W3-S5-E1`)** · `Med` · `confirmed` (`w3-skeptic`) — [shared/logRedaction.ts:97-112](../../../../../shared/logRedaction.ts#L97-L112), [115-140](../../../../../shared/logRedaction.ts#L115-L140); 소비자: [globalApi.svelte.ts:75](../../../../../src/ts/globalApi.svelte.ts#L75), [77](../../../../../src/ts/globalApi.svelte.ts#L77), [960-975](../../../../../src/ts/globalApi.svelte.ts#L960-L975), [transport.ts:591](../../../../../src/ts/process/request/transport.ts#L591)
  - **원인 및 영향:** `redactBodyText`가 `JSON.parse(body, reviver)` 안에서 **모든 문자열 리프마다** `redactBodyText(value)`를 재귀 호출해, 일반 JSON 문자열 값(메시지 본문·역할·이름·메타데이터)마다 `JSON.parse` → `SyntaxError` throw/catch → `redactFormText(value)`를 실행한다. 또한 `redactFormText`(`:103`)는 `code=` 매치마다 전체 `body`를 `new URLSearchParams(body)`로 재파싱($O(N^2)$)한다. 모든 `globalFetch` 및 서버 중계 로그(`writeFetchLog`)마다 메인 스레드에서 동기 실행되므로 큰 LLM 요청/응답 로깅 시 CPU 스파이크를 유발한다.

---

## 반증/기각 및 기등록 제외 항목 요약

### 반증/기각 항목 (`Refuted`, 1건)

추후 감사에서 동일 가설을 중복 추적하지 않도록 반증 근거와 프로브 결과를 기록한다.

1. **`W3-S1-D4`** (제안 `P2` → **`refuted`**, `w3-refuter-1`, Vitest 프로브) — [request.ts:430-434](../../../../../src/ts/process/request/request.ts#L430-L434), [473](../../../../../src/ts/process/request/request.ts#L473), [493-504](../../../../../src/ts/process/request/request.ts#L493-L504)에서 `requestPinnedChatData` 일반 재시도가 `baseFormated`를 복원하지 않고 이미 변형된 `arg.formated`에 `replacerbeforeRequest` 훅을 재적용한다는 주장:
   - **반박 근거:** 동일 프로필 재시도에서 `replacerbeforeRequest` 변형을 유지하고 **`switchToFallback` 시에만** 깨끗한 `baseFormated`로 초기화하는 것은 탭 `requestPinnedChatData`와 서버 `requestChatDataOuter`([server/src/llm/outer.ts:176-210](../../../../../server/src/llm/outer.ts#L176-L210))가 공유하는 의도적·문서화·테스트 고정 계약이다([docs/structure/llm-requests.md:270-272](../../../../structure/llm-requests.md#L270-L272), [server/src/tests/llmCharsetRetries.test.ts:81-104](../../../../../server/src/tests/llmCharsetRetries.test.ts#L81-L104), [499-500](../../../../../server/src/tests/llmCharsetRetries.test.ts#L499-L500)).
   - **프로브 (`w3RefuteBatch1Request.test.ts` + `llmCharsetRetries.test.ts` 통과):** 기존 서버 단언(`["hello+hook", "hello+hook+hook", "hello+hook", "hello+hook+hook"]`)과 탭 `requestPinnedChatData`가 정확히 동일한 시퀀스를 생성하고 원본 입력은 변경하지 않음을 확인.

---

### 기등록/문서화 제외 항목 (`Already Recorded`)

#### 이전 웨이브 중복 범위 조정 (1건 부분 중복)

- **`W3-S5-D1`의 `x-goog-api-key` 쿼리 누락** ([shared/logRedaction.ts:19-36](../../../../../shared/logRedaction.ts#L19-L36)) — [Wave 2 `W2-D17`](wave2-content-plugins-cbs-network.md) (`W2-S6-D1`)에 이미 기록되어 있으므로 `W3-D4`에서는 신규 누락 키(`api-key`, `x-api-key`)로 범위를 축소해 중복 기록을 방지했다.

#### 샤드별 사전 제외(백로그·가이드 기등록) 항목

- **`W3-S1`:** `hypamemory.ts` 커스텀 모델 전환 캐시 키 및 짧은 응답 벡터 시프트 (`found-issues.md:284,296`), `structuredMemory.svelte.ts` 쉼표 포함 ID 분할 (`found-issues.md:700`), `rerollCandidates.ts` 후보 전환 후 제안 잔류 (`found-issues.md:189`), `serverCommands.ts` 윈도우드 읽기 주석 (`found-issues.md:335`), `processzip.ts:442` 비-`card.json` `.json` 에셋 무시 (`found-issues.md:137` 동일 계열), `tts.ts` VOICEVOX/비영어 HF 캐시 키 번역 설정 제외 (`media-aux.md` Invariants), `contextualEmbedding.ts` 응답 수 미검증(파일 헤더 문서화).
- **`W3-S2`:** `chatStore.svelte.ts` `readFullChat` 메타데이터 누락 반환 (`found-issues.md:241`), 과거 윈도우 `appendMessage` (`found-issues.md:204`), 채팅 새로고침 주석 (`found-issues.md:335`), `messageEditorDrafts.svelte.ts` 부분 편집 재개봉 시 구 `textExpectation` (`found-issues.md:227`), `chat-store.md` Known Hazards 문서화 제한.
- **`W3-S3`:** `resourceSync.svelte.ts:7199-7209` 병합 대상 이름 갱신 타이밍 (`found-issues.md:126`), `:1411-1423,6487-6489` 부팅 후 인레이 리비전 배리어 거부 (`found-issues.md:255`), `:5208-5220,5395-5419` 채팅 새로고침 주석 (`found-issues.md:335`), `collectionStore.svelte.ts:190-196` 플러그인 동의/로드 중 설정 덮어쓰기 (`found-issues.md:494`), `resource-sync.md`·`persistence.md`·`live-updates.md`·`draft-recovery.md` 문서화 제한.
- **`W3-S4`:** `draftJournal.ts:1154,1921,2440,2476` 포괄 `U+FFFF` 경계 (`found-issues.md:270`), `presets.svelte.ts:207,215` 비정형 프리셋 미처리 거부 (`found-issues.md:626`), `exportAsDataset.ts:19-45` 핀 채팅 헤드 카드 사용 (`found-issues.md:480`), `characterVersions.svelte.ts:693-695` 병합 리드백 보장 주석 (`found-issues.md:126`), `characterStore.svelte.ts` `replaceCharacterAt` 테스트 전용 계약 (`persistence.md` Gotchas), `journalRecovery.ts:1628-1635` 부팅 리비전·후속 로드 결합 (`draft-recovery.md` Limitations).
- **`W3-S5`:** `shared/charxImport.ts:437-444` 비-카드 `.json` 무시 (`found-issues.md:137`), `shared/jobs.ts:70-74` `selectedPersonaId` 주석 (`found-issues.md:588`), `shared/llmSecrets.ts:67,134-138` 공백 전용 API 키 (`found-issues.md:397`), `shared/cssImportPolicy.ts` 호스트 그랜트 포트 정책(헤더 문서화), `shared/inlayTokens.ts:13` 인접 토큰 병합(`quoteTags.test.ts:16` 테스트 고정).
- **`W3-S6`:** `shared/promptCacheDiff.ts:703-709` `target.usage` 부재 시 `"cache_hit"` (`promptCacheDiff.test.ts:220-222` 테스트 고정).
- **`W3-S7`:** `server/src/main.ts:19-20` SIGHUP 종료 주석 누락 (`found-issues.md:562`), `server-generation.md`·`diagnostics.md`·`self-host-server.md` 문서화 제한.
