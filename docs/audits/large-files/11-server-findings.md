# 서버·공유 코드 재검증

[종합 보고서](01-comprehensive-audit-report.md)의 3.1과 3.2에서 서버·공유 코드 항목을 `433a985e0` 기준으로 재검토했다. 심각도는 실제 호출 경로에서 확인한 영향에 따라 조정했다. 테스트는 기존 동작을 확인하는 근거로 사용했고, 별도로 재현한 경우 입력과 결과를 명시했다.

## 3.1 동작과 영향

### 프롬프트 캐시 비교 · 중간 유지

같은 모델의 OpenAI 요청에서 기준 메시지를 `A, B`, 비교 메시지를 `A`로 두고 각 메시지의 역할을 `user`로 지정했다. JSON 문자열을 `analyzePromptCacheDiff`에 전달하면 모델 정보와 A가 일치한 뒤 기준 인덱스 2가 `first_break`, `trimmed`로 두 번 나온다. `extractBaselinePrefixSplit` 결과는 `matchedTexts: ["A"]`, `invalidatedTexts: ["B", "B"]`였다. 첫 불일치 행을 추가한 뒤 삭제 구간을 `restPair`부터 다시 순회한다. `shared/promptCacheDiff.ts:835–870,927–960`

검사기는 행마다 목록을 그리며 중복된 텍스트를 토큰 계산에 넘긴다. 영향은 비교 화면과 추정치에 있다. `src/lib/Others/PromptCacheInspectorModal.svelte:134,334–381,1567–1570`

삭제 구간의 시작을 `Math.max(restPair, prefixCount + 1)`로 바꾸고, 기준 인덱스의 유일성과 무효화 텍스트를 검증한다. 기존 앞쪽 대화 삭제 테스트는 별도 분기를 통과한다. `shared/tests/promptCacheDiff.test.ts:956–994`

### 채팅 기록 WAL · 낮음으로 조정

예외가 발생하면 `checkpointWal`은 `failed(error)`가 만든 객체를 버린다. 정기 작업은 중단 없이 끝났을 때 반환값 없이 이 함수를 호출한다. `server/src/data/chatHistoryStore.ts:525–527,1834–1840`, `server/src/data/chatHistoryPass.ts:300`

읽기 작업 때문에 체크포인트가 미뤄지는 경우는 유지보수 함수가 정상적으로 허용한다. 예외가 발생할 때 진단 정보가 사라지는 문제가 확인됐다. 기록 유실은 확인되지 않았다. `server/src/data/sqliteMaintenance.ts:24–35`

예외에 한해 `promptSnapshots.ts:469–475`처럼 경고를 남기고, 체크포인트 예외를 주입해 경고와 기록 작업의 결과를 함께 확인한다. `server/src/tests/chatHistoryPass.test.ts:153`은 정상 완료를 검사한다.

### 리소스 저장소 종료와 휴지통 시계 · 각각 낮음으로 조정

- `close()`는 `withdrawalListeners`, `unprojectedChats`, `replayPayloads`를 비우지 않는다. 앱은 철회 알림에 관찰자를 등록하고 종료 시 저장소를 닫는다. 닫힌 저장소를 계속 참조할 때만 이 상태가 유지된다. 재생 캐시는 4,096개와 2 MiB로 제한된다. 종료 시 세 컬렉션과 `replayBytes`를 함께 초기화하는 정리를 고려한다. `server/src/data/resourceStore.ts:1463–1479,4269–4274,5090–5091,5111–5122`, `server/src/app.ts:680,1782`, `server/src/tests/withdrawals.test.ts:91`
- `changeChatTrash`는 휴지통 시각을 `Date.now()`로 저장한다. 주입한 `now()`는 캐릭터 휴지통에 쓰이며 기본값은 시스템 시계다. 자동 삭제는 별도 시계로 보존 기한을 계산한다. 두 시계를 다르게 설정한 경우에만 차이가 생긴다. 채팅에도 `now()`를 적용하고 시스템 시계와 주입 시각을 달리한 테스트로 확인한다. 기존 채팅 테스트는 시스템 시계를 고정한다. `server/src/data/resourceStore.ts:1180,4368,4581`, `server/src/data/chatTrashPurge.ts:36–51`, `server/src/tests/chatTrash.test.ts:23`

### OpenAI 도구 호출 · 결함 판정 철회

일괄 응답은 인수가 `undefined` 또는 `null`이면 오류 메시지를 돌려준다. 스트리밍에서는 호출별로 빈 문자열을 만들고 문자열 조각을 이어 붙인다. 두 경로 모두 `normalizeToolCalls`에서 빈 문자열을 `{}`로 바꾼다. 따라서 스트리밍에서 인수 필드가 생략돼도 이름이 있으면 인수 없는 호출로 처리된다. `server/src/llm/openAI/requests.ts:94–97,929–943,1275–1286,1423–1448`

테스트가 이 차이를 명시하고 빈 인수의 후속 요청도 확인한다. 검사 조건을 통일하면 기존 동작이 달라질 수 있다. 스트리밍에서 인수 필드가 끝까지 생략되는 입력을 직접 검사하면 정책을 더 명확히 고정할 수 있다. `server/src/tests/llmOpenAiAdapters.test.ts:255–275,339–349`

### Ollama 오류 전파와 중단 리스너 · 결함 판정 철회

비동기 `ReadableStream.start`에서 반복자가 던지면 반환된 프로미스의 거부로 스트림이 오류 상태가 된다. 요청 서비스는 `reader.read()`의 실패를 받아 요청을 종료하고 `JobRequestError`를 전달한다. 별도 `controller.error` 호출은 불필요하다. 기존 Ollama 테스트는 정상 스트림의 마지막 청크를 검사한다. `server/src/llm/request.ts:1761–1774`, `server/src/llm/requests.ts:1268–1293`, `server/src/tests/llmProviderAdapters.test.ts:1209`

두 `abortSignal` 등록은 `requestOobaLegacy`에 있고 Ollama는 `arg.ctx.signal`을 사용한다. 각 등록은 `once: true`이며 요청 서비스가 정상 완료에도 내부 컨트롤러를 중단한다. 이 경로에서는 완료 후 리스너가 계속 남는다는 근거가 없다. 장시간 유지되는 신호를 별도로 전달하는 호출은 검증하지 않았다. `server/src/llm/request.ts:726,1174–1181,1251,1322,1744`, `server/src/llm/requests.ts:905–920,1239–1248`

### 트리거 사전 조회 · 중간 유지

`{}`에서 `constructor`를 조회하면 `v2HasDictKey`는 `0`을 반환하지만 `v2GetDictVar`는 상속된 함수를 읽는다. `storableVar`는 이 값을 그대로 통과시키며 `setVar`는 채팅 변수에 넣고 서비스로 전달한다. 실제 저장 결과는 검증하지 않았다. `server/src/prompt/triggers.ts:266–279,770–798,2064–2075,2125–2135`, `server/src/lua/bindings.ts:726–745`

조회 전에 `Object.hasOwn(dict, key)`로 검사하고 누락된 키는 기존처럼 문자열 `"null"`로 처리한다. 상속된 키와 JSON에 직접 정의된 같은 이름의 키를 함께 검사해야 한다. 기존 테스트는 일반 누락 키와 원시 값 보존을 다룬다. `server/src/tests/triggerRuntime.dataEffects.test.ts:92–94,132–165`

### Lua 토큰 계산 권한 · 낮음으로 조정

`tokenize`의 기본값은 `true`다. 권한이 없으면 `googleClaudeTokenizing`을 끈다. 현재 Lua의 로어북과 `getTokens`는 모두 `isLow(ctx)`를 넘기고, V2 트리거도 권한을 명시한다. 현재 경로의 권한 우회는 확인되지 않았다. `server/src/lua/bindings.ts:321,942–947,1656,2125–2129`, `server/src/prompt/triggers.ts:505–507,1882,2259–2265`

호출자가 권한을 생략할 수 없도록 서비스 타입과 구현에서 두 번째 인자를 필수로 바꾼다. 권한별 토큰 계산 경로는 `server/src/tests/promptRunner.stages.test.ts:726–755`에서 확인할 수 있다.

### 보류 후보 처리 순서 · 낮음 유지

유효한 요청에 오래된 리비전과 HypaV3 채택 대기가 겹치면 `/held`는 먼저 409를 반환한다. `/page-tools`의 페이지 생성과 `/edits`의 사실·스레드 추가는 채택 대기부터 확인해 400을 반환한다. 두 경우 모두 쓰기 전에 거절한다. `server/src/routes/structuredMemory.ts:2064–2074,2125–2135,2588–2594,2655–2664`

채택 대기 조건은 페이지·사건·스레드·사실이 모두 비어 있어도 보류 후보를 허용한다. 화면은 실패 메시지를 표시하고 다시 읽는다. 현재 409를 유지할지 결정하기 전에 두 조건을 동시에 설정한 응답 테스트를 추가한다. `server/src/prompt/memory/structured/writer.ts:373–375,399–411`, `src/lib/Others/StructuredMemory/HeldTab.svelte:81–108`, `server/src/tests/structuredMemoryRoutes.pages.test.ts:1311`

### Flow 목표값 · 낮음 유지

토큰 목표와 `flowEvents`가 모두 0이면 준비 단계의 목표는 0이고 검색 결과는 `Number.MAX_SAFE_INTEGER`다. 사전 검사는 타임라인과 제목 수를 직접 보고, 후보 계산은 두 수가 0일 때 빈 목록을 만든다. 실제 카드 지출에는 검색 결과가 쓰인다. `server/src/prompt/memory/structured/step.ts:448–456,492–495,623,644`, `retrieve.ts:539–558,1774–1776,1861`, `card.ts:783–784`은 모두 `server/src/prompt/memory/structured/` 아래에 있다.

추가 사건이 선택된 증거는 없다. 지출 내역은 목표값을 그대로 전달하고 화면은 이 특수값을 별도 표시한다. 두 단계에서 목표 계산을 공유하고, 제목만 활성화된 경우에는 기존 특수값을 유지한다. `server/src/prompt/memory/structured/lanes.ts:234–237,345`, `src/lib/Others/StructuredMemory/MemoryManifest.svelte:171–173`, `server/src/prompt/memory/structured/retrieve.test.ts:908–914`

### 출처 ID 보존 · 낮음 유지

지원 근거가 사라진 항목을 유지할 때 `entryKeep`, `keepSection`, `relationshipKeep`은 철회된 사건만 제거한다. `factKeep`은 현재 존재하는 미철회 사건만 보존한다. 동일한 출처 목록에 없는 ID까지 포함하면 사실에서만 그 ID가 사라진다. `server/src/prompt/memory/structured/edits.ts:597–604,765–781,966–975,1269–1276`

[편집 계약](../../structure/structured-memory/records.md#the-edit-route)은 페이지 계열에서 철회된 출처의 제거를 명시한다. 누락된 사건의 보존 정책부터 결정하고 네 편집에 동일한 입력을 적용해 비교한다. 기존 경로 테스트는 유지와 보호 설정을 다룬다. `server/src/tests/structuredMemoryRoutes.facts.test.ts:153–178`, `server/src/tests/structuredMemoryRoutes.entries.test.ts:201–234`, `server/src/tests/structuredMemoryRoutes.edits.test.ts:830,1023–1036`

## 3.2 미사용 코드와 삭제 조건

- `keptPromptRunIds`는 선언 외 코드 참조가 없다. 실제 정리는 `latestRetry`와 `selectRunsHoldingPrompts`를 사용한다. 저장소 외부 사용 여부를 확인한 뒤 제거하고 [작성 가이드](../../structure/structured-memory/writer.md)의 165행도 함께 수정한다. `server/src/data/memoryStore.ts:610–622,756–764,925–931`
- `OutputModal`은 선언만 있는 비공개 타입이다. `shared/database.ts:783`에서 삭제할 수 있다.
- `requestCompaction`은 제품 호출이 없지만 테스트 네 곳에서 사용한다. 실제 요청 경로는 `compactNow`를 호출한다. 테스트에서 직접 예약하는 동작을 대체할 수 있는지 확인하기 전까지 유지한다. `server/src/prompt/dynamicSection.ts:886,1069–1085`, `server/src/routes/dynamicSection.ts:188`, `server/src/prompt/dynamicSection.test.ts:755–768`, `server/src/tests/promptRunner.dynamicSection.test.ts:276`
- `plainCardPrompt`의 `main` 분기는 도달 가능하다. 마지막 `else`와 같은 인자로 한 번씩 파싱하므로 두 분기를 합칠 수 있다. `globalNote`의 치환과 자산 명령 처리는 유지한다. `server/src/prompt/assemble.ts:1966–1983`, `server/src/tests/assemble.test.ts:806,1708`
- CBS의 여섯 `getDatabase()` 호출은 반환값을 사용하지 않는다. 모두 뒤따르는 `contextChar`에서 다시 읽으며 `contextChat`도 이를 거친다. 탭의 `scopedDb`가 대상 존재를 검사하는 것은 사실이다. 공통 평가기도 일반 텍스트 처리 전에 `arg.db`가 없으면 데이터베이스를 읽는다. 따라서 여섯 호출이 검사에 필수라는 주장은 근거가 부족하다. 삭제를 검토할 때는 각 매크로의 대상 소실과 읽기 순서를 확인한다. `shared/cbs/registry.ts:122–143,731,749,1421,1616,2220,2284`, `shared/cbs/evaluator.ts:805–826`, `src/ts/parser/parser.svelte.ts:2312–2320`, `src/ts/parser/tests/scopedParser.test.ts:170–185`

## 검증 범위

`pnpm --silent test:agent`로 관련 16개 파일의 테스트 621개가 통과했다. 실행 중 캐시 입력이 바뀌어 결과는 캐시에 저장되지 않았다. 제품 코드와 테스트는 수정하지 않았다. 엄격 접두사 중복 외의 예외 및 복합 조건 판정은 코드와 기존 테스트를 대조한 결과다.
