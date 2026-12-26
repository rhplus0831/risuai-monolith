# High 항목 교차 검증

[종합 보고서 3.1절](01-comprehensive-audit-report.md#31-confirmed-defects--securityconsistency-hazards-m)의 복구 재시도, 페이지 작업, Tavern 채팅 가져오기를 커밋 `433a985e0`에서 확인했다. 세 항목 모두 High를 유지할 근거가 부족하다.

## 복구 재시도 · 낮음

읽지 못한 채팅의 예약 행이 남고 저널이 활성 상태일 때만 재시도한다. 대기 시간은 5초부터 두 배씩 늘어나 최대 60초다. 재시도 중 예외는 무시한다. `src/ts/storage/journalRecovery.ts:2482-2483,2516-2523,2866-2871`

복원으로 저장이 중단되면 `assertSaveAdmission`은 예외를 던진다. 다만 재시도는 먼저 채팅을 읽고, 아직 예약된 행이 있을 때만 저장 허용 여부를 검사하는 정산 경로로 들어간다. 복원 안내를 확인하면 일반적으로 페이지를 다시 불러온다. `src/ts/storage/journalRecovery.ts:2841-2863`, `src/ts/storage/resourceSync.svelte.ts:4175-4179,4254-4266,4298-4308`

정적 분석상 안내를 닫지 않은 동안 불필요한 재시도가 이어질 수 있다. 복원 후 반복 실행은 재현하지 않았다. 기존 테스트는 일시적인 읽기 실패 뒤 편집이 저장되는 경우를 다룬다. `src/ts/bootstrap.journalRecovery.chats.test.ts:1370-1383,1436-1452` 복원 중단 신호로 대기를 취소하고, 임시 실패의 재시도는 유지하는 회귀 테스트를 권한다.

## 페이지 영구 삭제 · 중간, 조건부

`purgePage`는 확인 전에 채팅과 페이지 ID, 제목을 잡는다. 확인 뒤 `runTool`이 그때의 `copy.data`를 쓰고 `sendChange`가 현재 `copy.revision`을 전송한다. 병합과 분할은 확인 전 리비전을 명시적으로 전달한다. `src/lib/Others/StructuredMemory/PagesTab.svelte:1563-1578,1856-1873,2189-2198,2244-2265,2277-2297`

확인 중 같은 페이지가 갱신되고 계속 휴지통에 있으면 이전 제목으로 확인한 뒤 최신 리비전의 페이지를 삭제할 수 있다. 서버는 휴지통 상태와 요청 리비전을 검사하므로 최신 리비전을 보내면 이 변경을 충돌로 감지할 수 없다. `server/src/prompt/memory/structured/pages.ts:2656-2660`, `server/src/routes/structuredMemory.ts:2594-2604,2617`, `server/src/data/memoryStore.ts:1583-1589`

아래 격리 실험에서 요청 리비전 변경을 재현했다. 서버 삭제는 실행하지 않았다. 확인 전에 페이지와 리비전을 보관해 `runTool`에 전달하고, 확인 중 갱신 테스트에 삭제를 추가할 것을 권한다. 기존 테스트는 채팅 전환 시 요청 대상과 도구를 검사하며, 갱신 전 리비전 검사는 병합과 분할에만 적용한다. `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts:720-771,837-878`

## 패키지 가져오기 · 결함 판정 철회

파일 선택 전에 채팅과 리비전을 보관한다. 같은 채팅에서 탭이 닫히거나 조작이 제한되면 중단한다. 채팅이 바뀌면 원래 채팅으로 요청하고 현재 화면에는 결과를 적용하지 않는다. `src/lib/Others/StructuredMemory/PagesTab.svelte:834,2356-2378`, `src/ts/process/structuredMemory.svelte.ts:1753-1766`

기존 테스트는 파일 선택 중 원래 채팅이 삭제돼 다른 채팅으로 전환되더라도 원래 경로와 리비전으로 요청하는 동작을 요구한다. 같은 채팅에서 탭이 닫히면 취소하는 경우도 검사한다. `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts:777-831,888-914` 서버는 삭제된 채팅에 404를 반환한다. `server/src/routes/structuredMemory.ts:2752-2771` 전환 후 일괄 취소는 기존 계약을 바꾸므로 삭제 문제와 분리한다.

## Tavern JSONL · 낮음

쉼표 연산자 때문에 조건은 `mes`의 참 여부만 따른다. 첫 행은 건너뛰고 이후 역할은 `is_user`로 정한다. 정상적인 캐릭터 메시지는 `is_user: false`이므로 앞쪽 조건을 그대로 필수화하면 해당 메시지가 사라진다. `src/ts/characters.ts:721-745`, `src/ts/charactersImportChat.test.ts:70-79,282-297`

Node에서 원본 반복문과 `formatTavernChat`을 추출해 헤더 뒤 한 행씩 실행했다. `{mes:"ok"}`는 `char`, `{is_user:"false",mes:"ok"}`는 `user`로 들어갔다. `{mes:1}`은 `chat.replace is not a function`을 던졌다. 실제 가져오기에서는 외부 예외 처리기가 오류를 알린다. `src/ts/characters.ts:836-838,891-895`

정상 입력의 손실은 확인되지 않았다. 쉼표 식을 명시적인 메시지 검사로 바꾸고, 누락된 역할과 잘못된 타입을 허용할지 정한 뒤 해당 입력을 테스트에 추가할 것을 권한다.

## 실행 범위

`pnpm --silent test:agent`로 `src/ts/charactersImportChat.test.ts`, `src/ts/bootstrap.journalRecovery.chats.test.ts`, `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts`를 함께 실행해 184건이 통과했다. 이 합계는 전체 실행 결과이며 각 위험 조건을 재현한 횟수는 아니다.

## 추가 재현 실험 · 삭제 요청의 리비전

주 세션에서 기준 커밋을 별도 임시 디렉터리에 풀고 `StructuredMemoryPanel.pageTools.test.ts:837–886`의 병합·분할 테스트를 복사본에서만 삭제 시나리오로 바꿨다. 재현 절차는 다음과 같다.

1. `servePageTools()`로 시작하고 `state.trash = [{ ...editablePage(), id: "trashed", trashedAt: 1 }]`로 설정한다. 기존 POST 모의 응답은 409로 유지한다.
2. 휴지통의 `trashed` 페이지를 선택하고 `alertConfirm` 응답을 보류한 채 영구 삭제를 누른다.
3. `state.revision`을 `refreshed-during-confirmation`으로, 휴지통 항목 제목을 `Changed during confirmation`으로 바꿔 패널을 갱신한다. 새 제목이 표시된 뒤 확인을 승인한다.
4. `pnpm --silent test:agent --force --no-rerun src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts`로 요청 본문을 검사한다. `before-tool`을 기대했을 때 해당 사례만 실패하고 24건이 통과했다. 실제 전송값인 `refreshed-during-confirmation`으로 기대값만 바꾼 대조 실험은 25건 모두 통과했다. 페이지 ID는 그대로였다.

이 실험은 UI에서 갱신을 강제로 주입했다. [휴지통 계약](../../structure/structured-memory/pages.md#the-trash)상 일반 페이지 편집은 휴지통에서 거부된다. 실제 환경에서 확인창이 열린 동안 동일 항목의 변경이 도달하는 경로와 빈도는 확인하지 않았다. 따라서 요청값 변화는 재현됐지만 실제 오삭제는 미확인이다.
