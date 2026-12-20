# Wave 2 정적 감사 보고서 — 모달·콘텐츠/카드·플러그인 v3·Lua/MCP·CBS/파서·네트워크/번역/OOC·프로세스 (2026-12-20)

- **기준 커밋:** `66967648e` (`docs(structure): clarify proxy body buffering and Gemini tool follow-up returns`, 브랜치 `dev`)
- **감사 일자:** `2026-12-20`
- **범위:** 4-Wave 28-Shard 전체 코드베이스 정적 감사 중 **Wave 2** — **7개 샤드(`W2-S1`~`W2-S7`), 245개 파일 / 87,240 LOC** (100% 매니페스트 완독)
  - **`W2-S1`** (35파일, 12,382 LOC): `src/lib/Others/*` 루트 모달·다이얼로그·오버레이 (`HypaV3Modal`/`RequestLogs`/`StructuredMemory` 하위 디렉터리는 Wave 1 완료)
  - **`W2-S2`** (61파일, 14,312 LOC): `src/ts/*` 루트 (`characterCards.ts`, `characters.ts`, `globalApi.svelte.ts`, `stores.svelte.ts`, `util.ts` 등), `src/ts/drive/*`, `src/ts/horde/*`, `src/ts/media/*`, `src/ts/model/*`, `src/ts/rpack/*`, `src/ts/util/*`
  - **`W2-S3`** (19파일, 12,801 LOC): `src/ts/plugins/*` 및 `src/ts/plugins/apiV3/*` 전체
  - **`W2-S4`** (40파일, 14,610 LOC): `server/src/lua/*`, `server/src/scripts/*`, `shared/scripts/*`, `server/src/mcp/*`, `shared/mcp/*`, `src/ts/process/mcp/*` 전체
  - **`W2-S5`** (27파일, 11,410 LOC): `shared/cbs/*`, `src/etc/*`, `src/ts/parser/*` 전체
  - **`W2-S6`** (42파일, 16,181 LOC): `server/src/translation/*`, `shared/translation/*`, `src/ts/diagnostics/*`, `src/ts/network/*`, `src/ts/ooc/*`, `src/ts/translator/*` 전체
  - **`W2-S7`** (21파일, 5,544 LOC): `src/ts/process/*` 루트 전체 (`command.ts`, `modules.ts`, `composerDrafts.svelte.ts`, `memoryTasks.svelte.ts` 등)
- **감사 렌즈 및 컷오프:** 실재 **결함(`P1` / `P2` / `P3`)** 및 **비효율(`High` / `Med`)**만 채택. `Low` 미세 최적화, Dead code, 단순 스타일·네이밍 지적, [`known-issues.md`](../../../../backlog/known-issues.md)·[`found-issues.md`](../../../../backlog/found-issues.md)·가이드 `Known Hazards` 기등록 항목은 제외.
- **검증 방식:**
  - **Finders (7명, 읽기 전용):** 각 샤드 매니페스트의 모든 파일을 처음부터 끝까지 완독하고 소비자 코드(`file:line`), [`STRUCTURE.md`](../../../../../STRUCTURE.md) 불변식(`D1`~`D7`, `P1`~`P2`, `S1`~`S4`, `U1`~`U5`), 담당 가이드 `Known Hazards`, 백로그를 대조해 44건의 후보를 접수.
  - **Skeptic (`w2-skeptic`, Gemini Neon XHigh):** 7개 샤드의 100% 매니페스트 커버리지(245/245 파일, 87,240 LOC)를 검증하고, 모든 `P1`/`P2`/`High` 및 런타임 도달성·샌드박스·CBS·프로토콜·자격 증명 마스킹이 비자명한 `P3` 후보 20건을 두 Refuter에 균등 분배했으며, 나머지 24건을 사이트·소비자·가이드·백로그 원문 대조로 직접 검증.
  - **Refuters (`w2-refuter-1`·`w2-refuter-2`, Gemini Neon XHigh, 격리 `share` 워크트리):** 배정된 20건 전량에 대해 `V2`/`V3`/`V7` 준수 결정론적 Vitest 프로브 테스트를 작성·실행(총 53개 프로브 테스트 통과: `w2-refuter-1` 30/30, `w2-refuter-2` 23/23)한 뒤 임시 프로브 파일을 전부 삭제하고 `git status --short` 클린(`""`) 상태를 확인.
- **등급 및 판정 기준:** [2026-12-19 정적 감사 보고서](../static-audit-2026-12-19.md)의 결함(`P1`/`P2`/`P3`)·비효율(`High`/`Med`)·판정(`confirmed`/`confirmed, narrower`/`refuted`/`already recorded`) 기준을 따른다.

---

## 샤드별 커버리지 및 집계 요약

총 **245개 파일(87,240 LOC)**을 완독해 **44건**의 후보(원 제안 결함 37, 비효율 7)가 접수되었으며, 검증 결과 **42건 확정**(결함 **37건**: `P1` 0, `P2` 10, `P3` 27; 비효율 **5건**: `High` 1, `Med` 4), **1건 기각(`Refuted`)**, **1건 기등록 제외(`Already Recorded`)**로 최종 정리되었다. (오류 경로 스트림·파일 핸들 정리 누락 2건 `W2-S4-E1`·`W2-S4-E2`는 비효율 `Med`에서 `P3` 결함으로 재분류했다.)

### 샤드별 집계

| 샤드     | 담당 영역                                                    | 파일 수 |        LOC | 접수   | 확정   | 기각(`Refuted`) | 기등록(`Already Recorded`) | P1    | P2     | P3     | High  | Med   |
| -------- | ------------------------------------------------------------ | ------: | ---------: | ------ | ------ | --------------- | -------------------------- | ----- | ------ | ------ | ----- | ----- |
| `W2-S1`  | `src/lib/Others/*` 루트 모달·다이얼로그·오버레이             |      35 |     12,382 | 11     | 11     | 0               | 0                          | 0     | 4      | 6      | 1     | 0     |
| `W2-S2`  | `src/ts/*` 루트, `drive`, `horde`, `media`, `model`, `rpack` |      61 |     14,312 | 5      | 5      | 0               | 0                          | 0     | 0      | 4      | 0     | 1     |
| `W2-S3`  | `src/ts/plugins/*`, `src/ts/plugins/apiV3/*`                 |      19 |     12,801 | 9      | 8      | 1               | 0                          | 0     | 3      | 3      | 0     | 2     |
| `W2-S4`  | `server/src/lua`, `scripts`, `mcp`, `shared/mcp`, `ts/mcp`   |      40 |     14,610 | 6      | 6      | 0               | 0                          | 0     | 1      | 5      | 0     | 0     |
| `W2-S5`  | `shared/cbs/*`, `src/etc/*`, `src/ts/parser/*`               |      27 |     11,410 | 5      | 5      | 0               | 0                          | 0     | 1      | 3      | 0     | 1     |
| `W2-S6`  | `translation`, `diagnostics`, `network`, `ooc`, `translator` |      42 |     16,181 | 6      | 5      | 0               | 1                          | 0     | 0      | 5      | 0     | 0     |
| `W2-S7`  | `src/ts/process/*` 루트                                      |      21 |      5,544 | 2      | 2      | 0               | 0                          | 0     | 1      | 1      | 0     | 0     |
| **합계** | **Wave 2 전체 (100% 매니페스트 커버)**                       | **245** | **87,240** | **44** | **42** | **1**           | **1**                      | **0** | **10** | **27** | **1** | **4** |

### 검증 주체별 판정 집계

| 검증 주체                         | 대상   | `confirmed` | `confirmed, narrower` | `refuted` | `already recorded` | 등급·분류 조정                                     |
| --------------------------------- | ------ | ----------- | --------------------- | --------- | ------------------ | -------------------------------------------------- |
| `w2-refuter-1` (Vitest 프로브)    | 10     | 8           | 2                     | 0         | 0                  | 없음                                               |
| `w2-refuter-2` (Vitest 프로브)    | 10     | 7           | 2                     | 1         | 0                  | `W2-S3-D5` (`P2→P3`)                               |
| `w2-skeptic` (소스·소비자·가이드) | 24     | 23          | 0                     | 0         | 1                  | `W2-S4-E1`, `W2-S4-E2` (`Med` 비효율 → `P3` 결함)  |
| **전체 합계**                     | **44** | **38**      | **4**                 | **1**     | **1**              | **하향 1건 (`P2→P3`), 재분류 2건 (`Med→P3` 결함)** |

---

## 확정 결함 (37건: `P1` 0건, `P2` 10건, `P3` 27건)

### `P1` 결함 (0건)

Wave 2에서는 확정된 `P1` 결함이 없다. HTML/CSS 새니타이저(`parseGuiHtml`·`DOMPurify` 훅·`scopeCss`·`cssImportPolicy`), Lua 샌드박스/SSRF `egress.ts`·`lowLevelAccess` 게이트, `P2` 자격 증명 `auxFetch` 라우팅 및 `addFetchLog` 레닥션의 핵심 보안 경계는 모두 유지됨을 확인했다.

---

### `P2` 결함 (10건)

#### `W2-D1` (`W2-S3-D1`) · `P2` · `confirmed` (`w2-refuter-2`) — 플러그인 `srcdoc` 인라인 `<script>`가 미이스케이프 `</script>`로 조기 종료되어 시작 실패 및 iframe HTML 주입 발생

- **위치:**
  - [factory.ts:1254-1274](../../../../../src/ts/plugins/apiV3/factory.ts#L1254-L1274) (`options.guestPrelude` `:1258`, `userCode` `:1261`), [developMode.ts:12](../../../../../src/ts/plugins/apiV3/developMode.ts#L12)
  - 소비자/생산자: [v3.svelte.ts:5378-5381](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5378-L5381) (`startChatInstance`), [5694-5698](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5694-L5698) (`executePluginV3`), [plugins.svelte.ts:249-256](../../../../../src/ts/plugins/plugins.svelte.ts#L249-L256)
- **위반 불변식:** [plugin-sandbox.md](../../../../structure/plugin-sandbox.md) (`SandboxHost.run` 스크립트 로딩 안전성)
- **원인 및 consumer 흐름:** `SandboxHost.run`은 `iframe.srcdoc`의 `<script nonce="${this.nonce}">` 블록 내부에 `options.guestPrelude`와 `userCode`를 이스케이프 없이 직접 보간한다. 개발자 모드(`settings.ui.enableDevTools`)의 `databaseAccessRecorderScript`도 `JSON.stringify(pluginName)`만 사용해 `</script>`를 이스케이프하지 않으며 `plugins.svelte.ts:249-256`은 임의의 `//@name`을 수용한다. 플러그인 코드(문자열 리터럴·정규식·주석 포함)나 `//@name`에 대소문자 무관 `</script>`가 들어 있으면 HTML 파서가 `<script>` 태그를 조기 종료해 구문 오류(`SyntaxError`)로 플러그인 기동이 실패하고 나머지 텍스트가 iframe DOM의 원시 HTML로 파싱된다. (CSP `script-src 'nonce-...' 'wasm-unsafe-eval'`과 불투명 오리진 샌드박스는 유지되므로 nonce 없는 인라인 스크립트 실행은 차단된다.)
- **검증 근거 (`w2-refuter-2`, `w2RefuteFactoryProbe.test.ts` 통과):** `DOMParser().parseFromString(srcdoc, "text/html")` 프로브에서 `</script>` 직전에 첫 `<script>`가 잘려 `new Function(scripts[0].textContent)`가 `SyntaxError`를 던지고 `#injected` 요소가 `body`에 파싱됨을 확인했으며, `databaseAccessRecorderScript('plug</script>...')`가 `userCode` 도달 전 `<script>`를 절단함을 검증.
- **영향:** `</script>`를 포함하는 정상 플러그인(예: HTML/템플릿 생성 플러그인)이 로드에 실패하고, 특수 `//@name`이나 본문이 iframe 문서에 원시 HTML을 주입한다.

#### `W2-D2` (`W2-S3-D2`) · `P2` · `confirmed, narrower` (`w2-refuter-2`) — `risuFetch` 중단 신호 미전달 및 `nativeFetch`/`risuFetch` 언로드·채팅 인스턴스 해제 후 디스패치 누락

- **위치:**
  - [v3.svelte.ts:3725-3742](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L3725-L3742) (`risuFetch`), [3743-3788](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L3743-L3788) (`nativeFetch`), [1400](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L1400), [5413-5453](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5413-L5453) (`disposeChatInstance`)
  - 소비자: [globalApi.svelte.ts:900-926](../../../../../src/ts/globalApi.svelte.ts#L900-L926) (`globalFetch`), [1426-1437](../../../../../src/ts/globalApi.svelte.ts#L1426-L1437) (`fetchNative`); [factory.ts:1301-1305](../../../../../src/ts/plugins/apiV3/factory.ts#L1301-L1305) (`SandboxHost.terminate`)
- **위반 불변식:** [plugin-sandbox.md](../../../../structure/plugin-sandbox.md) Invariants (동기 호스트 진입 시 `hostCallSignal` 캡처 및 언로드 시 진행 중 호스트 호출 중단)
- **원인 및 consumer 흐름:**
  1. `risuFetch`(`:3725-3742`)는 `hostCallSignal()`을 전혀 캡처하지 않고 `globalFetch`에 `abortSignal`을 전달하지 않으므로, `SandboxHost.terminate()`가 실행되어도 진행 중 `risuFetch` 요청이 중단되지 않는다.
  2. `nativeFetch`와 `risuFetch` 모두 진입 시와 `await` 경계 이후 `unloading`/`callSignal?.aborted`를 확인하지 않는다. `nativeFetch`는 `await options.body.arrayBuffer()`(`:3771`) 대기 중 언로드가 일어나도 `fetchNative`(`globalApi.svelte.ts:1426`)를 호출해 로그 기록 및 트랜스포트 진입까지 진행하며, `unloadV3Plugin`의 1초 `onUnload` 대기 구간(`unloading === true`, `terminate()` 전, 기존 호스트 허용 유지)에서는 `nativeFetch`·`risuFetch` 모두 미중단/미지정 신호로 실제 네트워크 요청을 디스패치한다. 또한 채팅 인스턴스의 `disposeChatInstance`(`:5413-5453`)는 `bumpPermissionGeneration`을 호출하지 않아 `silentPluginFetchPermission`의 `await permissionHash()`(`:1400`)를 넘긴 뒤 해제 후에도 요청이 디스패치된다.
- **검증 근거 (`w2-refuter-2`, `w2RefuteV3Probe.test.ts` 통과) 및 좁혀진 범위:**
  - **반박된 하위 주장:** 일반 게스트 `nativeFetch(url, { signal: ownController.signal })`가 헤더 대기 중 `terminate()`를 무시한다는 주장(실제로는 `factory.ts:792-808,1302`가 `this.abortControllers`를 일괄 abort하므로 중단됨)과 메인 인스턴스 대화형 동의 대기 중 `unloadV3Plugin`을 무시한다는 주장(`bumpPermissionGeneration`이 `v3.svelte.ts:905,1424,1433`에서 `"Permission denied..."`로 거부함)은 반박됨.
  - **확정된 경로:** `risuFetch` 중단 신호 누락, `Blob.arrayBuffer()` 경유 후 호출, 1초 `onUnload` 구간 디스패치, 채팅 인스턴스 `disposeChatInstance` 후 디스패치 전량 실증.
- **영향:** 플러그인 언로드·리로드·채팅 인스턴스 해제 후에도 `risuFetch`가 계속 실행되거나 잔여 `nativeFetch`/`risuFetch` 요청이 외부로 전송된다.

#### `W2-D3` (`W2-S3-D4`) · `P2` · `confirmed` (`w2-refuter-2`) — 플러그인 DOM 이벤트·IPC 채널 콜백의 미처리 프로미스 거부 및 지연 키 이벤트의 해제·`terminalNoticeShown` 무시

- **위치:**
  - [v3.svelte.ts:582-599](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L582-L599) (`SafeElement.addEventListener`), [622-631](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L622-L631) (`removeEventListener`), [5090-5096](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5090-L5096) (`postPluginChannelMessage`), [5653-5659](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5653-L5659) (`loadV3Plugins`)
  - 소비자: [factory.ts:709-778](../../../../../src/ts/plugins/apiV3/factory.ts#L709-L778), [bootstrap.ts:452-457](../../../../../src/ts/bootstrap.ts#L452-L457), [alert.ts:261-263](../../../../../src/ts/alert.ts#L261-L263)
- **위반 불변식:** 호스트 미처리 프로미스 거부 격리 및 [plugin-sandbox.md](../../../../structure/plugin-sandbox.md) Invariants (`terminalNoticeShown` 래치 중 플러그인 키 이벤트 차단)
- **원인 및 consumer 흐름:** `SandboxHost`의 게스트 콜백 래퍼(`factory.ts:709-778`)는 게스트 예외나 언로드(`"The plugin was unloaded"`) 시 거부되는 `Promise`를 반환한다. 그러나 `SafeElement.addEventListener`(`:582-584,:596-598`)와 `postPluginChannelMessage`(`:5090-5096`)는 이 반환 프로미스에 `.catch()`를 붙이지 않아, 거부 시 전역 `unhandledrejection` 핸들러(`bootstrap.ts:452-457`)가 호스트 사용자에게 원시 `alertError` 모달을 띄운다. 또한 키 이벤트(`keydown`/`keyup`/`keypress`)의 0~99 ms 랜덤 지연 `setTimeout`(`:586-599`)은 `removeEventListener`나 `loadV3Plugins` 해제 시 취소되지 않고, 타이머 발화 시점에도 제거 여부나 `terminalNoticeShown()`을 재검사하지 않는다.
- **검증 근거 (`w2-refuter-2`, `w2RefuteV3Probe.test.ts` 통과):** `click` 콜백 예외, IPC 채널 리스너 거부, 지연 `keydown` 중 `loadV3Plugins([])` 해제 모두 미처리 프로미스 거부를 발생시켰고, `removeEventListener` 이후 및 `alertTerminal`로 `terminalNoticeShown()`이 래치된 이후에도 예약된 지연 `keydown`이 게스트로 전달됨을 확인.
- **영향:** 플러그인 리스너 오류나 언로드 경합마다 호스트 전역 오류 모달이 뜨고, 제거된 키 리스너나 터미널 알림 래치 직후에도 키 이벤트가 전달된다.

#### `W2-D4` (`W2-S4-D1`) · `P2` · `confirmed` (`w2-refuter-2`) — `risu-set-character-info`가 필드 값 타입 검증을 생략해 캐릭터 이름 삭제 및 잘못된 타입 영속화 유발

- **위치:**
  - [shared/mcp/risuaccess/characters.ts:625-660](../../../../../shared/mcp/risuaccess/characters.ts#L625-L660) (`setCharacterInfo`, 대조: [shared/mcp/risuaccess/modules.ts:529-537](../../../../../shared/mcp/risuaccess/modules.ts#L529-L537))
  - 소비자: [server/src/mcp/internal.ts:270-307](../../../../../server/src/mcp/internal.ts#L270-L307), [server/src/data/normalize/characters.ts:15-34](../../../../../server/src/data/normalize/characters.ts#L15-L34), [shared/characters.ts:177](../../../../../shared/characters.ts#L177), [208-249](../../../../../shared/characters.ts#L208-L249); [src/ts/process/mcp/risuaccess/host.ts:131-152](../../../../../src/ts/process/mcp/risuaccess/host.ts#L131-L152), [characterStore.svelte.ts:281-298](../../../../../src/ts/storage/characterStore.svelte.ts#L281-L298); [shared/mutationValidation.ts:119-133](../../../../../shared/mutationValidation.ts#L119-L133)
- **위반 불변식:** [mcp.md](../../../../structure/mcp.md) RisuAccess 불변식(공유 검증으로 거부된 값에 쓰기 없이 `Error:` 반환) 및 [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D4` (외부 변이 검증)
- **원인 및 consumer 흐름:** MCP 호출 경로(`mcp.ts:380-395`, `risuaccess/client.ts:100-143`, `jobTools.ts:383-424`, `shared/mcp/risuaccess/index.ts:17-32`)는 도구 JSON 스키마 검증을 사전 수행하지 않으며, `ModuleHandler.setModuleInfo`(`modules.ts:529-537`)와 달리 `CharacterHandler.setCharacterInfo`(`characters.ts:642-657`)는 키 화이트리스트만 확인하고 값 타입(`string`, `string[]`)을 전혀 검사하지 않는다. `detachPatch`는 임의 JSON 값을 통과시킨다. 결과적으로 서버 경로에서는 `normalizeCharacter`(`shared/characters.ts:177,218-221`)가 비문자열 `name`을 `""`로 덮어써 캐릭터 이름을 지우고, `missing()`이 `undefined`/`null`만 걸러내므로 비문자열 `desc`/`replaceGlobalNote`/`backgroundHTML`이나 비배열 `alternateGreetings`가 그대로 저장되면서 `"Successfully updated character ..."`를 반환한다. 탭 경로(`characterStore.updateCharacter`)는 정규화도 없어 `name: 123`, `firstMessage: null`까지 원본 그대로 저장된다.
- **검증 근거 (`w2-refuter-2`, `w2RefuteRisuAccessTabProbe.test.ts` + `w2RefuteRisuAccessServerProbe.test.ts` 통과):** 탭 경로에서 `name: 123`, `desc: { bad: true }`, `firstMessage: null`, `alternateGreetings: "oops"`, `backgroundHTML: 42`, `replaceGlobalNote: false`가 그대로 저장됨을 확인했고, 서버 경로에서 `name: 123` → `""` 덮어쓰기 및 `firstMessage: null` → `""`, 나머지 비정상 타입 영속화를 검증.
- **영향:** 모델이 잘못된 타입의 MCP 인자를 전달하면 승인 후 캐릭터 이름이 빈 문자열로 덮어써지거나 손상된 필드 타입이 영속 저장되어 후속 UI·프롬프트 처리에서 오류를 유발한다.

#### `W2-D5` (`W2-S5-D1`) · `P2` · `confirmed, narrower` (`w2-refuter-1`) — 제로 폭 문자(`U+200B`–`U+200D`) 부분 편집 선택이 `{ start: 0, end: NaN }`을 반환해 저장 시 선두에 텍스트 삽입

- **위치:**
  - [partialEdit.ts:534-543](../../../../../src/ts/parser/partialEdit.ts#L534-L543), [583-589](../../../../../src/ts/parser/partialEdit.ts#L583-L589), [900-902](../../../../../src/ts/parser/partialEdit.ts#L900-L902)
  - 소비자: [PartialEditController.svelte:146](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L146), [327-346](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L327-L346), [384](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L384), [449](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L449), [709](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L709), [733-740](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L733-L740)
- **위반 불변식:** 부분 편집 원본 범위 유효성 불변식 (`0 <= start <= end <= original.length`)
- **원인 및 consumer 흐름:** `findAllOriginalRangesFromText`는 정규화 전 `if (!plainText) return [];`(`:534`)만 검사하고 정규화 결과 `plN`이 빈 문자열인지 검사하지 않는다. 정규화가 공백·제로 폭 문자를 제거해 `plN === ""`이 되면 `mdN.indexOf("", 0)`이 `0`을 반환하고, `mapBack(0, 0, ...)`이 `mdMap[-1] + 1` → `NaN`을 계산해 `{ start: 0, end: NaN, method: "exact", confidence: 1 }`을 돌려준다(`mdN`도 빈 문자열이면 `start: undefined`). 이어 `replaceRange`(`:900-902`)가 `original.slice(0, 0) + replacement + original.slice(NaN)`(`slice(NaN)`은 `slice(0)`과 동일)을 수행해 선택 구간을 교체하는 대신 원문 맨 앞에 텍스트를 덧붙인다.
- **검증 근거 (`w2-refuter-1`, `__probe_partial_edit.test.ts` 3/3 통과) 및 좁혀진 범위:**
  - **반박된 하위 주장:** 일반 ASCII 공백 전용(`"     "`)과 `\uFEFF` 전용 선택은 `PartialEditController.svelte:146` (`hasTextContent`)과 `:709` (`!sel.toString().trim()`)의 `.trim()` 가드에 의해 UI 경로에서 차단됨.
  - **확정된 소비자 경로:** JS `.trim()`이 `U+200B`–`U+200D`(`ZWSP`/`ZWNJ`/`ZWJ`)를 제거하지 않으므로, `<p>\u200B</p>` 블록 편집(`:146`)과 5자 이상 공백+ZWSP 드래그 선택(예: `"  \u200B  "`, `:709,:734`) 모두 `findAllOriginalRangesFromText`에 도달해 빈 편집 모달을 자동 오픈(`:343-346,:384`)하고 저장 시 `"PREPENDED Hello world"` / `"XHello world"`로 메시지 맨 앞에 무음 삽입됨을 검증.
- **영향:** 제로 폭 문자가 포함된 블록이나 드래그 선택으로 부분 편집을 열면 매칭 실패 대신 빈 편집창이 열리고 저장 시 원문 선두를 변조한다.

#### `W2-D6` (`W2-S7-D1`) · `P2` · `confirmed` (`w2-refuter-1`) — 슬래시 명령(`command.ts`)이 `await resolveEffectiveCharacterOrAlert(ref)` 이후 및 `ref === null`에서 `currentChat` 가드를 누락함

- **위치:**
  - [command.ts:94-107](../../../../../src/ts/process/command.ts#L94-L107), [157](../../../../../src/ts/process/command.ts#L157), [162](../../../../../src/ts/process/command.ts#L162), [168](../../../../../src/ts/process/command.ts#L168), [179-192](../../../../../src/ts/process/command.ts#L179-L192), [200-204](../../../../../src/ts/process/command.ts#L200-L204), [223](../../../../../src/ts/process/command.ts#L223), [229](../../../../../src/ts/process/command.ts#L229)
  - 소비자: [chatStore.svelte.ts:1665](../../../../../src/ts/storage/chatStore.svelte.ts#L1665), [1717-1724](../../../../../src/ts/storage/chatStore.svelte.ts#L1717-L1724); [characterVersions.svelte.ts:611-617](../../../../../src/ts/storage/characterVersions.svelte.ts#L611-L617); [DefaultChatScreen.svelte:1340-1343](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1340-L1343), [1366-1376](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1366-L1376)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` (`await` 경계 후 채팅 존재 재확인) 및 `command.ts:74-77,98-101`의 채팅 소멸 시 명령 소비 계약
- **원인 및 consumer 흐름:** `processCommand`는 `await ensureChatLoaded(ref)`(`:94`) 뒤 `await resolveEffectiveCharacterOrAlert(ref)`(`:97`)를 수행한다. 핀된 채팅의 버전 스냅샷을 비동기 로드(`loadCharacterVersion`)하는 사이 다른 탭/피드 갱신으로 채팅이 삭제·교체되면 `characterVersions.svelte.ts:611-617` 재시도가 헤드 캐릭터 `{ character: head }`를 반환해 `:98`을 통과하지만 `:107`의 `currentChat = findChat(ref)`는 `undefined`가 된다. 그러나 `:107` 직후 `currentChat` null 가드가 없어 `/comment`(`:168`), `/cut` 범위·인덱스(`:179,:182,:186`), `/del`(`:200,:203`)은 `currentChat.message` 접근에서 `TypeError`를 던지고, `/send`(`:157`), `/sendas`(`:162`), `/cut <id>`(`:192`)는 `requireChat(ref)`에서 예외를 던진다. 또한 직접 호출자(기본 인자 `ref = null`)에서는 `/addvar`·`/getvar`까지 `findChat(null)`로 `TypeError`가 발생한다(`DefaultChatScreen.svelte:1340-1343`은 `!ref`를 사전 가드하므로 UI 경로는 첫 번째 경합만 해당).
- **검증 근거 (`w2-refuter-1`, `__probe_command.test.ts` 15/15 통과):** `loadCharacterVersion` 대기 중 핀된 채팅 삭제 시 7개 명령(`/comment`, `/cut` 3종, `/del`, `/send`, `/sendas`) 전량이 `TypeError`/`Error`로 거부되어 `DefaultChatScreen.svelte:1374-1376`에서 원시 예외 알림으로 노출됨을 확인했고, `ref = null` 호출에서는 `/addvar`·`/getvar` 포함 8개 전량이 `TypeError`를 던짐을 검증.
- **영향:** 핀된 채팅에서 슬래시 명령 실행 중 채팅이 사라지면 조용히 소비되지 않고 원시 예외 오류가 노출된다.

#### `W2-D7` (`W2-S1-D1`) · `P2` · `confirmed` (`w2-refuter-1`) — `BookmarkList.svelte`가 `mergeChatMeta` 대신 `setChatMeta`로 `bookmarkNames` 맵 전체를 덮어씀 (`D4`)

- **위치:**
  - [BookmarkList.svelte:133](../../../../../src/lib/Others/BookmarkList.svelte#L133), [145-147](../../../../../src/lib/Others/BookmarkList.svelte#L145-L147) (대조: [Chat.svelte:2033](../../../../../src/lib/ChatScreens/Chat.svelte#L2033))
  - 소비자/계약: [shared/chats.ts:20-33](../../../../../shared/chats.ts#L20-L33) (`CHAT_META_MERGE_KEYS`), [chatStore.svelte.ts:5375-5503](../../../../../src/ts/storage/chatStore.svelte.ts#L5375-L5503), [server/src/data/chatStore.ts:3432](../../../../../server/src/data/chatStore.ts#L3432)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D4` (`shared/chats.ts`의 `ChatOp` 맵 병합 규칙)
- **원인 및 consumer 흐름:** `shared/chats.ts:20-33`은 한 작성자의 항목 변경이 다른 작성자의 항목을 덮어쓰지 않도록 `"bookmarkNames"`를 `CHAT_META_MERGE_KEYS`에 지정하고 `mergeChatMeta`를 제공한다(`Chat.svelte:2033`은 이미 `mergeChatMeta` 사용). 반면 `BookmarkList.svelte`의 `editName`(`:133`)과 `removeBookmark`(`:145-147`)는 `setChatMeta(ref, { bookmarkNames: ... })`로 전체 맵 `op: "meta", set: { bookmarkNames }`를 발행한다. 서버 `chatStore.ts:3432`는 구 리비전 기준 `set`을 `Object.assign(current, set)`으로 적용하므로, 다른 탭/기기에서 동시에 추가·개명한 북마크 이름이 무음으로 유실된다.
- **검증 근거 (`w2-refuter-1`, `__probe_bookmark.test.ts` 통과):** `editName`이 `merge === undefined`인 전체 `set.bookmarkNames` op를 발행해 탭 B의 동시 `m2` 이름 변경을 덮어쓰고, `removeBookmark`도 탭 B의 동시 `m3` 항목을 유실시킴을 검증.
- **영향:** 다중 탭·기기에서 서로 다른 북마크 이름을 수정·삭제할 때 동시 북마크 이름이 조용히 사라진다.

#### `W2-D8` (`W2-S1-D2`) · `P2` · `confirmed` (`w2-refuter-1`) — `BookmarkList.svelte`가 `await alertInput`·`ensureChatWindowLoaded` 이후 `isActiveChat(ref)` 및 북마크 존재 검사를 누락함 (`D7`/`D1`)

- **위치:**
  - [BookmarkList.svelte:46-54](../../../../../src/lib/Others/BookmarkList.svelte#L46-L54), [125-135](../../../../../src/lib/Others/BookmarkList.svelte#L125-L135)
  - 소비자: [chatStore.svelte.ts:1329-1331](../../../../../src/ts/storage/chatStore.svelte.ts#L1329-L1331) (`isActiveChat`), [5375-5492](../../../../../src/ts/storage/chatStore.svelte.ts#L5375-L5492) (`setChatMeta`), [9782-9792](../../../../../src/ts/storage/chatStore.svelte.ts#L9782-L9792) (`ensureChatWindowLoaded`)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D7` (휴지통 채팅에 대한 일반 쓰기 차단) 및 `D1` (`await` 이후 대상 상태 재검증)
- **원인 및 consumer 흐름:** `BookmarkList.svelte:46-54`의 `$effect`는 선택 중 채팅을 핀하고 `:131`의 `ensureChatWindowLoaded(ref)`는 멤버십(`isMember`)만 확인하므로, `await alertInput` 대기 중 다른 탭이 채팅을 휴지통으로 보내거나 해당 북마크를 삭제해도 `ensureChatWindowLoaded`가 휴지통 채팅 미러를 반환한다. `:132-133`은 `isActiveChat(ref)`와 `current.bookmarks?.includes(chatId)`를 검사하지 않고 곧바로 `setChatMeta`를 호출해, 휴지통 채팅에 대해 서버가 거부할 일반 쓰기를 큐에 넣거나 삭제된 북마크 ID에 고아 `bookmarkNames[chatId]` 항목을 기록한다.
- **검증 근거 (`w2-refuter-1`, `__probe_bookmark.test.ts` 통과):** `alertInput` 대기 중 채팅 `k1`을 휴지통으로 이동하면 확인 직후 로컬 `bookmarkNames`가 변조되고 서버에서 거부될 `meta` 쓰기 그룹이 큐잉됨을 확인했고, `alertInput` 대기 중 `m1` 북마크가 제거되면 고아 `bookmarkNames.m1`이 기록됨을 검증.
- **영향:** 휴지통 이동·북마크 삭제와 겹친 북마크 이름 변경 시 `D7` 위반 쓰기 거부 배너 또는 고아 `bookmarkNames` 잔류가 발생한다.

#### `W2-D9` (`W2-S1-D3`) · `P2` · `confirmed` (`w2-refuter-1`) — `PromptCacheInspectorModal.svelte`가 확인 다이얼로그 이후 라이브 `request.chatRef`를 읽고 `loadList()`에 중단·신선도 가드를 누락함

- **위치:**
  - [PromptCacheInspectorModal.svelte:249-263](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L249-L263) (`loadList`), [278-284](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L278-L284), [440-452](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L440-L452) (`handleClearSnapshots`), [778-781](../../../../../src/lib/Others/PromptCacheInspectorModal.svelte#L778-L781) (Refresh 버튼)
  - 소비자: [App.svelte:321-325](../../../../../src/App.svelte#L321-L325), [promptInspector.svelte.ts:22-29](../../../../../src/ts/promptInspector.svelte.ts#L22-L29)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` (`await` 경계 대상 `chatRef` 캡처 및 비동기 응답 신선도/중단 가드)
- **원인 및 consumer 흐름:** `App.svelte:321-325`는 `{#key}` 없이 `request={promptInspectorState.active}`를 반응형 prop으로 전달한다.
  1. `handleClearSnapshots`(`:440-452`)는 `await alertConfirm` 이전에 `request.chatRef`를 캡처하지 않아, 확인 대기 중 `request`가 Chat B로 교체되면(마우스 UI는 `z-50` 오버레이/`alertQueue`가 직접 클릭을 막으므로 프로그래밍·단축키/반응형 전환 경로) `clearChatPromptSnapshots`가 Chat B의 스냅샷을 삭제한다.
  2. Refresh 버튼(`:778-781`)과 삭제 후 호출(`:448`)은 `AbortSignal`과 요청 세대(sequence) 가드 없이 `loadList()`를 호출한다. 따라서 단일 채팅의 일반 UI에서도 느린 Refresh가 진행되는 동안 Clear Snapshots를 완료하면, 뒤늦게 완료된 Refresh 응답이 방금 삭제한 스냅샷 목록을 화면에 부활시키며, 채팅 전환 시에도 구 채팅 목록이 새 채팅 상태를 덮어쓴다.
- **검증 근거 (`w2-refuter-1`, `__probe_inspector.svelte.test.ts` 3/3 통과):** 확인 대기 중 `request` 전환 시 `clearChatPromptSnapshots("c1", "chat-B")` 호출, `loadList()`의 `opts?.signal === undefined`로 인한 Chat B 상태 덮어쓰기, 그리고 단일 채팅 내 느린 Refresh + Clear 조합의 삭제 스냅샷 부활을 모두 확인.
- **영향:** 단일 채팅에서 삭제한 스냅샷이 지연된 Refresh 응답으로 UI에 부활하고, 모달 `request` 교체 시 타 채팅 스냅샷 삭제·목록 오염이 발생한다.

#### `W2-D10` (`W2-S1-D4`) · `P2` · `confirmed` (`w2-refuter-1`) — `GridCatalog.svelte` 휴지통 탭이 `trashTime` 가드 없는 `changeChar`로 휴지통 캐릭터를 열고 새 채팅을 생성함

- **위치:**
  - [GridCatalog.svelte:43-45](../../../../../src/lib/Others/GridCatalog.svelte#L43-L45), [330-342](../../../../../src/lib/Others/GridCatalog.svelte#L330-L342) (특히 `:338`)
  - 소비자: [characters.ts:1142](../../../../../src/ts/characters.ts#L1142), [1187-1202](../../../../../src/ts/characters.ts#L1187-L1202) (`changeChar`); [selection.svelte.ts:163-177](../../../../../src/ts/storage/selection.svelte.ts#L163-L177) (`canSelectCharacter`/`selectCharacter`); [chatStore.svelte.ts:4392-4397](../../../../../src/ts/storage/chatStore.svelte.ts#L4392-L4397) (`ensureChat`)
- **위반 불변식:** [characters-modules.md](../../../../structure/characters-modules.md) 캐릭터 휴지통 계약 (`GridCatalog.svelte:43-45`, `characters.ts:1142` — 휴지통 캐릭터는 복원 전 선택·채팅 진입 불가)
- **원인 및 consumer 흐름:** `GridCatalog.svelte` 휴지통 탭(`selected === 2`)의 각 휴지통 캐릭터 아바타 `<BarIcon>`이 `onClick={() => changeChar(char.chaId)}`에 연결되어 있다. `changeChar`(`characters.ts:1187-1202`)와 `canSelectCharacter`/`selectCharacter`(`selection.svelte.ts:163-177`)는 `isArchivedGroup(character)`만 차단할 뿐 `character.trashTime`을 검사하지 않으므로, 일반 휴지통 캐릭터의 아바타를 클릭하면 복원 없이 캐릭터가 선택되고 채팅이 없을 경우 `ensureChat(chaId)`로 `"Chat 1"`까지 새로 생성된다.
- **검증 근거 (`w2-refuter-1`, `__probe_grid.test.ts` 1/1 통과):** 휴지통 탭에서 일반 휴지통 캐릭터의 `button.ico` 클릭 시 `selection.characterId === "trashed"`로 진입하고 `ensureChat`이 `"Chat 1"`을 생성함을 확인(휴지통 그룹은 `isArchivedGroup`으로 차단됨).
- **영향:** 소프트 삭제된 캐릭터를 복원 절차 없이 활성화하고 새 채팅 레코드까지 생성한다.

---

### `P3` 결함 (27건)

#### Refuter 프로브로 검증·하향된 `P3` 결함 (8건)

- **`W2-D11` (`W2-S3-D5`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w2-refuter-2`) — [v3.svelte.ts:835](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L835), [849-856](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L849-L856), [4496-4512](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4496-L4512), [4568-4606](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4568-L4606) (대조: [4649-4653](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4649-L4653), [4669-4673](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4669-L4673), [5058-5063](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L5058-L5063); 소비자: [Settings.svelte:381](../../../../../src/lib/Setting/Settings.svelte#L381), [DefaultChatScreen.svelte:3139](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L3139), [Sidebar.svelte:544](../../../../../src/lib/SideBars/Sidebar.svelte#L544))
  - **내용:** `registerSetting`/`registerButton`의 `makeMenuUnloadCallback`(`:849-856`)이 `setChatPanel`·`registerMCP`·`addPluginChannelListener`와 달리 객체 동일성을 확인하지 않고 `item.id === menuId`만으로 배열에서 제거한다.
  - **프로브 (`w2-refuter-2`, `w2RefuteV3Probe.test.ts` 통과) 및 하향 사유:** `runInstanceUnloadCallbacks(recA)` 직접 호출 시 동일 `id`를 대체 등록한 플러그인 B의 설정·버튼이 삭제됨을 확인했으나, 현재 프로덕션에서는 `unloadV3Plugin`(`:903`)이 직렬화된 전체 재로드 `loadV3Plugins`(`:5638-5666`, `plugins.svelte.ts:620-643`)에서만 호출되어 모든 메인 인스턴스를 먼저 일괄 해제하고 채팅 인스턴스는 `registerSetting`/`registerButton`에서 즉시 반환하므로 단독 언로드가 도달하지 않는다. 잠재 계약 결함이므로 `P3`로 하향.

- **`W2-D12` (`W2-S3-D7`)** · `P3` · `confirmed` (`w2-refuter-2`) — [factory.ts:199-219](../../../../../src/ts/plugins/apiV3/factory.ts#L199-L219), [363-386](../../../../../src/ts/plugins/apiV3/factory.ts#L363-L386), [635-656](../../../../../src/ts/plugins/apiV3/factory.ts#L635-L656), [767](../../../../../src/ts/plugins/apiV3/factory.ts#L767), [1203](../../../../../src/ts/plugins/apiV3/factory.ts#L1203)
  - **내용:** 게스트(`:199-219`)와 호스트(`:635-656`)의 `collectTransferables` 모두 순환 참조 추적(`WeakSet`)과 `ArrayBuffer` 중복 제거(`Set`)가 없으며, 게스트 `sendRequest`(`:363-386`)는 `serializeArg`/`collectTransferables`/`send`가 동기 예외를 던질 때 `pendingRequests`에서 `reqId`를 정리하지 않는다.
  - **프로브 (`w2-refuter-2`, `w2RefuteFactoryProbe.test.ts` 통과):** 순환 객체가 게스트·호스트 양쪽에서 `RangeError`를 유발하고, 동일 `ArrayBuffer`를 공유하는 두 `Uint8Array` 뷰가 `[buf, buf]` 중복 transferables를 생성해 `structuredClone(msg, { transfer })`에서 `DataCloneError`를 던지며 게스트 `pendingRequests` 항목이 누수됨을 확인.

- **`W2-D13` (`W2-S4-D3`)** · `P3` · `confirmed, narrower` (`w2-refuter-1`) — [server/src/data/chatStore.ts:1936-1938](../../../../../server/src/data/chatStore.ts#L1936-L1938), [4260-4265](../../../../../server/src/data/chatStore.ts#L4260-L4265); 소비자: [server/src/mcp/internal.ts:244](../../../../../server/src/mcp/internal.ts#L244), [264](../../../../../server/src/mcp/internal.ts#L264), [server/src/data/resourceStore.ts:4287](../../../../../server/src/data/resourceStore.ts#L4287), [4321-4324](../../../../../server/src/data/resourceStore.ts#L4321-L4324)
  - **내용:** `readRecentMessages`(유일 소비자: `internal.ts:244,264`의 `risu-get-chat-history`)가 `selectChatRevision` 반환 행의 `trashedAt`을 무시하고 `Pick<ChatRow, "seq">`로 캐스팅해 휴지통 채팅 메시지를 그대로 반환한다(`D7` 위반).
  - **프로브 (`w2-refuter-1`, `__probe_mcp_trash.test.ts` 1/1 통과) 및 좁혀진 범위:** 타 캐릭터 대상 `risu-get-chat-history`에서 동기화 전/동시 휴지통 이동된 채팅 `o2`의 행이 반환됨을 확인했다. 단, 잡 자신의 채팅이 실행 중 동시 휴지통 이동된다는 하위 주장은 `changeChatTrash`(`resourceStore.ts:4287`, `app.ts:1309`)가 `chatHeld` 채팅을 `{ error: "generating" }`으로 거절하므로 **반박됨**.

- **`W2-D14` (`W2-S5-D2`)** · `P3` · `confirmed` (`w2-refuter-2`) — [shared/cbs/evaluator.ts:784](../../../../../shared/cbs/evaluator.ts#L784), [804](../../../../../shared/cbs/evaluator.ts#L804), [867](../../../../../shared/cbs/evaluator.ts#L867), [877](../../../../../shared/cbs/evaluator.ts#L877), [888](../../../../../shared/cbs/evaluator.ts#L888), [902](../../../../../shared/cbs/evaluator.ts#L902), [912](../../../../../shared/cbs/evaluator.ts#L912), [928](../../../../../shared/cbs/evaluator.ts#L928), [997](../../../../../shared/cbs/evaluator.ts#L997), [1053](../../../../../shared/cbs/evaluator.ts#L1053) (한도: [shared/cbs/limits.ts:20](../../../../../shared/cbs/limits.ts#L20), [parser.svelte.ts:2012](../../../../../src/ts/parser/parser.svelte.ts#L2012), [server/src/jobs/cbsHost.ts:57-75](../../../../../server/src/jobs/cbsHost.ts#L57-L75))
  - **내용:** CBS 평가기가 `stackType = new Uint8Array(512)`를 경계 검사 없이 `nested.length`로 인덱싱해 깊이 512 이상에서 쓰기가 무음 폐기되고 읽기가 `undefined`가 된다. 기본 작업량·시간 한도(`DEFAULT_CBS_MAX_WORK = 10_000_000`, `CLIENT_CBS_LIMITS`, `serverCbsLimits`)와 재귀 `call::` 깊이 한도(`callStack > 20`)는 이를 차단하지 못한다.
  - **프로브 (`w2-refuter-2`, `w2RefuteCbsProbe.test.ts` 통과):** `DEFAULT_CBS_MAX_WORK`와 실제 클라이언트 `risuChatParser`(`CLIENT_CBS_LIMITS`) 양쪽에서 508개 `{{`는 정상 동작하지만 509개 `{{` + `{{#if 0}}hidden{{/if}}{{user}}`부터 `{{/if}}`가 인덱스 512로 오버플로되어 닫히지 않고 `pureModeNest`가 오염되어 `"hidden"`이 유출되고 `{{user}}`가 `<user}}`로 깨짐을 확인(515개 `{{`에서는 510개 이후 프레임이 리터럴 `<`로 손상).

- **`W2-D15` (`W2-S5-D3`)** · `P3` · `confirmed` (`w2-refuter-2`) — [shared/cbs/calc.ts:61](../../../../../shared/cbs/calc.ts#L61) (`toRPN`), [89](../../../../../shared/cbs/calc.ts#L89) (`calculateRPN`), [154-158](../../../../../shared/cbs/calc.ts#L154-L158); 소비자: [shared/cbs/evaluator.ts:194](../../../../../shared/cbs/evaluator.ts#L194), [shared/cbs/registry.ts:813](../../../../../shared/cbs/registry.ts#L813), [parser.svelte.ts:2031](../../../../../src/ts/parser/parser.svelte.ts#L2031), [2101](../../../../../src/ts/parser/parser.svelte.ts#L2101)
  - **내용:** `toRPN`과 `calculateRPN` 모두 숫자 피연산자 판별에 `if (parseFloat(token) || token === "0")`을 사용해, 정확히 `"0"`이 아닌 0 값 토큰(`0.0`, `-0`, `00`, `0.00`, `.0`, `0e5`)이 falsy로 탈락하고 이항 연산에서 `undefined`를 팝해 `NaN`이나 잘못된 비교 결과를 낸다(`$var` 직접 참조는 `:154-158`에서 `parseFloat(v).toString()`으로 정규화되나 리터럴·`{{getvar::...}}` 보간은 그대로 탈락).
  - **프로브 (`w2-refuter-2`, `w2RefuteCbsProbe.test.ts` 통과):** `calcString`, `{{? ...}}`, `{{calc::...}}`, `{{calc::{{getvar::z}} + 1}}` 및 실제 `risuChatParser`에서 `"1 + 0.0"`, `"1 + -0"`, `"00 + 5"`, `"5 * 0.0"`, `".0 + 1"`, `"0e5 + 1"`이 `NaN`을, `"0.0 == 0"`이 `0`을 반환함을 검증.

- **`W2-D16` (`W2-S5-D4`)** · `P3` · `confirmed` (`w2-refuter-1`) — [shared/cbs/registry.ts:2348-2358](../../../../../shared/cbs/registry.ts#L2348-L2358); 소비자: [parser.svelte.ts:120](../../../../../src/ts/parser/parser.svelte.ts#L120), [353-358](../../../../../src/ts/parser/parser.svelte.ts#L353-L358), [541-555](../../../../../src/ts/parser/parser.svelte.ts#L541-L555)
  - **내용:** 2인자 `{{codeblock::lang::code}}`가 `<pre-hljs-placeholder lang="...">`에 넣기 전에 `"`, `'`, `<`, `>`를 HTML 엔티티로 선이스케이프하는 반면(펜스 코드 블록 `:120` 및 1인자 `{{codeblock::...}}` `:2358`과 불일치), `renderHighlightableMarkdown`(`:358,541-555`)은 언이스케이프 없이 `code`를 그대로 `md.utils.escapeHtml`(`none`/`risuerror`) 또는 `hljs.highlight`에 전달해 이중 이스케이프가 발생한다.
  - **프로브 (`w2-refuter-1`, `__probe_codeblock.test.ts` 1/1 통과):** 실제 `risuChatParser` + `ParseMarkdown`으로 `js`, `none`, `risuerror` 언어 모두 DOM `textContent`에 리터럴 `&lt;`, `&gt;`, `&quot;`, `&amp;`가 노출됨을 확인(대조군 펜스 `js` 및 1인자 `{{codeblock::...}}`는 단일 이스케이프 유지).

- **`W2-D17` (`W2-S6-D1`)** · `P3` · `confirmed` (`w2-refuter-2`) — [shared/logRedaction.ts:5-36](../../../../../shared/logRedaction.ts#L5-L36), [consoleOutput.ts:44-53](../../../../../src/ts/diagnostics/consoleOutput.ts#L44-L53), [162-169](../../../../../src/ts/diagnostics/consoleOutput.ts#L162-L169), [183-189](../../../../../src/ts/diagnostics/consoleOutput.ts#L183-L189); 생산자/소비자: [eventFeed.ts:740](../../../../../src/ts/network/eventFeed.ts#L740), [generationJobs.ts:1085](../../../../../src/ts/network/generationJobs.ts#L1085), [1089](../../../../../src/ts/network/generationJobs.ts#L1089), [serverAuth.ts:236](../../../../../src/ts/storage/serverAuth.ts#L236), [globalApi.svelte.ts:71-78](../../../../../src/ts/globalApi.svelte.ts#L71-L78), [1075](../../../../../src/ts/globalApi.svelte.ts#L1075), [browserLog.ts:188-230](../../../../../src/ts/diagnostics/browserLog.ts#L188-L230)
  - **내용:** `SECRET_HEADERS`에 `"risu-auth"`가 빠져 있고, `SECRET_QUERY_FIELDS` 및 `SECRET_PATTERNS`에 `"risu-auth"`·`"ticket"`·쿼리 `"x-goog-api-key"`가 빠져 있다. 또한 `consoleOutput.ts:162-169,183-189`는 일반 객체 키만 마스킹하고 `Map` 항목(`authorization`, `api_key` 포함)은 전혀 마스킹하지 않아 `S4`("Never print credentials") 방어 심화에 공백이 생긴다.
  - **프로브 (`w2-refuter-2`, `w2RefuteLogRedactionProbe.test.ts` 통과):** `redactUrlCredentials`, `redactHeaderText`, `maskSecrets`, `formatArgs`, `logText`, `addFetchLog` → `writeFetchLog`, `recordBrowserLog` → `readBrowserLog` 전 경로에서 5분 유효 ES256 `risu-auth` JWT, 1회용 인수 `ticket`, 쿼리 `x-goog-api-key`, `Map` 비밀 값이 마스킹 없이 기록됨을 확인.

- **`W2-D18` (`W2-S6-D4`)** · `P3` · `confirmed` (`w2-refuter-1`) — [storedTranslation.svelte.ts:468-474](../../../../../src/ts/translator/storedTranslation.svelte.ts#L468-L474), [530-533](../../../../../src/ts/translator/storedTranslation.svelte.ts#L530-L533), [609-625](../../../../../src/ts/translator/storedTranslation.svelte.ts#L609-L625); 서버: [server/src/translation/runner.ts:374](../../../../../server/src/translation/runner.ts#L374), [581](../../../../../server/src/translation/runner.ts#L581), [745-754](../../../../../server/src/translation/runner.ts#L745-L754)
  - **내용:** 비강제 요청이 `409 staleEditedTranslation`을 받았을 때 `:621`의 확인 대화상자 후 `:623`이 `runRequest(ref, messageId, true, null, attempt)`를 재귀 호출하면서 `:469`에서 현재 `heldMessage`의 `handEdit`을 새로 캡처한다. 대화상자 대기 중 도착한 동시 수동 편집 `E2`(또는 로컬 미동기 상태)가 새 `handEdit`으로 잡혀 `:530-533`의 `!isEqual(saved.translation, handEdit)` 보호 가드를 통과하고, 서버 `runner.ts:745-754`는 `force: true`일 때 편집 보호를 생략해 `E2`를 덮어쓴다.
  - **프로브 (`w2-refuter-1`, `__probe_stored_translation.test.ts` 2/2 통과):** 일반 확인 경로는 동시 편집 `E2`를 `translationEditPreserved`(fetch 0회)로 보호한 반면, `409` 폴백 확인 경로는 `E2` 도착 후에도 `:530`을 통과(알림 0회)해 `force: true`를 전송함을 검증.

#### Skeptic 소스·소비자 검증 `P3` 결함 (19건)

##### `W2-S1` (6건)

- **`W2-D19` (`W2-S1-D5`)** · `P3` · `confirmed` (`w2-skeptic`) — [AlertComp.svelte:1180](../../../../../src/lib/Others/AlertComp.svelte#L1180), [1187](../../../../../src/lib/Others/AlertComp.svelte#L1187), [1198-1226](../../../../../src/lib/Others/AlertComp.svelte#L1198-L1226)
  - 브랜치 모달 닫기 버튼 래퍼가 `z-50` 대신 오타 `class="x-50 right-2 top-2 absolute"`를 사용해 `z-index: auto`로 남으며, 형제인 `z-30` 호버 툴팁(`:1180`)과 뒤따라 렌더되는 `z-20` 노드(`:1203`) 뒤에 가려져 우상단 포인터 닫기를 방해한다.
- **`W2-D20` (`W2-S1-D6`)** · `P3` · `confirmed` (`w2-skeptic`) — [ChatCheckpointsDialog.svelte:189-195](../../../../../src/lib/Others/ChatCheckpointsDialog.svelte#L189-L195) (소비자: [SideChatList.svelte:238-243](../../../../../src/lib/SideBars/SideChatList.svelte#L238-L243), [chatCheckpoints.svelte.ts:248-262](../../../../../src/ts/checkpoints/chatCheckpoints.svelte.ts#L248-L262), [chatStore.svelte.ts:4215-4217](../../../../../src/ts/storage/chatStore.svelte.ts#L4215-L4217))
  - 사이드바에서 아직 로드되지 않은 활성 채팅의 체크포인트 다이얼로그를 열어 `heldChatRevision(ref) === null` 상태에서 Load를 누른 뒤, 확인 다이얼로그 대기 중 백그라운드 로드·피드로 리비전 `R2`가 설치되면 `:192`의 `revisionBefore !== null` 조건이 `false`가 되어 `loadChangedConfirm` 경고 없이 `chatBaseRevision = R2`로 덮어쓴다(`D4`).
- **`W2-D21` (`W2-S1-D7`)** · `P3` · `confirmed` (`w2-skeptic`) — [HypaV3Modal.svelte:170-184](../../../../../src/lib/Others/HypaV3Modal.svelte#L170-L184), [303-312](../../../../../src/lib/Others/HypaV3Modal.svelte#L303-L312), [505-525](../../../../../src/lib/Others/HypaV3Modal.svelte#L505-L525), [575-592](../../../../../src/lib/Others/HypaV3Modal.svelte#L575-L592), [657-670](../../../../../src/lib/Others/HypaV3Modal.svelte#L657-L670) (소비자: [App.svelte:439-448](../../../../../src/App.svelte#L439-L448))
  - `App.svelte:439-448`이 선택 채팅별 `{#key}` 없이 `HypaV3Modal`을 유지하는데, 채팅 전환 시 `$effect.pre`(`:170-184`)가 `selectedSummaries`와 TagManager만 닫고 진행 중 `bulkResummaryRequest`를 중단하지 않아 Chat A의 일괄 재요약 결과·실패 알림이 Chat B 위에 표시된다(`resolveBulkTargets` `:507-509`가 `chatKey`를 검사하므로 타 채팅 쓰기는 차단됨).
- **`W2-D22` (`W2-S1-D8`)** · `P3` · `confirmed` (`w2-skeptic`) — [PromptDiffModal.svelte:1275-1293](../../../../../src/lib/Others/PromptDiffModal.svelte#L1275-L1293)
  - Diff/Format/View 툴바 라디오 컨트롤이 `<input class="hidden" type="radio" ...>`(`display: none`)를 사용해 키보드 Tab 포커스 순서에서 완전히 제외된다(`found-issues.md`의 `CheckInput.svelte` 항목과 별개).
- **`W2-D23` (`W2-S1-D9`)** · `P3` · `confirmed` (`w2-skeptic`) — [PromptDiffModal.svelte:24-27](../../../../../src/lib/Others/PromptDiffModal.svelte#L24-L27), [256](../../../../../src/lib/Others/PromptDiffModal.svelte#L256), [485-500](../../../../../src/lib/Others/PromptDiffModal.svelte#L485-L500), [565](../../../../../src/lib/Others/PromptDiffModal.svelte#L565)
  - `void recomputeDiff(firstCards, secondCards)`(`:256`)와 내부 동적 청크 `import("diff")`(`:26`)에 예외 처리가 없어 청크 로드 실패 시 미처리 프로미스 거부가 전역 핸들러로 전파되며, `diffModulePromise ??= import("diff")`가 실패한 프로미스를 모달 수명 내내 캐시해 재시도도 막는다.
- **`W2-D24` (`W2-S1-D10`)** · `P3` · `confirmed` (`w2-skeptic`) — [ChatList.svelte:17-23](../../../../../src/lib/Others/ChatList.svelte#L17-L23), [39-60](../../../../../src/lib/Others/ChatList.svelte#L39-L60), [82](../../../../../src/lib/Others/ChatList.svelte#L82) (대조: [95](../../../../../src/lib/Others/ChatList.svelte#L95))
  - 편집 모드 `<TextInput>`이 포함된 `{#each chats as chat}`에 키 `(chat.id)`가 빠져 목록 재정렬·삭제 시 DOM 입력 노드와 포커스가 다른 행으로 전이될 수 있으며(`ui-theming.md` Invariants), `:55`·`:82`는 `:95`와 달리 `currentCharacter` null 가드 없이 `currentCharacter.chaId`를 역참조한다.

##### `W2-S2` (4건)

- **`W2-D25` (`W2-S2-D1`)** · `P3` · `confirmed` (`w2-skeptic`) — [characterCards.ts:181-191](../../../../../src/ts/characterCards.ts#L181-L191), [207-228](../../../../../src/ts/characterCards.ts#L207-L228), [294](../../../../../src/ts/characterCards.ts#L294), [316-318](../../../../../src/ts/characterCards.ts#L316-L318), [367-369](../../../../../src/ts/characterCards.ts#L367-L369)
  - `importDroppedFile`(`:208`)은 `.risup`/`.risum` 판별에만 `toLowerCase()`를 쓰고 원본 대소문자 `file.name`을 `importCharacterProcess`에 넘기며, `importCharacterProcess`가 대소문자 구분 `endsWith("json" | "charx" | "jpg" | "jpeg" | "png")`로 분기한다. `Card.PNG`, `Card.CHARX`, `Card.JSON` 등 대문자 확장자 파일이 `language.errors.noData`로 거절되며 비-JSON 대문자 파일은 실패 전 `incrementStatic("imports")`까지 증가시킨다.
- **`W2-D26` (`W2-S2-D2`)** · `P3` · `confirmed` (`w2-skeptic`) — [characterCards.ts:1319-1331](../../../../../src/ts/characterCards.ts#L1319-L1331)
  - V3 `data.assets`의 `uri.startsWith("data:")` 분기가 쉼표 존재를 확인하지 않고 `const b64 = uri.split(",")[1]; if (b64.length < ...)`를 실행해, 쉼표 없는 비정형 `data:` URI(예: `"data:image/png;base64"`)에서 미처리 `TypeError`로 카드 임포트 전체가 중단된다(선행 저장된 에셋은 남음; 기타 미인식 URI는 `:1330`에서 안전 건너뜀).
- **`W2-D27` (`W2-S2-D3`)** · `P3` · `confirmed` (`w2-skeptic`) — [characterCards.ts:1218](../../../../../src/ts/characterCards.ts#L1218), [1317-1318](../../../../../src/ts/characterCards.ts#L1317-L1318), [1356-1374](../../../../../src/ts/characterCards.ts#L1356-L1374), [1934](../../../../../src/ts/characterCards.ts#L1934), [2191-2212](../../../../../src/ts/characterCards.ts#L2191-L2212); 소비자: [shared/characters.ts:140](../../../../../shared/characters.ts#L140), [util.ts:636-643](../../../../../src/ts/util.ts#L636-L643)
  - 초상화(`img`) 없는 V3 `.json` 카드 임포트(`im === undefined`)에서 `icon`/`main` 항목보다 먼저 `uri: "ccdefault:"` 에셋이 나오면 `imgp = undefined`가 `emotions`/`extAssets`/`ccAssets`에 그대로 저장된다. 이후 V3 내보내기(`exportCharacterCard` `:1934`)가 `isKnownUri(undefined)`(`util.ts:636`)에서 `uri.startsWith` `TypeError`로 크래시한다.
- **`W2-D28` (`W2-S2-D4`)** · `P3` · `confirmed` (`w2-skeptic`) — [characterCards.ts:2472-2486](../../../../../src/ts/characterCards.ts#L2472-L2486) (대조: [524](../../../../../src/ts/characterCards.ts#L524), [1223](../../../../../src/ts/characterCards.ts#L1223))
  - `downloadRisuHub` 레거시 JSON 분기가 `data.data.extensions ??= {}` 가드 없이 `data.data.extensions.risuRealmImportId = id`(`:2476`)를 대입해 `extensions`가 생략된 카드에서 `TypeError`를 일으키고 일반 `"Error while importing"`으로 실패한다.

##### `W2-S3` (1건)

- **`W2-D29` (`W2-S3-D6`)** · `P3` · `confirmed` (`w2-skeptic`) — [v3.svelte.ts:4243-4260](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4243-L4260) (대조: [4204](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4204), [4410](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4410), [4996](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L4996); 소비자: [chatStore.svelte.ts:9818-9843](../../../../../src/ts/storage/chatStore.svelte.ts#L9818-L9843))
  - `parseRisuChat`이 형제 API(`getChatFromIndex`, `getCurrentLorebookEntries`, `sendChat`)와 달리 `pinChat(ref)` 없이 `await ensureChatLoaded(ref)`를 호출한다(`D1` 위반). `readFullChat`이 `finally`(`:9841`)에서 내부 핀을 해제하고 반환하므로, 직후 동시 LRU 축출이 겹치면 `:4252,4257`에서 `"No active chat found"` 등 간헐 오류가 발생할 수 있다.

##### `W2-S4` (4건)

- **`W2-D30` (`W2-S4-D2`)** · `P3` · `confirmed` (`w2-skeptic`) — [src/ts/process/mcp/risuaccess/host.ts:165](../../../../../src/ts/process/mcp/risuaccess/host.ts#L165), [server/src/mcp/internal.ts:373](../../../../../server/src/mcp/internal.ts#L373) (소비자: [en.ts:4723](../../../../../src/lang/en.ts#L4723), [server/src/llm/messages.ts:49](../../../../../server/src/llm/messages.ts#L49); 대조: [filesystemclient.ts:69](../../../../../src/ts/process/mcp/filesystemclient.ts#L69))
  - 두 RisuAccess 동의 프롬프트 모두 `filesystemclient.ts:69`의 콜백 치환(`() => action`)과 달리 `mcpAccessPrompt.replace("{{tool}}", tool).replace("{{action}}", action)`에 문자열을 직접 넘겨, 캐릭터·모듈·에셋 이름에 `$&`, `$'`, `` $` ``, `$$`가 포함되면 동의 안내 문구가 왜곡된다.
- **`W2-D31` (`W2-S4-D4`)** · `P3` · `confirmed` (`w2-skeptic`) — [mcplib.ts:900-913](../../../../../src/ts/process/mcp/mcplib.ts#L900-L913) (대조: [mcplib.ts:774](../../../../../src/ts/process/mcp/mcplib.ts#L774), [server/src/mcp/client.ts:877](../../../../../server/src/mcp/client.ts#L877))
  - 탭 OAuth 전체 로그인(`runOAuthLogin`)이 HTTP 200 응답에서 `typeof tokenData?.access_token === "string" && tokenData.access_token !== ""`를 검증하지 않아(`mcplib.ts:774` 리프레시 및 서버 `client.ts:877`과 불일치), 누락·빈·비문자열 `access_token`을 받아도 `refresh_token`을 저장하고 `this.accessToken`에 잘못된 값을 대입한 뒤 후속 `initialize`에서 모호한 인증 실패나 `Bearer undefined` 헤더를 유발한다.
- **`W2-D32` (`W2-S4-E1`)** · `P3` (`Med` 비효율에서 결함으로 재분류) · `confirmed` (`w2-skeptic`) — [mcplib.ts:482-500](../../../../../src/ts/process/mcp/mcplib.ts#L482-L500), [736-742](../../../../../src/ts/process/mcp/mcplib.ts#L736-L742) (대조: [server/src/mcp/client.ts:487-488](../../../../../server/src/mcp/client.ts#L487-L488))
  - 탭 `MCPClient`가 `Invalid Content-Type` 응답(`:482-500`)과 `readStatus` 불일치 OAuth 응답(`:740`)에서 `:736`이나 서버 `client.ts:488`처럼 `response.body?.cancel()`을 호출하지 않고 즉시 반환해, 오류 응답 스트림과 브라우저 오리진 연결 슬롯이 GC 전까지 점유된다.
- **`W2-D33` (`W2-S4-E2`)** · `P3` (`Med` 비효율에서 결함으로 재분류) · `confirmed` (`w2-skeptic`) — [filesystemclient.ts:590-593](../../../../../src/ts/process/mcp/filesystemclient.ts#L590-L593), [817-821](../../../../../src/ts/process/mcp/filesystemclient.ts#L817-L821)
  - `FileSystemClient.writeFile`과 `copyFileUnconfirmed`가 `writable.write(...)`/`writable.close()` 예외 시 `catch`에서 `writable.abort()`를 호출하지 않아, 쓰기 실패 후 스왑 파일과 File System Access 쓰기 잠금이 GC·페이지 언로드 전까지 해제되지 않는다.

##### `W2-S6` (3건)

- **`W2-D34` (`W2-S6-D2`)** · `P3` · `confirmed` (`w2-skeptic`) — [translator.ts:125](../../../../../src/ts/translator/translator.ts#L125), [231-236](../../../../../src/ts/translator/translator.ts#L231-L236), [553-568](../../../../../src/ts/translator/translator.ts#L553-L568)
  - 동시 진입한 DeepLX 번역(`!provider.noWaitForTranslate`) 10건이 `waitTrans`를 `t+30 s`까지 예약한 뒤 채팅 전환 등으로 함께 abort되면, `onAbort`가 등록 순서대로 깨어나므로 1~9번 대기자는 `waitTrans === slot + 3000` 조건(`:562`)이 거짓이 되어 슬롯을 환불하지 못하고 마지막 대기자만 3초를 환불해 24초의 유령 대기가 누적 남는다.
- **`W2-D35` (`W2-S6-D5`)** · `P3` · `confirmed` (`w2-skeptic`) — [browserLog.ts:132-150](../../../../../src/ts/diagnostics/browserLog.ts#L132-L150), [170-182](../../../../../src/ts/diagnostics/browserLog.ts#L170-L182), [188-206](../../../../../src/ts/diagnostics/browserLog.ts#L188-L206)
  - 브라우저 로그 활성화(`wrapper1`) 후 외부 스크립트가 `console.log`를 감싼 상태(`outer -> wrapper1`)에서 로그를 끄면 `:175`가 `wrapper1`을 체인에 남긴 채 `wrapped.clear()`를 실행한다. 다시 활성화하면 `wrapped.has("log")`가 거짓이어서 `wrapper2`가 추가(`wrapper2 -> outer -> wrapper1`)되고, `capturing === true`가 되면서 `wrapper1`과 `wrapper2`가 각각 `recordBrowserLog`를 호출해 모든 콘솔 출력이 2회 이상 중복 기록된다.
- **`W2-D36` (`W2-S6-D6`)** · `P3` · `confirmed` (`w2-skeptic`) — [translator.ts:385](../../../../../src/ts/translator/translator.ts#L385), [413](../../../../../src/ts/translator/translator.ts#L413), [546-549](../../../../../src/ts/translator/translator.ts#L546-L549), [587-591](../../../../../src/ts/translator/translator.ts#L587-L591) (생산자: [auxFetch.ts:234](../../../../../src/ts/network/auxFetch.ts#L234))
  - (1) DeepL/DeepLX 실패 시 `"ERR::DeepL(X) API Error" + (await f.data)`가 `auxFetchJson`이 파싱한 JSON 오류 객체를 `"[object Object]"`로 문자열화한다. (2) HTTP 200 응답에서 `f.data.translations[0].text`(DeepL)와 `f.data.data`(DeepLX)의 형태를 검증하지 않아 예상 외 페이로드에서 `TypeError`가 발생한다(DeepLX `undefined` 반환 시 `translator.ts:385` `result.startsWith("ERR::")`에서 `TypeError`).

##### `W2-S7` (1건)

- **`W2-D37` (`W2-S7-D2`)** · `P3` · `confirmed` (`w2-skeptic`) — [modules.ts:243-257](../../../../../src/ts/process/modules.ts#L243-L257), [277-288](../../../../../src/ts/process/modules.ts#L277-L288) (소비자: [characterCards.ts:223](../../../../../src/ts/characterCards.ts#L223), [520-523](../../../../../src/ts/characterCards.ts#L520-L523), [2546](../../../../../src/ts/characterCards.ts#L2546); [server/src/routes/importCharx.ts:211](../../../../../server/src/routes/importCharx.ts#L211), [286](../../../../../server/src/routes/importCharx.ts#L286); 대조: [modules.ts:641](../../../../../src/ts/process/modules.ts#L641))
  - `readModule`의 에셋 루프(`:277-288`)가 `buf` 경계 검사 없이 `readByte()`/`readLength()`/`readData(len)`를 호출한다(`readData`는 `pos += len`을 버퍼 끝 너머로 진행시키고 다음 `readByte()`에서 예외 발생). 끝 `0` 마커 전에 잘리거나 `len`이 남은 바이트를 초과한 CharX 내장 `module.risum` 임포트 시 `language.errors.noData` 알림 및 `undefined` 반환 계약 대신 미처리 `RangeError [ERR_OUT_OF_RANGE]`가 `importCharxCard` → `importDroppedFile`/`importRealmChar`로 전파된다.

---

## 확정 비효율 (5건: `High` 1건, `Med` 4건)

### `High` 비효율 (1건)

#### `W2-E1` (`W2-S1-E1`) · `High` · `confirmed` (`w2-refuter-1`) — `HypaV3Modal` 요약 편집 시 매 키 입력마다 전체 `hypaV3Data`를 7회 직렬화·4회 파싱하고 전체 메타 쓰기를 발행함

- **위치:**
  - [HypaV3Modal.svelte:170-184](../../../../../src/lib/Others/HypaV3Modal.svelte#L170-L184) (`$effect.pre`), [185-208](../../../../../src/lib/Others/HypaV3Modal.svelte#L185-L208) (`$effect`), [modal-summary-item.svelte:540-549](../../../../../src/lib/Others/HypaV3Modal/modal-summary-item.svelte#L540-L549)
  - 소비자: [chatStore.svelte.ts:1254-1256](../../../../../src/ts/storage/chatStore.svelte.ts#L1254-L1256) (`clone`), [2169-2180](../../../../../src/ts/storage/chatStore.svelte.ts#L2169-L2180) (`fieldsBefore`), [5426-5475](../../../../../src/ts/storage/chatStore.svelte.ts#L5426-L5475) (`setChatMeta`)
- **원인 및 consumer 흐름:** `modal-summary-item.svelte:540-549`는 스로틀링되는 `TextAreaInput`이 아니라 원시 `<textarea bind:value={summary.text}>`이므로 **모든 키 입력마다 동기 `input` 이벤트로 `hypaV3Data.summaries[i].text`를 변경**한다. 매 키 입력마다 (1) `HypaV3Modal.svelte:186` `$effect`의 `$state.snapshot(hypaV3Data)` + `JSON.stringify` + `:206` `JSON.parse(text)`, (2) `setChatMeta`(`chatStore.svelte.ts:5426,5429,5473,5475`)의 동등성 비교 `JSON.stringify` 2회 + `clone()`·`fieldsBefore`의 `JSON.parse(JSON.stringify(...))` 3회, (3) `$effect.pre`(`:172`)의 `$state.snapshot(chatHypaV3Data)` + `JSON.stringify`(`:177`의 `JSON.parse`는 `:205`가 `syncedHypaV3Text`를 먼저 갱신해 생략)가 동기 실행되며 전체 `hypaV3Data` 메타 op가 키 입력마다 큐잉된다.
- **검증 근거 (`w2-refuter-1`, `__probe_hypa.test.ts` 1/1 통과):** 마운트된 `HypaV3Modal` 요약 편집 프로브에서 1번째·2번째 키 입력 모두 정확히 **`JSON.stringify` 7회 + `JSON.parse` 4회 + `$state.snapshot` 2회**가 전체 `hypaV3Data`에 대해 동기 실행됨을 실측.
- **영향:** 요약이 수십~수백 개 누적된 긴 채팅에서 요약 텍스트를 편집할 때 매 키 입력마다 전체 요약 이력이 7회 직렬화·4회 파싱·메타 큐잉되어 심각한 타이핑 지연과 GC/동기화 낭비를 유발한다.

---

### `Med` 비효율 (4건)

- **`W2-E2` (`W2-S2-E1`)** · `Med` · `confirmed` (`w2-skeptic`) — [backuplocal.ts:119-128](../../../../../src/ts/drive/backuplocal.ts#L119-L128), [154-166](../../../../../src/ts/drive/backuplocal.ts#L154-L166) (서버 한도: [server/src/routes/backups.ts:50](../../../../../server/src/routes/backups.ts#L50), [449](../../../../../server/src/routes/backups.ts#L449))
  - **원인 및 영향:** `downloadArchive`가 아카이브 선두 `manifest.json`(최대 `MAX_MANIFEST_BYTES = 16 MiB`)이 완성될 때까지 수신 청크마다 `new Uint8Array(read.head.length + value.length)`를 새로 할당하고 누적 프리픽스 전체를 복사한다($O(N^2)$ 총 복사량 — 예: 16 MiB 매니페스트를 64 KiB 청크로 받으면 ~2 GiB 복사 및 매 청크 `tryReadManifest` 재검사). 청크 배열 축적 후 헤더 길이에 도달할 때 1회 병합으로 $O(N)$ 축소 가능.

- **`W2-E3` (`W2-S3-E1`)** · `Med` · `confirmed` (`w2-skeptic`) — [factory.ts:149-153](../../../../../src/ts/plugins/apiV3/factory.ts#L149-L153), [735-753](../../../../../src/ts/plugins/apiV3/factory.ts#L735-L753) (소비자: [pluginHooks.ts:84](../../../../../src/ts/plugins/pluginHooks.ts#L84))
  - **원인 및 영향:** 호스트 콜백(`deserializeArgs`, `:735-753`)과 게스트 요청(`serializeArg`, `:149-153`)이 `AbortSignal` 포워딩용으로 등록하는 `{ once: true }` `"abort"` 리스너를 호출·콜백 정상 완료 시나 `SandboxHost.terminate()` 시 제거하지 않는다. 중단되지 않는 장기 수명/공유 `AbortSignal`에 대해 호스트 측 클로저가 `this`(전체 `SandboxHost`·`iframe`·`instanceRegistry`)를 신호 수명 끝까지 붙잡아 메모리와 리스너를 누수시킨다.

- **`W2-E4` (`W2-S3-E2`)** · `Med` · `confirmed` (`w2-skeptic`) — [detachedChatCache.ts:231-273](../../../../../src/ts/plugins/apiV3/detachedChatCache.ts#L231-L273) (소비자: [structuredMemory.svelte.ts:1938-1943](../../../../../src/ts/process/structuredMemory.svelte.ts#L1938-L1943), [v3.svelte.ts:1842-1846](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L1842-L1846), [2150](../../../../../src/ts/plugins/apiV3/v3.svelte.ts#L2150); 한도: [shared/structuredMemory.ts:2256](../../../../../shared/structuredMemory.ts#L2256))
  - **원인 및 영향:** `cachedDetachedChatsForRead`가 프로젝션 리비전이 변한 Structured Memory 채팅들을 단일 `MEMORY_REFRESH_DEADLINE_MS` 데드라인 안에서 `for` 루프 내부 `await readStructuredMemoryProjection(ref, signal)`(`:250`, 건당 1 HTTP GET)으로 1건씩 순차 조회한다(동일 파일군의 `withHeldChatPage` `:1842-1846`은 `PAGE_LOAD_CONCURRENCY = 4` 병렬화). 갱신된 채팅이 많으면 중간에 데드라인이 만료되어 잔여 캐시 히트가 폐기되고 전체 분리 채팅 재읽기로 폴백된다.

- **`W2-E5` (`W2-S5-E1`)** · `Med` · `confirmed` (`w2-skeptic`) — [partialEdit.ts:608-699](../../../../../src/ts/parser/partialEdit.ts#L608-L699) (소비자: [PartialEditController.svelte:328](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L328), [330](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L330))
  - **원인 및 영향:** 2단계 앵커 매칭이 `headPositions`와 `tailPositions`를 각각 500개로만 제한하고 중첩 루프에서 모든 유효 쌍(최악 250,000쌍)마다 `stripInlineMarkup(mdMiddle)` + `buildBigramProfile(mdClean)` + `bigramSimilarity`(+ `computeCbsPrecision`)를 UI 클릭 핸들러에서 동기 실행한다. 반복 패턴이 많은 6 KB 메시지 기준 ~469 ms 메인 스레드 차단이 발생한다.

---

## 반증/기각 및 기등록 제외 항목 요약

### 반증/기각 항목 (`Refuted`, 1건)

추후 감사에서 동일 가설을 중복 추적하지 않도록 반증 근거와 프로브 결과를 기록한다.

1. **`W2-S3-D3`** (제안 `P2` → **`refuted`**, `w2-refuter-2`, Vitest 프로브) — [factory.ts:142-159](../../../../../src/ts/plugins/apiV3/factory.ts#L142-L159), [792-808](../../../../../src/ts/plugins/apiV3/factory.ts#L792-L808)에서 `AbortSignal` / `ABORT_SIGNAL_REF`를 값으로 가진 자체 `"__proto__"` 키가 `out[key] = ...` 대입 시 프로토타입을 덮어쓴다는 주장:
   - **반박 근거:** `Object.entries(arg)`는 자체 열거 가능 문자열 키만 반환하고, 직전의 `out = { ...arg }` 객체 스프레드가 ECMAScript `CopyDataProperties`(`CreateDataPropertyOrThrow`)로 `out`에 **자체 쓰기 가능 데이터 속성 `"__proto__"`**를 먼저 생성한다(원본 디스크립터가 `writable: false`여도 새 데이터 속성은 `writable: true`). 따라서 이어지는 `out[key] = ...` 대입은 기존 자체 데이터 속성을 갱신할 뿐 `Object.prototype.__proto__` 세터를 호출하지 않으며 `Object.getPrototypeOf(out)`도 변경하지 않는다.
   - **프로브 (`w2RefuteFactoryProbe.test.ts` 통과):** `writable: true` 및 `writable: false` 자체 `"__proto__"` 속성에 `AbortSignal`을 담아 실제 게스트 `serializeArg` → `structuredClone` → 호스트 `deserializeArgs`를 통과시킨 결과 양쪽 모두 `Object.getPrototypeOf(...) === Object.prototype`, `Object.hasOwn(..., "__proto__") === true`, `AbortSignal` 데이터 보존을 확인.

---

### 기등록/문서화 제외 항목 (`Already Recorded`)

#### 접수 후보 중 기등록 제외 (1건)

- **`W2-S6-D3`** ([oocSession.svelte.ts:423-454](../../../../../src/ts/ooc/oocSession.svelte.ts#L423-L454)) — `retryOoc`가 `answerQuestion` 진입 직전(`:439`)에 이전 부분 응답을 지우고 `dynamicSlotPreferenceMismatch` 외의 스트림 전 거절(`busy`, `binding`, `saveFailed`, `chatBusy`, `loreOrphans`, `characterVersionGone`, `oocExchangeGone`/`oocAnchorGone`, `previewFailed`, `olderServer`)에서 복원하지 않음:
  - **제외 근거:** [`docs/backlog/found-issues.md`](../../../../backlog/found-issues.md#L468-L476) (_A refused retry can erase a partial answer_, 제안 조치: _"retain the previous partial through admission"_)에 이미 추적 중이다. 해당 항목 작성 당시의 `guard()` 이전 삭제는 이후 `:375-394` 뒤로 이동되었으나, `answerQuestion` 내부 수락(admission) 거절 시 삭제되는 잔여 경로가 동일 백로그 항목의 미해결 부분에 해당한다.

#### 샤드별 사전 제외(백로그·가이드 기등록) 항목

- **`W2-S1`:** `CharacterVersionMergeDialog.svelte:113-119,338` 병합 결과 이름 갱신 타이밍 (`found-issues.md:126`), `AlertComp.svelte:283-286,1077,1086` 브랜치 트리 인사말 빈 미리보기 (`found-issues.md:789`), `CheckInput.svelte` 키보드 포커스 불가 (`found-issues.md:801`).
- **`W2-S2`:** `characters.ts:706-719` Tavern JSONL 말미 개행 실패 (`found-issues.md:115`), `characters.ts:724,872-875` Tavern 임포트 이름 `$` 치환 (`found-issues.md:149`), `characterCards.ts:2045-2050` CharX 비-VITS JSON 에셋 누락 (`found-issues.md:137`), `characterCards.ts:748-753` pending share 주석 (`found-issues.md:160`), `model/credentials.ts:34` 공백 전용 API 키 (`found-issues.md:397`).
- **`W2-S3`:** `plugins.svelte.ts:157-169,204-218` TypeScript 플러그인 업데이트 미컴파일 (`found-issues.md:521`), `plugins.svelte.ts:999-1015`·`v3.svelte.ts:3359` 거절된 플러그인 설치 `applied: true` (`found-issues.md:506`), `v3.svelte.ts:3677-3701` 동의/로드 중 설정 덮어쓰기 (`found-issues.md:494`), `pluginSafeClass.ts:63-65` `SafeLocalStorage.key` 빈 키 `|| null` (`found-issues.md:535`), `v3.svelte.ts:4313-4331` 파서 주석 (`found-issues.md:103`), `risuai.d.ts:1676-1677` `getChats` JSDoc (`found-issues.md:360`).
- **`W2-S4`:** `server/src/lua/bindings.ts:1063` 부팅 후 인레이 리비전 배리어 거부 (`found-issues.md:255`), `mcplib.ts`·`jobTools.ts` 문서화 제한사항 (`mcp.md` Known Hazards).
- **`W2-S5`:** `shared/cbs/registry.ts` `:` 별칭 (`known-issues.md:21-26`), Playground 날짜·주석 예제 (`found-issues.md:78`), `transformClient.ts:126` 에포크 디스크 정리 주석 (`found-issues.md:91`), `transformClient.ts:293-325` 플러그인 컨텍스트 주석 (`found-issues.md:103`), `cbs-rendering/{runtime,display,transforms}.md` 문서화 제한사항.
- **`W2-S6`:** `oocSession.svelte.ts` 재시도 부분 응답 삭제 (`found-issues.md:468`), `diagnostics.md`·`translation.md`·`ooc-session.md`·`network-jobs.md` 문서화 제한사항.
- **`W2-S7`:** `infunctions.ts:15-17` 선택 채팅 CBS 계산(`chat-pipeline.md` 문서화 계약).
