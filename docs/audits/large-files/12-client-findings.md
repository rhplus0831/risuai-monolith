# 클라이언트 부수 발견 재검증

[종합 보고서](./01-comprehensive-audit-report.md) 3.1의 클라이언트 Med·Low와 3.2의 클라이언트·공유 코드 판정을
기준 커밋 `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`에서 재검토했다. 아래 등급은 후속 작업의 제안이다.
코드에서 확인한 조건과 실제 사용자에게 발생했는지 확인할 수 없는 영향은 구분했다.

## 플러그인

### 프레임 교체 후 공급자 잔존 · Med 유지

메인 또는 채팅 프레임이 다른 문서로 이동하면 `endReplacedPlugin`이 현재 메인 호스트의 일치 여부를 확인하고
`unloadV3Plugin`을 호출한다. 이 경로는 인스턴스와 채팅을 정리하고 호스트를 종료한다.
`src/ts/plugins/apiV3/v3.svelte.ts:989–1021,6115,6460`

`addProvider`가 등록하는 콜백, 옵션, UI 이름, 모델 메타데이터에는 이 경로에서 실행할 개별 해제 처리가 없다.
전체 재로드는 `clearPluginProviders()`와 메타데이터 배열 초기화를 수행한다.
`src/ts/plugins/apiV3/v3.svelte.ts:4550–4587,6391–6397`, `src/ts/plugins/pluginHooks.ts:214–227`

모델 목록은 이 메타데이터를 읽고 작업 콜백은 이름으로 공급자를 찾는다. 프레임 교체 직후에도 종료된 공급자가 선택될
가능성이 있다. 실제 종료 후 요청 결과는 미확인이다. `src/ts/model/modellist.ts:235,305`,
`src/ts/network/jobChannel.ts:1227`, `src/ts/process/request/request.ts:894`

해제 시 등록한 인스턴스와 현재 콜백의 동일성을 확인해 해당 항목만 제거한다. 동일 이름을 다른 플러그인이 다시 등록한
경우와 프레임 교체 후 목록·실행 경로를 함께 검사한다. 기존 `src/ts/plugins/pluginLifecycle.test.ts:649–659,717–747`은
동일 이름 교체와 잘못된 등록 거부를 검증한다.

### SafeElement의 선택자 해석 · Low

`getElementById`와 `getElementsByClassName`은 각각 `#`, `.` 뒤에 입력을 그대로 붙여 DOM 선택자로 전달한다.
예를 들어 ID `a:b`는 의사 클래스 구문으로 해석될 수 있고 클래스 `a b`는 하위 요소 선택자로 해석된다.
`src/ts/plugins/apiV3/v3.svelte.ts:541–563`, `src/ts/plugins/apiV3/risuai.d.ts:802,809`

ID는 `CSS.escape`로 처리하고 클래스는 공백으로 나눈 각 토큰을 이스케이프해 결합한다. 특수 문자, 복수 클래스,
빈 입력의 결과를 검증한다. 이 근거로 확인되는 영향은 조회 정확성이다.

### saveSecretHeader · 문서화된 제한

호스트는 경고를 기록하고 저장 없이 완료한다. 공개 선언의 주석과 작성자 문서 모두 저장하지 않는다고
명시한다. `src/ts/plugins/apiV3/v3.svelte.ts:5831–5837`, `src/ts/plugins/apiV3/risuai.d.ts:1809–1813`,
`docs/plugin-api/network.md:25`

현재 계약에 맞는 동작이다. 호환용 스텁으로 분류하고 결함 목록에서 제외한다.

## 캐릭터 설정과 미디어

### VOICEVOX · 조건부 Med

음성 목록 조회는 스타일 배열을 JSON으로 직렬화하며 선택 해제 값은 `null`이다. 저장 필드 `speaker`는 선택적 문자열이고
편집기는 값이 있으면 바로 파싱한다. 잘못된 문자열이 들어오면 렌더링 중 예외가 발생한다. 정상 선택 경로는 유효한
배열을 생성한다. 손상된 값의 유입과 화면 복구 범위는 미확인이다. `src/ts/process/tts.ts:968–988`,
`shared/database.ts:887–888`, `src/lib/SideBars/CharConfig.svelte:1545–1560`

편집기에서 파싱 실패와 배열 형식 오류를 처리하고 사용자가 다시 선택할 수 있게 한다. 빈 값, 손상된 문자열,
유효한 배열을 검사한다.

### ElevenLabs와 NovelAI · 누락된 예외 처리 주장 기각

ElevenLabs는 HTTP 실패와 예외를 자체 처리해 빈 배열을 반환한다. NovelAI는 동기 함수로 내장 배열을 반환한다.
두 `{#await}`에 `{:catch}`가 없다는 사실만으로 요청 실패가 화면까지 전파된다고 볼 수 없다.
`src/ts/process/tts.ts:947–961,991–1007`, `src/lib/SideBars/CharConfig.svelte:1534,1623`

ElevenLabs의 성공 응답은 `res.data.voices`를 그대로 반환하므로 형식 오류를 다룰 때는 이 경계에서 배열 여부를 확인한다.

### 이미지 생성 오류 · Low로 조정

DALL·E와 OpenAI 호환 공급자의 인레이 실패는 응답을 `JSON.stringify`로 표시하고 빈 문자열을 반환한다.
OpenAI 호환의 971행은 일반 생성 실패로 `false`를 반환한다. DALL·E 일반 HTTP 실패는 `imageErrorText`를 사용한다.
문자열 본문에서만 추가 인용부호와 이스케이프가 생기며 객체는 두 방식 모두 직렬화한다.
`src/ts/process/stableDiff.ts:210–212,601–618,953–972`

작업 콜백은 빈 결과를 `CallbackFailed`로 처리한다. 플레이그라운드도 인레이 경로를 사용한다.
`src/ts/network/jobChannel.ts:1136–1153`, `src/lib/Playground/PlaygroundImageGen.svelte:26`

오류 표시를 `imageErrorText`로 통일하고 반환값은 유지한다. 기존 `src/ts/process/imageDelivery.test.ts:239–249`의
일반 생성 검증에 두 공급자의 인레이 문자열 오류를 추가한다.

### 이미지 선택과 감정 이름 · Low

대표 이미지 삭제는 자산 길이를 확인한 후 인덱스 0을 넘긴다. 개별 선택은 반복문에서 받은 인덱스를 즉시 넘긴다.
함수 안에서는 캐릭터의 존재만 확인하고 자산의 `uri`를 읽으므로 범위를 벗어난 호출은 예외가 된다.
현재 UI에서 잘못된 인덱스가 전달되는 사례는 확인하지 못했다. `src/lib/SideBars/CharConfig.svelte:925–929,948–953`,
`src/ts/characters.ts:186–194`, `src/ts/characters.test.ts:311`

자산이 없으면 목록 변경 전에 반환한다. 감정 이미지 선택은 GIF도 허용하지만 이름에서 소문자 `.png`, `.webp`만
위치와 관계없이 제거한다. `wink.gif`는 그대로 남아 CBS `emotionlist`에도 그 이름이 전달된다.
`src/ts/characters.ts:203–218`, `shared/cbs/registry.ts:1419–1431`
신규 이름에서만 세 확장자를 대소문자 구분 없이 끝에서 제거하고 기존 이름은 보존한다.

## 작성창과 화면

### 삭제된 채팅의 훅 결과 · Low로 조정

`onChatRemoved`는 채팅 또는 캐릭터 단위로 여러 맵과 저널을 정리한다. 모듈 수준 `hookDrafts`는 이 목록과
`forget`의 정리 대상에서 빠진다. `src/ts/process/composerDrafts.svelte.ts:252,292–311,995–1021`

훅 결과 문자열이 탭에 남는다. 같은 키가 재사용되고 새 초안이 이전 결과와 일치할 때 편집 여부와 저널의 훅 표시에도
영향을 줄 수 있다. 재사용 사례는 미확인이다. `src/lib/ChatScreens/DefaultChatScreen.svelte:1168,1229`,
`src/ts/process/composerDrafts.svelte.ts:448–454`

기존 삭제 루프에 맵을 포함하고 영구 삭제, 캐릭터 삭제, 휴지통 이동을 구분해 검증한다.
[초안 복구 계약](../../structure/draft-recovery.md#composer-api)

### 프롬프트 검사기 · Low로 조정

패널을 감싼 배경은 클릭 대상만 확인한다. 가이드는 누르기와 떼기가 모두 배경에서 일어나는지 확인하는
`backdropDismiss`를 요구한다. 패널에서 텍스트를 선택하다 배경에서 놓을 때 닫힐 가능성이 있다.
`src/lib/Others/PromptCacheInspectorModal.svelte:796–801`,
[대화상자 가이드](../../structure/ui-theming.md#dialogs-popovers-and-portals)

같은 가이드는 개별 컴포넌트의 z-index를 허용한다. `z-50`만으로 위반을 확정할 수 없다. 창의 Escape 핸들러는
`topEscapeOwner()`를 확인하지 않지만 일부 상위 레이어는 전역 캡처에서 먼저 이벤트를 차단한다.
`src/App.svelte:333–335`, `src/lib/Others/PromptCacheInspectorModal.svelte:784–792`,
[Escape 처리 순서](../../structure/app-shell.md#escape-order)

배경에 공통 도우미를 적용하고 상위 레이어가 열린 상태의 Escape와 드래그 해제를 브라우저에서 검증한다.
동시 닫힘은 미확인이다.

### 버튼과 스타일 · Low

접힌 대화의 더 보기 영역은 외부 `button` 안에 실제 `button`을 렌더링하는 `Button`을 둔다.
외부 요소에 동작이 없으므로 레이아웃용 `div`로 교체하고 키보드 초점이 한 번만 멈추는지 확인한다.
`src/lib/ChatScreens/DefaultChatScreen.svelte:176,3624–3634`, `src/lib/UI/GUI/Button.svelte:31`

`CharConfig.svelte:904,1558`의 `p2`와 `text=neutral-200`은 각각 `p-2`, `text-neutral-200`으로 수정할 후보이다.
실제 렌더링 결과는 미확인이다.

### 동시 진행 표시 · 단일 표시 정책 확인

서버는 기존 `progress` 알림을 보낸다. 탭은 마지막으로 열린 작업을 소유자로 기록하고 다른 작업의 종료를 무시한다.
`server/src/prompt/runner.ts:912–914,1834–1840`, `src/ts/network/jobChannel.ts:1791–1801,1945–1949`

A가 열린 뒤 B가 열리면 A의 표시가 덮인다. B 종료 시 A가 자동 복원되지 않는다. 기존 테스트는 마지막 소유자 보호를
명시한다. 별도 `memoryProgress`는 작업별로 저장하고 앱은 선택한 채팅의 진행 상태를 우선한다.
`src/ts/network/jobChannel.test.ts:524–574`, `src/ts/network/jobChannel.ts:419–425,461–472`,
`src/ts/stores.svelte.ts:254–264`, `src/App.svelte:110`

현재 정책에서는 결함 판정을 보류한다. 기존 알림에도 채팅별 복원이 필요할 때 A와 B의 교차 종료 및 채팅 전환을
검증한다.

## 빌드와 미사용 코드

- **빌드 경로 의존성 확인.** `api.log`와 채팅 인스턴스의 `api.alert`는 정적 `console.log`를 사용한다.
  `logSites`에 있는 파일만 `productionLog`로 치환되고 이후 strip이 나머지 정적 호출을 제거한다.
  `src/ts/plugins/apiV3/v3.svelte.ts:5425–5427,5497–5503`, `vite.config.ts:33–54,75–81`
  테스트는 원래 경로에 가상 모듈을 넣어 출력과 기록을 검사하므로 실제 메서드의 이동을 놓칠 수 있다.
  이동 시 경로 목록과 테스트를 함께 갱신한다. `src/ts/diagnostics/productionConsole.test.ts:36,49,76–82`
- **테스트 전용 사용.** `getFetchData`의 제품 호출은 검색되지 않았다. 보존 테스트와 모의 객체에서 사용하므로
  삭제 시 테스트를 공개 로그 조회 경로로 옮긴다. `src/ts/globalApi.svelte.ts:759–766`,
  `src/ts/globalApiRetention.test.ts:548–549`, `src/ts/tests/globalApiMock.ts:52`
- **미사용 선언.** `shared/database.ts:783`의 비공개 `OutputModal`은 선언만 확인했다.
  `src/lib/ChatScreens/Chat.svelte:136`의 `uuidv4` 별칭은 미사용이고 `v4`는 2840, 2865, 2870행에서 사용한다.
  두 미사용 선언을 제거할 수 있다.
- **중복 이름.** `src/ts/characterCards.ts:31,851,1030`과 `src/ts/characters.ts:20,676,694`은 각각
  `v4`와 `uuidv4`를 모두 호출한다. `src/lib/SideBars/CharConfig.svelte:55,94,1005,1121`도
  `Check`와 `CheckInput`을 모두 렌더링한다. 호출부까지 이름을 통일할 때만 정리한다.
- **CBS 호출 보존.** `shared/cbs/registry.ts:731,749,1421,1616,2220,2284`의 지역 변수는 미사용이다.
  호출은 호스트에 따라 부수 효과가 있다. 범위 지정 파서의 `scopedDb`는 프리셋, 모델 프리셋, 페르소나를 검사한다.
  `src/ts/parser/parser.svelte.ts:2312–2320`
  다만 `parseText`는 콜백 전에 이미 `arg.db ?? ev.host.getDatabase()`를 평가한다.
  `shared/cbs/evaluator.ts:803–805,828`, `src/ts/parser/tests/scopedParser.test.ts:170–184`
  여섯 호출이 각각 필수라는 주장은 미입증이다. `lastmessageid`는 총 메시지 수가 있으면 호출 전 반환한다.
  지역 변수만 정리하려면 호출은 보존한다. 호출 삭제는 명시적 `arg.db`와 호스트별 검증을 거쳐 판단한다.

## 검증 범위

`rg`로 `src`, `shared`, `server`, `util`, `e2e`, `public`의 참조를 확인했다. 기존 테스트는
`pnpm --silent test:agent --force`로 실행했다. 첫 실행에서 `PromptCacheInspectorModal.test.ts`의 Gemini
차이 표시 검증이 한 번 실패했다. 단독 자동 재실행과 동일한 9개 파일 재실행은 통과했다. 원인은 미확인이다.

- `productionConsole`, `pluginLifecycle`, `jobChannel`, `ttsAuxCredentials`, `composerDrafts`, `characters`,
  `PromptCacheInspectorModal`, `globalApiRetention`, `scopedParser` 9개 파일 248건 통과.
- `imageDelivery`, `imageAuxCredentials` 2개 파일 76건 통과.

기존 테스트 결과는 위의 조건부 증상을 별도로 재현한 결과가 아니다. 브라우저 실측과 전체 제품 빌드는 수행하지 않았다.
