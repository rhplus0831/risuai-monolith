# 파일럿 실행 순서와 P0 작업 경계

기준 소스는 `433a985e0`이다. [우선순위표](./05-refactoring-priority-table.md)의 P0는 개선 필요성을 나타낸다. 첫 PR은 변경할 소비자가 명확하고 실패 시 독립적으로 되돌릴 수 있는 **메모리 한도 분리**로 제안한다. 세 작업의 선후관계는 검토 순서다. 서버 한도와 클라이언트 해시는 제품 코드에서 서로 의존하지 않는다.

| 순서 | 제안 범위                                    | 완료 조건                                                                               | 중단 조건                                                                               |
| ---- | -------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1    | `memory/limits.ts`로 한도 타입과 기본값 이동 | 세 소비자가 새 모듈을 직접 읽고 기존 서비스의 한도 재정의와 공개 경로가 유지된다.       | 기본값, 작업별 재정의, 타입 전용 import 또는 작업 종료 사유가 달라진다.                 |
| 2    | `src/ts/hash.ts`로 `hasher` 이동             | 카드와 자산의 직접 import가 바뀌고 체크섬, 자산 키, 플러그인 권한 테스트가 통과한다.    | 실제 해시 호출에 모의 함수가 적용되지 않거나 파서 초기화 시점이 달라져 렌더링이 깨진다. |
| 3    | `recoveryDecisions.ts`에 레코드 판정만 분리  | 기존 입력별 판정과 재전송 값이 일치하고 새 모듈이 저장소를 실행 시점에 불러오지 않는다. | 미확정 쓰기가 누락되거나 판정 모듈에 저장소, 번역, 부팅 코드가 들어온다.                |

## 첫 PR의 변경 범위

[메모리 작업 분석](./targets/server__src__prompt__memory__memoryTasks__ts.md)과 [작업 규칙](../../structure/memory.md#background-memory-task)을 대조했다. `server/src/prompt/memory/memoryTasks.ts:118–157`에 타입과 기본값 9개가 함께 있다. `createMemoryTasks`는 419행에서 기본값 위에 `deps.limits`를 덮어쓴다. 아래 세 경로는 기본값의 `maxWriterWindows`를 직접 읽는다.

1. `server/src/prompt/memory/limits.ts`에 `MemoryTaskLimits`와 `MEMORY_TASK_LIMITS`를 주석과 함께 옮긴다. 새 파일은 외부 import 없이 둔다.
2. `memoryTasks.ts`는 새 경로에서 두 이름을 가져오고 기존 경로로 다시 내보낸다. `server/src/tests/memoryTasks.wiring.test.ts:18,624`가 이 경로에서 타입과 종료 상태 보존 시간을 읽는다.
3. `server/src/prompt/assemble.ts:138,896`, `memory/structured/rebuild.ts:42,1164`, `memory/structured/recordJob.ts:45,247`의 상수 import를 새 경로로 바꾼다. 마지막 파일의 `StructuredMemoryCommit`은 기존 경로에서 `import type`으로 따로 가져온다.

제품 파일은 신규 1개와 기존 4개다. 기본 상한 8과 테스트에서 상한을 1로 낮춘 작업의 `windowsLeft`를 함께 확인한다. `memoryTasks.recording.test.ts:1659–1690`과 `memoryTasks.rebuild.test.ts:1510–1526`에서 상한을 1로 설정한 기록과 재구축 사례를 각각 확인할 수 있다. 세 호출부에서 기존 서비스로 향하는 값 import가 사라졌는지 확인한 뒤 [의존성 분석](./04-dependency-analysis.md)과 같은 기준으로 다시 측정한다. `recordJob.ts:40–43`과 `rebuild.ts:41`의 `runner.ts` 의존성은 별도 `jobHost.ts` 작업에 속한다.

## 해시 분리에서 확인할 초기화와 테스트

`src/ts/parser/parser.svelte.ts:2033–2035`의 비동기 함수는 바이트를 SHA-256으로 해시해 16진 문자열을 반환한다. `characterCards.ts:567–570`은 암호화된 카드의 체크섬을 비교한다. `globalApi.svelte.ts:691–700`의 `assetKey`는 지정 ID를 우선하고 해시 실패 시 UUID를 쓴다. `plugins/apiV3/v3.svelte.ts:245,1254,1362–1364`는 파서 함수들과 함께 해시를 가져와 스크립트 권한을 확인한다. [자산](../../structure/assets.md#asset-client)과 [플러그인 권한](../../structure/plugin-sandbox.md#state) 계약을 함께 검토한다.

첫 이동에서는 파서의 기존 export를 유지하고 카드와 자산의 import만 바꾼다. `characterCardsRealmImport.test.ts:63,116`은 파서 모의 함수의 빈 문자열을 체크섬으로 쓴다. 새 해시 경로를 모의 처리하거나 실제 바이트에서 체크섬을 만들어야 한다. `globalApiRetention.test.ts:110–112`는 지정 ID만 검사하므로 자동 키 생성과 실패 시 UUID 경로를 추가 확인한다. 플러그인 호출부까지 바꿀 경우 `permissions.test.ts:315–341,430–432`의 실패 및 대기 제어와 `nativeFetchAbort.test.ts`, `pluginFetchSecurity.test.ts`의 모의 경로도 같은 PR에서 맞춘다.

[로드맵](./06-phased-refactoring-roadmap.md)의 초기화 감소 효과는 조건부다. `characterCards.ts:32`가 가져오는 `characters.ts:35`에도 파서 import가 있다. 파서의 DOMPurify 훅 3개와 `$effect.root` 3개가 실행되는지 각 진입점을 독립된 모듈 캐시에서 확인한다. 직접 import 제거만으로 초기화 제거를 확정할 수 없다. `pnpm docs:owner src/ts/hash.ts`는 현재 소유 가이드를 찾지 못하므로 신규 경로와 테스트의 담당 가이드를 먼저 정한다.

## 복구 판정의 최소 경계

[복구 분석](./targets/src__ts__storage__journalRecovery__ts.md)의 전체 추출보다 작은 단위로 시작한다. `journalRecovery.ts:174–249`의 `validIntent`, `decideRecordRecovery`와 관련 타입만 옮기고 기존 경로에서 다시 내보낸다. `heldRecordSnapshot` 호출과 오래된 행을 초안으로 보내는 조건은 기존 호출부(1017–1019행)에 둔다. 판정 입력은 `{ revision: string; text: string } | null`이다.

현재 판정은 `resourceSync.svelte.ts:4916–4928`의 `sameJson`을 직접 호출한다. 권장안은 이 비교 함수를 먼저 작은 일반 TS 모듈로 옮겨 기존 경로로도 내보내는 것이다. 동기화 담당자와 함께 문자열 일치, 길이 불일치, 파싱 실패, 같은 길이의 JSON 값 비교를 확인한다. 동기화 파일이 편집 중이면 판정 함수에 비교 함수를 인자로 넘기고 기존 공개 함수에서 주입하는 방식으로 범위를 줄일 수 있다.

`journalRecovery.test.ts:34–108`의 레코드 판정과 [부팅 복구](../../structure/draft-recovery.md#boot-recovery)를 기준으로 확인한다. 최종 값이 서버와 같아도 미확정 업데이트는 `unresolvedSent`와 함께 재전송한다. 미확정 삭제 뒤 같은 값을 다시 추가하는 경우는 초안이다. 채팅 판정은 `patchedLore`와 `validRecoveryOp`의 공유 호출부를 함께 검토한 뒤 진행한다. `draftBefores`는 1262행에서 저장한 연산 객체를 1506–1845행에서 다시 찾으므로 객체 복사와 Apply 변경은 별도 검증이 필요하다.

## P0 담당자 간 공유 경로

아래 담당은 파일의 실제 소비자와 `pnpm docs:owner` 결과를 바탕으로 제안한 리뷰 범위다. [로드맵의 병렬 작업표](./06-phased-refactoring-roadmap.md)에서 작업을 나눌 때 같은 파일을 수정하는 PR은 순서대로 합친다.

| P0 대상                                                                  | 경로와 담당                                                                                                          | 합치기 전 확인                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 서버 `assemble.ts`, `runner.ts`                                          | 메모리 담당이 `limits.ts`를 먼저 합친다. `jobHost.ts`는 생성 담당과 공동 검토한다.                                   | `runner.ts:137`이 조립 코드를 읽고 두 구조화 작업이 다시 러너를 읽는다. 두 작업이 수정하는 `recordJob.ts`와 `rebuild.ts`는 먼저 합친 쪽을 기준으로 갱신한다.                                                           |
| 서버 `resourceStore.ts`, `chatStore.ts`                                  | 서버 저장소 담당이 `storePrimitives.ts`를 한 번만 도입한다. `memory/schema.ts`는 구조화 메모리 담당과 공동 검토한다. | `resourceStore.ts:750,1045`가 `CHAT_OPEN_SCHEMA_SQL`을 사용한다. `chatStore.ts:467,1720–1727`의 초기 생성과 기존 DB 이행을 함께 확인한다. `memoryStore.ts:60`의 `STAGED_CHAT_SEQS`도 추적한다.                         |
| 탭 `chatStore.svelte.ts`, `resourceSync.svelte.ts`, `journalRecovery.ts` | 동기화 담당은 `sameJson`, 채팅 담당은 `chatNoticeLabels.ts`, 복구 담당은 `recoveryDecisions.ts`를 맡는다.            | `loreLabel`은 `chatStore.svelte.ts:8199`에서 `findCharacter`를 호출한다. 조회를 주입하거나 연결된 항목을 전달한다. `ReloadNotice.svelte:5`는 `refusedNotice`를 읽는다. 기존 공개 경로와 `chatStoreMock.ts`를 검증한다. |
| `v3.svelte.ts`                                                           | 플러그인 담당이 권한 해시와 저장소 API의 변경 시점을 조정한다.                                                       | 128, 190행에서 두 탭 저장소를 읽는다. 5426, 5500행의 로그를 옮기면 `vite.config.ts:33–53`의 `logSites`도 함께 수정한다.                                                                                                |
| `DefaultChatScreen.svelte`                                               | 화면 담당이 채팅 저장소와 동기화 API 변경을 함께 검토한다.                                                           | 89, 165행의 import와 660–726, 1402행의 `observedTranscript` 및 `followSendTail`을 확인한다. [읽던 위치 유지](../../structure/chat-screen.md#transcript-window)와 전송 직후 끝으로 이동을 같은 검증 범위에 둔다.        |

예정 경로의 자동 매칭은 `recoveryDecisions.ts`와 `chatNoticeLabels.ts`를 `persistence`로, `storePrimitives.ts`와 `memory/schema.ts`를 `self-host-server`로 분류한다. 기존 복구 파일의 담당은 `draft-recovery`다. 실제 분리 시 [소유 규칙](../../structure/README.md#update-and-verify-a-guide)에 따라 구체적인 경로 규칙을 추가하고 공유 계약을 확인한다.

## 기준선 검증

변경 전 `pnpm --silent test:agent`로 아래 9개 파일을 실행해 **455건 통과**를 확인했다. 이 결과는 현재 코드의 기준선이다. 각 PR에서 해당 행을 다시 실행하고 [저장소 검증 규칙](../../../STRUCTURE.md#verification)을 적용한다.

| 범위                | 파일                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `server/src/tests/` | `memoryTasks.wiring.test.ts`, `memoryTasks.recording.test.ts`, `memoryTasks.rebuild.test.ts`, `assemble.structuredMemory.test.ts`, `memoryJobs.structured.test.ts` |
| `src/ts/`           | `characterCardsRealmImport.test.ts`, `globalApiRetention.test.ts`, `plugins/apiV3/permissions.test.ts`, `storage/tests/journalRecovery.test.ts`                    |
