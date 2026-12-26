# 의존성 그래프 독립 재검증

기준 커밋 `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`에서 [04](04-dependency-analysis.md)의 순환 그룹 크기와 대상 간 연결 수를 재현했다. [06](06-phased-refactoring-roadmap.md)의 Wave 0 변경을 모의 적용하면 **정적 값 순환 그룹은 10개에서 7개로 줄고, 동적 import를 포함한 클라이언트 그룹은 106개 파일로 유지된다.** 서버의 세 그룹은 지정한 소비자가 새 모듈을 직접 참조할 때 해소된다. 클라이언트의 두 순환에는 별도 경로가 남는다.

## 재현 범위

기준 커밋의 저장소 루트에서 의존성을 설치한 뒤 다음 명령을 실행한다. [검증 스크립트](graph-review.mjs)는 작업 트리의 추적 파일을 읽고 메모리에서만 연결을 바꾼다.

```sh
git rev-parse HEAD
pnpm exec node docs/audits/large-files/graph-review.mjs
```

- `git ls-files src server shared`에서 `.ts`, `.svelte`, `.js`, `.mjs`, `.cjs`를 선택하고 `src/ts/rpack/`을 제외하면 2,169개다. 테스트, 테스트 지원, 픽스처, 언어 파일, 선언 파일을 제외한 운영 노드는 **1,016개**다. [03](03-all-files-statistics.csv)의 운영 파일 1,017개에는 그래프 확장자 범위 밖의 `src/styles.css`가 포함된다.
- TypeScript AST로 import, 재수출, 문자열 리터럴 동적 import, 타입 참조를 읽었다. Svelte는 script 블록을 추출했다. 상대 경로와 `src/` 별칭을 파일, 확장자 보완, index 순으로 해석했다. 혼합 선언은 값 연결로 계산했다. 동일한 방향의 파일 쌍은 한 번만 센다. 운영 파일의 파싱 오류와 비리터럴 import는 0건이었다. 미해결 경로는 범위 밖의 루트 파일, 미디어, 제외한 rpack이었다.
- Tarjan 알고리즘으로 두 파일 이상인 강연결 성분(SCC)을 구했다. 변경마다 원본 그래프에서 시작해 남은 경로를 너비 우선 탐색했다. 기존 공개 재수출은 유지하고, 소비자가 다른 값도 가져오면 기존 연결을 유지했다. 새 모듈에는 명시한 의존성만 부여했다. 결과는 소스 수준의 도달 가능성이다. 번들 최적화, 실제 초기화 순서, 기능 동등성은 미검증이다.

| 연결 범위             | SCC 수 | 크기 내림차순                                 | 55개 대상 내부 연결 |
| --------------------- | -----: | --------------------------------------------- | ------------------: |
| 정적 값               |     10 | 53, 7, 7, 3, 2, 2, 2, 2, 2, 2                 |                 172 |
| 정적 값과 동적 import |      7 | 106, 7, 7, 3, 2, 2, 2                         |                 176 |
| 타입 포함 전체        |     14 | 124, 44, 31, 29, 6, 3, 3, 2, 2, 2, 2, 2, 2, 2 |                 237 |

04 §3의 상위 진입·진출 수는 전체 연결 기준으로 일치했다. 운영 파일에서 `shared/structuredMemory.ts`로 들어오는 연결은 정적 값 81개, 타입 포함 96개다. `chatStore.svelte.ts`는 정적 값 144개, 동적 포함 146개, 타입 포함 167개다. 픽스처를 따로 세면 `shared/structuredMemory.ts`, `shared/promptCacheDiff.ts`, `server/src/prompt/assemble.ts`에 각각 9, 1, 2개가 추가된다. 뒤 두 파일의 운영 진입 수는 각각 1, 2개다.

## Wave 0의 아홉 변경안

각 항목의 파일명은 해당 영역의 디렉터리를 기준으로 줄였다. 화살표는 가져오는 쪽에서 제공하는 쪽으로 향한다.

### 서버

1. **데이터 저장소** — `server/src/data/`에서 `chatStore`, `memoryStore`, `checkpointStore`, `chats`, `dataHealth`, `snapshots`의 `resourceStore` 값 참조를 `storePrimitives`로 바꾸고, `memoryStore`와 `checkpointStore`의 `chatStore` SQL 상수 참조도 옮기면 7개 그룹이 해소된다. `memory/schema.ts`를 추가하기 전에도 같은 결과다. `resourceStore.ts:104,133,149`의 세 저장소 참조는 남는다. `chatStore.ts:80`이 기존 재수출을 계속 쓰면 순환이 재발한다. `COUNT_USER_TURNS_SQL`은 `MESSAGE_ROLE_SQL`에도 의존한다(`chatStore.ts:422,470`). `serialize`는 내부 직렬화·검증 함수와 깊이 제한을 함께 옮겨야 한다(`resourceStore.ts:199,5614–5677`). 04의 4개 재순환은 `storePrimitives → storeSnapshot → chatStore`를 추가한 가정에서 재현된다. `memoryStore`, `checkpointStore`까지 참조하면 각각 5개, 6개로 늘어난다.
2. **프롬프트** — `server/src/prompt/`에서 `limits.ts`만 분리하면 `runner.ts:143 → recordJob.ts:43 → runner.ts`가 남는다. `jobHost.ts`만 분리하면 `memoryTasks`, `chapters`, `rebuild`, `recordJob`, `testRun`의 **5개** 그룹이 남는다. `memoryTasks → rebuild → recordJob → memoryTasks`가 한 예다. 두 변경을 함께 적용하면 해소된다. `assemble.ts:138`, `recordJob.ts:45`, `rebuild.ts:42`의 제한값 참조를 모두 바꾸고, `runner`의 9개 호출자 중 어댑터를 쓰는 8개를 `jobHost`로 연결했다. `recordJob`이 기존 재수출을 쓰면 2개 순환이 남는다. `chatMessageOverhead`는 `runner.ts:608,923,931`에서 공유하므로 함께 이동하거나 독립 함수로 두어야 한다.
3. **LLM** — `server/src/llm/openAI/responses.ts:10–16`에서 두 토큰 상한 함수를 `shared.ts`로 돌리면 기존 3개 그룹이 해소된다. `requests.ts:66`의 재수출만 제거하고 `request.ts:33`에서 직접 가져오면 `request ↔ responses`가 남는다. 두 변경을 함께 적용해도 순환은 없다. `invalidOutputTokenCap`은 `shared/llm/request.ts`의 `withNoFallback`을 사용한다(`request.ts:16–24,156`). `stopsToolLoop`와 URL 처리 통합은 이 순환 해소의 필수 조건이 아니다.
4. **작업 오류** — `llm/requests.ts:40`에서 `markFailure`를 독립적인 `jobs/jobFailure.ts`로 돌리면 `generationJobs.ts`까지의 값 경로가 사라진다. 그러나 `generationJobs.ts:173–229`의 `GenerationRunnerError`, `foreignFailures`와 조회 함수가 같은 상태를 공유해야 한다. 새 모듈이 기존 클래스를 다시 가져오면 `requests → jobFailure → generationJobs`와 두 작업 모듈의 순환이 생긴다. 30분 상수는 `generationJobs.ts:122`와 `llm/requests.ts:2000`에 있다.
5. **작성 설정** — `routes/structuredMemory.ts:144`의 두 함수를 `writerSettings.ts`로 돌리면 직접 연결은 사라진다. `routes/structuredMemory.ts:110 → chapters.ts:31 → writer.ts`는 남는다. `writer.ts:373–411`의 보조 함수와 `adopt.ts`의 `adoptedEvents`까지 고려해야 한다.

### 클라이언트

6. **해시** — `src/ts/parser/parser.svelte.ts:2033–2035`의 `hasher`를 분리하면 `characterCards.ts:56`, `globalApi.svelte.ts:10`의 직접 연결은 사라진다. 정적 경로 `characterCards.ts:32 → characters.ts:35 → parser.svelte.ts`와 `globalApi.svelte.ts:6 → util.ts:5 → characters.ts:35 → parser.svelte.ts`가 남는다. 53개 그룹도 유지된다. 파서의 DOMPurify 훅과 효과 등록을 피한다는 보장은 성립하지 않는다(`parser.svelte.ts:133,163,204,786,864,1581`).
7. **복구 알림** — `journalRecovery.ts:55–92`는 세 레이블 외에 `appendMessage`, `pinChat`, `installRecoveredChat` 등도 가져온다. `src/lib/Others/ReloadNotice.svelte:5`가 가져오는 함수는 이동 목록에 없는 `refusedNotice`다. 두 직접 연결 모두 남는다. `loreLabel`은 `chatStore.svelte.ts:1320–1329,8195–8203`에서 캐릭터 자료를 조회하고, `refusedTitles`는 언어 상태를 읽는다. 모의 변경은 `records.svelte.ts`를 이용하는 경우다. 조회를 위해 새 모듈에서 `chatStore`를 다시 가져오면 정적 그룹이 **54개**로 커진다. 알림 UI의 직접 연결을 없애려면 `refusedNotice`도 옮겨야 한다.
8. **작업 추적** — `chatStatus.svelte.ts:40,576`에서 `readChatAgain`을 여전히 호출하고, `serverCommands.ts:117–123`은 상태 갱신 함수들을 사용한다. `followedJobs.ts`를 추가해도 두 파일의 순환이 유지된다. `readChatAgain`은 `serverCommands.ts:736–751`의 `readRecoveringChat`에 의존하므로 함수만 이동해도 역방향 참조가 남을 수 있다. 이 연결까지 제거한 별도 가정에서 정적 SCC 수는 6개다.
9. **구조화 메모리** — `memoryRecordPress.ts:159`는 `memoryChaptersResultView`의 유일한 운영 호출자다. `structuredMemory.svelte.ts:4235`의 동적 import를 제거해도 `structuredMemory.svelte.ts:150 → serverAuth.ts:132,179,267 → alert.ts`가 남는다. `resourceClient.ts:43`도 `serverAuth`를 가져온다. 돌아오는 경로는 `alert.ts:6 → stores.svelte.ts:4 → chatStore.svelte.ts:5052 → structuredMemory.svelte.ts`다. 인증 쪽 동적 연결까지 제거한 가정에서는 최대 그룹이 99개로 줄었다. 이 가정은 인증 흐름의 변경을 권고하는 것이 아니다. 경고 이동 시 객체별 중복 억제와 실패 시 대체 출력도 확인해야 한다(`structuredMemory.svelte.ts:4214,4230–4239`).

## 04의 추가 제안과 판정 기준

- `memory/sourceHash.ts`로 `messageSourceHash`만 이동하면 `window.ts:20`에서 `greetingSourceHash` 때문에 `memoryStore`를 계속 가져온다. `chatHistoryCapture.ts:27`도 다른 값을 사용한다. 두 해시를 함께 옮기면 `window`의 직접 연결을 없앨 수 있다. 해시 버전과 필드 선택은 `memoryStore.ts:2751–2759`에서 확인했다.
- `dynamicItems.ts:68`의 두 타입을 `lanes.ts`로 옮기는 모의 변경 후에도 `dynamicItems → host → scripts → runSetup → memoryTasks → retrieve`가 남아 44개 그룹이 유지된다. 반대 방향은 `retrieve.ts:50`의 값 import다. `edits.ts:44 → pages.ts:1 → facts.ts`도 값 연결이고, `pages.ts:45`와 `facts.ts:17`의 역방향은 타입이다. 29개 공유 그룹에도 `shared/contextReport.ts:20–27 → structuredMemory.ts` 같은 값 연결이 있다. 두 그룹 모두 타입을 포함해야 순환이 성립한다.
- `chatHistoryStore.ts:29`의 `isAssetStorageKey`는 `routes/storage.ts:49–52`가 `data/storageKey.ts:102`에서 재수출한다. 기존 정의로 직접 연결하면 경로 모듈까지의 정적 경로가 사라진다.

Wave 0의 재측정 기준은 **정적 10 → 7, 동적 포함 7 → 4**다. 남는 정적 그룹은 53개 하나와 2개 여섯이다. `readChatAgain` 관련 연결까지 해소해도 2개 그룹 다섯과 53개 그룹 하나가 남는다. 06 §4의 목표인 정적 5개를 달성하려면 추가 정적 그룹 하나를 지정해야 한다. 구현 후에는 각 그룹의 구성원과 잔여 경로를 다시 비교하고, 실제 실행과 테스트에서 초기화 순서와 상태 공유를 검증해야 한다.
