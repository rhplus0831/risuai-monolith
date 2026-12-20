# Wave 1 정적 감사 보고서 — UI·설정·채팅 화면·사이드바·플레이그라운드·메모리 모달 (2026-12-20)

- **기준 커밋:** `66967648e` (`docs(structure): clarify proxy body buffering and Gemini tool follow-up returns`, 브랜치 `dev`)
- **감사 일자:** `2026-12-20`
- **범위:** 4-Wave 28-Shard 전체 코드베이스 정적 감사 중 **Wave 1** — **7개 샤드(`W1-S1`~`W1-S7`), 321개 파일 / 99,143 LOC** (100% 매니페스트 완독)
  - **`W1-S1`** (38파일, 22,093 LOC): App Shell 루트(`src/App.svelte`, `boot.ts`, `main.ts`, `startApp.ts`, `styles.css`, `types.d.ts`, `vite-env.d.ts`), `src/ts/router/*`, `src/ts/toggles/*`, `src/lib/Setting/*` 루트 및 `Wrappers/*`, `src/lang/*` (8개 로케일 전체 키·타입·플레이스홀더 교차 검증)
  - **`W1-S2`** (58파일, 11,485 LOC): `src/ts/setting/*` (22개), `src/lib/Setting/Pages/*` (A–M, 36개)
  - **`W1-S3`** (39파일, 7,757 LOC): `src/lib/Setting/Pages/*` (N–Z 및 Storage·Translation 등 잔여 하위 디렉터리)
  - **`W1-S4`** (32파일, 16,252 LOC): `src/lib/ChatScreens/*` 전체
  - **`W1-S5`** (32파일, 14,344 LOC): `src/lib/SideBars/*` 전체 (`LoreBook/*`, `Scripts/*` 포함)
  - **`W1-S6`** (91파일, 13,239 LOC): `src/lib/UI/*`, `src/lib/Mobile/*`, `src/ts/gui/*`, `src/lib/Playground/*`, `src/lib/Others/HypaV3Modal/*`, `src/lib/Others/RequestLogs/*`
  - **`W1-S7`** (31파일, 13,973 LOC): `src/lib/Others/StructuredMemory/*` 전체
- **감사 렌즈 및 컷오프:** 실재 **결함(`P1` / `P2` / `P3`)** 및 **비효율(`High` / `Med`)**만 채택. `Low` 미세 최적화, Dead code, 단순 스타일·네이밍 지적, [`known-issues.md`](../../../../backlog/known-issues.md)·[`found-issues.md`](../../../../backlog/found-issues.md)·가이드 `Known Hazards` 기등록 항목은 제외.
- **검증 방식:**
  - **Finders (7명, 읽기 전용):** 각 샤드 매니페스트의 모든 파일을 처음부터 끝까지 완독하고 소비자 코드(`file:line`), [`STRUCTURE.md`](../../../../../STRUCTURE.md) 불변식(`D1`~`D7`, `P1`~`P2`, `S1`~`S4`, `U1`~`U5`), 담당 가이드 `Known Hazards`, 백로그를 대조해 63건의 후보를 접수.
  - **Skeptic (`w1-skeptic`, Gemini Neon XHigh):** 7개 샤드의 100% 매니페스트 커버리지(321/321 파일, 99,143 LOC)를 검증하고, 모든 `P1`/`P2`/`High` 및 런타임 도달성·Svelte 5 생명주기가 비자명한 `P3` 후보 23건을 두 Refuter에 분배했으며, 나머지 `P3`/`Med` 40건을 사이트·소비자·가이드 원문 대조로 직접 검증.
  - **Refuters (`w1-refuter-1`·`w1-refuter-2`, Gemini Neon XHigh, 격리 `share` 워크트리):** 배정된 23건 전량에 대해 `V2`/`V3`/`V7` 준수 결정론적 Vitest 프로브 테스트를 작성·실행(총 42개 프로브 단언 통과: `w1-refuter-1` 21/21, `w1-refuter-2` 21/21)한 뒤 임시 프로브 파일을 전부 삭제하고 `git status --short` 클린(`""`) 상태를 확인.
- **등급 및 판정 기준:** [2026-12-19 정적 감사 보고서](../static-audit-2026-12-19.md)의 결함(`P1`/`P2`/`P3`)·비효율(`High`/`Med`)·판정(`confirmed`/`confirmed, narrower`/`refuted`) 기준을 따른다.

---

## 샤드별 커버리지 및 집계 요약

총 **321개 파일(99,143 LOC)**을 완독해 **63건**의 후보(결함 51, 비효율 12)가 접수되었으며, 검증 결과 **58건 확정**(결함 **49건**: `P1` 0, `P2` 12, `P3` 37; 비효율 **9건**: `High` 0, `Med` 9), **5건 기각(`Refuted`)**으로 최종 정리되었다.

### 샤드별 집계

| 샤드     | 담당 영역                                                     | 파일 수 |        LOC | 접수   | 확정   | 기각(`Refuted`) | P1    | P2     | P3     | High  | Med   |
| -------- | ------------------------------------------------------------- | ------: | ---------: | ------ | ------ | --------------- | ----- | ------ | ------ | ----- | ----- |
| `W1-S1`  | App Shell, Router, Toggles, Setting 루트/Wrappers, `src/lang` |      38 |     22,093 | 5      | 5      | 0               | 0     | 1      | 4      | 0     | 0     |
| `W1-S2`  | `src/ts/setting/*`, `Setting/Pages` (A–M)                     |      58 |     11,485 | 5      | 5      | 0               | 0     | 0      | 5      | 0     | 0     |
| `W1-S3`  | `Setting/Pages` (N–Z, Storage, Translation 등)                |      39 |      7,757 | 7      | 6      | 1               | 0     | 0      | 6      | 0     | 0     |
| `W1-S4`  | `src/lib/ChatScreens/*`                                       |      32 |     16,252 | 7      | 6      | 1               | 0     | 2      | 3      | 0     | 1     |
| `W1-S5`  | `src/lib/SideBars/*` (`LoreBook/*`, `Scripts/*` 포함)         |      32 |     14,344 | 20     | 18     | 2               | 0     | 6      | 9      | 0     | 3     |
| `W1-S6`  | `UI/*`, `Mobile/*`, `ts/gui/*`, `Playground/*`, `HypaV3/Logs` |      91 |     13,239 | 10     | 9      | 1               | 0     | 1      | 8      | 0     | 0     |
| `W1-S7`  | `src/lib/Others/StructuredMemory/*`                           |      31 |     13,973 | 9      | 9      | 0               | 0     | 2      | 2      | 0     | 5     |
| **합계** | **Wave 1 전체 (100% 매니페스트 커버)**                        | **321** | **99,143** | **63** | **58** | **5**           | **0** | **12** | **37** | **0** | **9** |

### 검증 주체별 판정 집계

| 검증 주체                         | 대상   | `confirmed` | `confirmed, narrower` | `refuted` | 등급 조정                                                     |
| --------------------------------- | ------ | ----------- | --------------------- | --------- | ------------------------------------------------------------- |
| `w1-refuter-1` (Vitest 프로브)    | 11     | 6           | 4                     | 1         | `W1-S2-D1` (P2→P3), `W1-S4-D1` (P2→P3), `W1-S7-E1` (High→Med) |
| `w1-refuter-2` (Vitest 프로브)    | 12     | 5           | 5                     | 2         | `W1-S5-D1` (P1→P2), `W1-S5-D8` (P2→P3), `W1-S5-D9` (P2→P3)    |
| `w1-skeptic` (소스·소비자·가이드) | 40     | 36          | 2                     | 2         | 없음                                                          |
| **전체 합계**                     | **63** | **47**      | **11**                | **5**     | **6건 하향** (`P1→P2` 1건, `P2→P3` 4건, `High→Med` 1건)       |

---

## 확정 결함 (49건: `P1` 0건, `P2` 12건, `P3` 37건)

### `P1` 결함 (0건)

Wave 1에서는 확정된 `P1` 결함이 없다. 원 제안 `P1`이었던 `W1-S5-D1`(로어북 키 없는 폴더 삭제)은 Vitest 프로브 검증 결과 일반 루트 항목(`folder: undefined`)이 임포트 정규화 `key: ""` 폴더에서는 보호됨이 확인되어 `P2`(`W1-D1`)로 하향되었다.

---

### `P2` 결함 (12건)

#### `W1-D1` (`W1-S5-D1`) · `P2` (P1에서 하향) · `confirmed, narrower` (`w1-refuter-2`) — 키가 비어 있거나 없는 로어북 폴더가 루트 항목을 일괄 삭제·토글·표시함

- **위치:**
  - [LoreBookList.svelte:795-801](../../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L795-L801), [816-821](../../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L816-L821), [981](../../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L981), [1017](../../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L1017), [1053](../../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L1053)
  - [LoreBookData.svelte:285-288](../../../../../src/lib/SideBars/LoreBook/LoreBookData.svelte#L285-L288), [400](../../../../../src/lib/SideBars/LoreBook/LoreBookData.svelte#L400), [425](../../../../../src/lib/SideBars/LoreBook/LoreBookData.svelte#L425)
  - 소비자/생산자: [lorebookImport.ts:9-16](../../../../../src/ts/process/lorebookImport.ts#L9-L16), [characterCards.ts:1653](../../../../../src/ts/characterCards.ts#L1653), [characters.ts:27](../../../../../server/src/data/normalize/characters.ts#L27), [modules.ts:15](../../../../../server/src/data/normalize/modules.ts#L15) (대조: [overrides.ts:76-99](../../../../../shared/lore/overrides.ts#L76-L99) `isNonEmptyString`)
- **위반 불변식:** [lorebook-editor.md](../../../../structure/lorebook-editor.md) (폴더 소속 판별은 비어 있지 않은 폴더 키에 한정되어야 하며 `mergeOwnerLore`의 `isNonEmptyString` 규칙과 일치해야 함)
- **원인 및 consumer 흐름:** `prepareLorebookImport`는 누락·빈 `key` 폴더를 `key: ""`로 수용하고 `convertCharbook`도 `keys: []`를 `""`로 변환하며, 서버 정규화(`characters.ts:27`, `modules.ts:15`)도 `key: ""`와 `key: undefined`를 그대로 보존한다. 폴더 삭제(`LoreBookList.svelte:795-801`)는 `item !== book && item.folder !== book.key`, 일괄 활성화(`:816-821`)는 `item.folder === book.key`, 자식 링크 수집(`LoreBookData.svelte:285-288`)도 단순 등호로 비교한다. 또한 폴더를 열면 `showFolder={value.key}`(`:400`)를 넘겨 `key === ""`일 때 `(!showFolder && !book.folder)` 조건(`:981,:1017,:1053`)에 걸려 모든 루트 항목과 자기 자신이 폴더 안에 표시된다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteD1.probe.test.ts` 3/3 통과):**
  - `key: undefined` 폴더 삭제 시 `folder: undefined`인 정상 루트 항목 전체가 삭제되고 `setFolderActive`도 루트 항목 전체의 `alwaysActive`를 뒤집음을 확인.
  - `key: ""` 폴더 삭제 시 정상 `folder: undefined` 루트 항목은 살아남으나(`undefined !== ""`), 명시적 `folder: ""` 항목(임포트 항목이나 `:425`로 해당 폴더 안에서 추가한 항목)은 일괄 삭제·토글되며, 폴더를 열면 모든 루트 항목이 내부에 노출됨을 확인.
- **좁혀진 범위 및 영향:** 레거시·플러그인·손상 데이터의 `key: undefined` 폴더는 삭제 시 모든 루트 로어를 유실시키고, 임포트된 `key: ""` 폴더는 `folder: ""` 항목을 일괄 삭제·토글하고 UI에 전체 루트 로어를 잘못 표시한다. 일반 생성 경로(`addLorebook`)는 `folder: undefined`이므로 `P1`에서 `P2`로 하향.

#### `W1-D2` (`W1-S1-D1`) · `P2` · `confirmed` (`w1-refuter-1`) — 채팅 토글 및 토글 프리셋 쓰기가 휴지통 채팅(`D7`) 가드를 누락함

- **위치:**
  - [chatToggles.svelte.ts:13-21](../../../../../src/ts/toggles/chatToggles.svelte.ts#L13-L21) (`setChatToggle`)
  - [togglePresets.svelte.ts:12-65](../../../../../src/ts/toggles/togglePresets.svelte.ts#L12-L65) (`captureChat`, `saveTogglePresetFromChat`, `overwriteTogglePreset`, `applyTogglePreset`, `unlinkTogglePreset`)
  - 소비자: [Toggles.svelte:76](../../../../../src/lib/SideBars/Toggles.svelte#L76), [98](../../../../../src/lib/SideBars/Toggles.svelte#L98), [105](../../../../../src/lib/SideBars/Toggles.svelte#L105), [108](../../../../../src/lib/SideBars/Toggles.svelte#L108), [113](../../../../../src/lib/SideBars/Toggles.svelte#L113), [134](../../../../../src/lib/SideBars/Toggles.svelte#L134); [chatStore.svelte.ts:1364-1406](../../../../../src/ts/storage/chatStore.svelte.ts#L1364-L1406), [1665-1667](../../../../../src/ts/storage/chatStore.svelte.ts#L1665-L1667), [5375-5492](../../../../../src/ts/storage/chatStore.svelte.ts#L5375-L5492), [5503-5550](../../../../../src/ts/storage/chatStore.svelte.ts#L5503-L5550); [server/src/data/chatStore.ts:3056-3058](../../../../../server/src/data/chatStore.ts#L3056-L3058)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D7` (휴지통 채팅에 대한 일반 쓰기 차단)
- **원인 및 consumer 흐름:** `installChatTrashState`(`chatStore.svelte.ts:1364-1406`)는 `trashMarks[key]`를 표시하고 선택을 해제할 뿐 `holdingAt(chaId).chats`에서 채팅을 제거하지 않는다. `findChat(ref)`, `setChatMeta`, `mergeChatMeta` 모두 `trashMarks`/`isActiveChat(ref)`를 검사하지 않으며, 5개 토글 헬퍼와 `Toggles.svelte`의 다이얼로그 전후 검사도 `findChat(ref)`만 확인한다. `Toggles.svelte`에서 `alertInput`/`alertConfirm` 대기 중 다른 탭이 채팅을 휴지통으로 보내면 확인 직후 휴지통 채팅 미러가 변경되고 서버가 `reason: "chatTrashed"`로 거절할 쓰기가 큐에 들어가며, `saveTogglePresetFromChat`·`overwriteTogglePreset`은 `setChatMeta` 실패 전에 `settings.togglePresets`까지 먼저 변조한다.
- **검증 근거 (`w1-refuter-1`, `src/lib/SideBars/w1s1d1.probe.test.ts` 2/2 통과):** `installChatTrashState` 후 `isActiveChat(ref) === false`이지만 `findChat(ref)`가 유지되어 5개 헬퍼 모두 휴지통 채팅을 수정·쓰기 큐잉함을 확인했고, `Toggles.svelte`의 `alertInput` 대기 중 채팅 휴지통 이동 시 언마운트 후에도 새 `settings.togglePresets` 항목이 생성되고 휴지통 채팅에 `togglePresetId`가 기록됨을 검증.
- **영향:** 휴지통 이동과 겹친 토글 프리셋 저장·덮어쓰기·적용 시 영구 설정(`togglePresets`) 오염 및 거부되는 서버 채팅 쓰기 유발.

#### `W1-D3` (`W1-S4-D2`) · `P2` · `confirmed` (`w1-refuter-1`) — `DefaultChatScreen.screenShot()`이 `ensureFullChatLoaded`의 `undefined` 반환과 포스트-플러시 중단 경합을 처리하지 못함

- **위치:** [DefaultChatScreen.svelte:451-454](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L451-L454), [470-477](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L470-L477), [2452-2465](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2452-L2465), [2500](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2500), [2512-2520](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2512-L2520), [3441](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L3441); 소비자: [chatStore.svelte.ts:9800-9840](../../../../../src/ts/storage/chatStore.svelte.ts#L9800-L9840)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` / `U4` (`await` 이후 로드 결과와 채팅·소유자 식별자 재검증)
- **원인 및 consumer 흐름:** `ensureFullChatLoaded(captureRef)`는 `!isMember(ref)` 또는 소유자 토큰 변경 시 예외 없이 `undefined`를 반환한다. `screenShot()`은 반환값을 무시하고 `chatKey === capturedChat`·`chatOwnerToken` 검사도 없이 `windowEnd = null`, `capturingSelection`, `loadPages = Infinity`를 대입한다. 채팅 전환 시 `screenshotController.abort()`는 포스트-플러시 `$effect`(`:470-477`)에서 비동기로 실행되므로, `ensureFullChatLoaded`가 전환 직후 같은 턴에 재개되면 `:2454`를 통과해 새 채팅의 `loadPages`를 `Infinity`로 덮어쓴다. 이어 `finally`(`:2512`)는 `chatKey !== capturedChat`이므로 복원을 건너뛰어 새 채팅이 영구히 `loadPages = Infinity` 상태(및 `:3441`의 `trimWindow` 영구 차단)에 갇힌다. 동일 채팅에서 `undefined`가 반환된 경우에도 불완전 윈도우만 캡처하고 `language.screenshotSaved`(`:2500`)를 알린다.
- **검증 근거 (`w1-refuter-1`, `src/lib/ChatScreens/w1s4d2d3.probe.test.ts` W1-S4-D2 2/2 통과):** 포스트-플러시 경합에서 중단 후에도 전환 대상 `other` 채팅이 `loadPages === Infinity`로 고착됨을 확인했고, 동일 채팅 `undefined` 반환 시에도 `language.screenshotSaved`가 표시됨을 검증.
- **영향:** 스크린샷 도중 채팅 전환 시 새 채팅의 윈도우드 렌더링·트리밍이 영구 해제되고, 로드 실패 시 잘린 스크린샷을 정상 저장으로 오표시한다.

#### `W1-D4` (`W1-S4-D3`) · `P2` · `confirmed` (`w1-refuter-1`) — `DefaultChatScreen.reroll()`/`unReroll()`이 `ensureFullChatLoaded`의 `undefined` 반환과 `await` 후 소유자·null·busy 재검사를 누락함

- **위치:** [DefaultChatScreen.svelte:1737-1765](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1737-L1765) (`reroll`), [2010-2021](../../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2010-L2021) (`unReroll`); 소비자: [chatStore.svelte.ts:9818-9840](../../../../../src/ts/storage/chatStore.svelte.ts#L9818-L9840), [rerollCandidates.ts:30-31](../../../../../src/ts/process/rerollCandidates.ts#L30-L31)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` / `U4` (`await` 경계 로드 결과·소유자·busy 재확인)
- **원인 및 consumer 흐름:** 두 핸들러 모두 윈도우드 채팅에서 `await ensureFullChatLoaded(ref)`의 반환값이 `undefined`인지 확인하지 않고, `:1756-1762`(`overrideOwnerUnloaded` 분기)와 달리 `!currentChat`, `chatOwnerToken`, `isScreenBusy(ref)` 재검사를 생략한 채 `rerollCarrier(currentChat)`을 호출한다. `rerollCarrier`는 `chat.message.findLast(...)`를 무조건 실행하므로 `currentChat`이 언로드(`null`/`undefined`)되면 `TypeError`가 발생하며, 로드 대기 중 생성 잡이나 로컬 전송(`beginLocalSend`)이 시작되어도 `chatGenerating` 검사 없이 리롤·언리롤을 진행한다.
- **검증 근거 (`w1-refuter-1`, `src/lib/ChatScreens/w1s4d2d3.probe.test.ts` W1-S4-D3 2/2 통과):** `ensureFullChatLoaded`가 `undefined`를 반환하고 `selectedChat()`이 `null`이 되었을 때 `reroll()`과 `unReroll()` 모두 처리되지 않은 `TypeError`를 던졌고, 대기 중 `beginLocalSend`가 시작되었을 때도 `isScreenBusy(ref)`를 우회해 `rerollHistory.back`/`forward`를 실행함을 검증.
- **영향:** 윈도우드 채팅 리롤/언리롤 중 채팅 언로드·교체 시 런타임 크래시 및 진행 중 생성과의 동시 상태 충돌 유발.

#### `W1-D5` (`W1-S5-D3`) · `P2` · `confirmed` (`w1-refuter-2`) — 사이드바 폴더 색상 선택 다이얼로그를 `Escape`로 닫으면 `TypeError` 크래시 발생

- **위치:** [Sidebar.svelte:799-805](../../../../../src/lib/SideBars/Sidebar.svelte#L799-L805); 소비자: [hotkey.ts:113](../../../../../src/ts/hotkey.ts#L113), [AlertComp.svelte:589](../../../../../src/lib/Others/AlertComp.svelte#L589), [bootstrap.ts:452-455](../../../../../src/ts/bootstrap.ts#L452-L455) (대조: [SideChatList.svelte:491-492](../../../../../src/lib/SideBars/SideChatList.svelte#L491-L492))
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `U3` (알림 취소 반환값 안전 처리)
- **원인 및 consumer 흐름:** 캐릭터 폴더 색상 변경에서 여는 `alertSelect(colors)`는 취소 버튼이 없고 사용자가 `Escape`로 닫으면 `""`을 반환한다. `Sidebar.svelte:804-805`는 `const sel = parseInt(await alertSelect(colors))` 후 `NaN`/범위 검사를 하지 않고 곧바로 `colors[sel].toLocaleLowerCase()`를 호출해 `TypeError: Cannot read properties of undefined (reading 'toLocaleLowerCase')`를 던진다(반면 `SideChatList.svelte:491-492`는 `if (color === undefined) return;`으로 방어).
- **검증 근거 (`w1-refuter-2`, `w1RefuteSidebarD3.probe.test.ts` 통과):** `Escape` 해제 시 `Sidebar.svelte:805:82`에서 처리되지 않은 `TypeError`가 발생해 전역 `unhandledrejection` → `alertError` 원시 오류 모달로 노출됨을 확인.
- **영향:** 폴더 색상 선택을 취소하려는 일반 `Escape` 키 입력마다 원시 `TypeError` 오류 알림이 뜬다.

#### `W1-D6` (`W1-S5-D4`) · `P2` · `confirmed` (`w1-refuter-2`) — `additionalAssets`가 미정의인 캐릭터에서 `inlayViewScreen` 해제 시 `TypeError` 크래시

- **위치:** [CharConfig.svelte:942-951](../../../../../src/lib/SideBars/CharConfig.svelte#L942-L951), [975-981](../../../../../src/lib/SideBars/CharConfig.svelte#L975-L981); 생산자: [characters.ts:881-905](../../../../../src/ts/characters.ts#L881-L905), [shared/characters.ts:135-175](../../../../../shared/characters.ts#L135-L175)
- **위반 불변식:** `D2` 선택 필드 null-safe 접근
- **원인 및 consumer 흐름:** `createBlankChar()`와 `normalizeCharacter()` 모두 `additionalAssets`에 기본 배열을 채우지 않아 일반 신규 캐릭터에서 `undefined`로 유지된다. `viewScreen === "imggen"`에서 `inlayViewScreen`을 켜면 `:975-981`은 `additionalAssets`를 초기화하지 않는다. 이후 `viewScreen`을 `"emotion"`으로 바꾼 뒤 `inlayViewScreen`을 끄면 `:942`의 `if` 분기는 `=== undefined`를 가드하지만 `else if`(`:946`)는 `currentCharacter.additionalAssets.length`를 가드 없이 읽어 `TypeError`를 던지고 `updateInlayScreen` 호출을 건너뛴다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteCharConfig.probe.test.ts` 통과):** `createBlankChar()` + `normalizeCharacter()` 캐릭터에서 `imggen` 켜기 → `emotion` 전환 → 끄기 흐름이 `:946`에서 `TypeError`를 던지고 `updateInlayScreen`을 건너뜀을 확인.
- **영향:** 일반 UI 전환만으로 미처리 `TypeError`가 발생하고 인레이 뷰 스크린 해제가 완료되지 않는다.

#### `W1-D7` (`W1-S5-D5`) · `P2` · `confirmed, narrower` (`w1-refuter-2`) — 키 없는 `Toggles`(및 `DevTool` 변수 편집기)가 채팅 전환 시 이전 채팅 값을 새 채팅에 덮어씀

- **위치:** [Toggles.svelte:133-137](../../../../../src/lib/SideBars/Toggles.svelte#L133-L137), [232-258](../../../../../src/lib/SideBars/Toggles.svelte#L232-L258); [OpenChatPanel.svelte:43](../../../../../src/lib/SideBars/OpenChatPanel.svelte#L43), [56](../../../../../src/lib/SideBars/OpenChatPanel.svelte#L56), [61](../../../../../src/lib/SideBars/OpenChatPanel.svelte#L61); [CharConfig.svelte:703](../../../../../src/lib/SideBars/CharConfig.svelte#L703); [DevTool.svelte:168-197](../../../../../src/lib/SideBars/DevTool.svelte#L168-L197); 소비자: [hotkey.ts:192-199](../../../../../src/ts/hotkey.ts#L192-L199) (대조: [ChatNoteEditor.svelte:18-20](../../../../../src/lib/SideBars/ChatNoteEditor.svelte#L18-L20))
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D1` / `U4` (편집 대상 채팅 식별자 고정; 채팅별 `{#key}` 격리)
- **원인 및 consumer 흐름:** `OpenChatPanel.svelte:61`은 `OpenChatHeader`(`:43`)·`ChatNoteEditor`(`:56`)와 달리 `<Toggles>`를 `{#key}`로 감싸지 않으며, `Toggles.svelte:133-137`의 `write()`는 마운트 시 고정된 채팅이 아닌 실시간 `chatRef` prop을 읽는다. 입력란 포커스 중에도 수정자 단축키(`previousChar`/`nextChar`)가 동작한다. Chat A에서 텍스트/텍스트영역 토글을 편집하고 Chat B로 전환하면(특히 두 채팅의 저장값이 같아 DOM `value`가 유지될 때) 이어지는 `blur`/`change`가 Chat A에서 입력하던 문자열을 Chat B의 `GLGlobalVariables`에 기록한다. `DevTool.svelte:168-197`도 키 없는 `scriptstate` `{#each}` 안에서 `setScriptVariable`이 실시간 `currentChatRef()`를 읽는다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteD5.probe.test.ts` 2/2 통과):** Chat A에서 텍스트·텍스트영역 토글 편집 후 Chat B 전환·블러 시 Chat A 값이 Chat B에 저장됨을 확인.
- **좁혀진 범위 (`DevTool`):** `DevTool.svelte`의 `TextInput`/`NumberInput`은 `input` 이벤트에만 반응하고 요소 제거 시 `change`는 무시하므로 블러/제거 경합은 발생하지 않으나, 키 없는 `{#each}`로 유지된 입력 컨트롤에 전환 후 `input`이 들어가면 새 채팅(`Chat B`)에 기록된다.
- **영향:** 단축키 등으로 채팅 전환 시 다른 채팅의 전역 토글 변수나 스크립트 변수가 무음으로 오염된다.

#### `W1-D8` (`W1-S5-D6`) · `P2` · `confirmed` (`w1-refuter-2`) — 키 없는 편집 `{#each}`의 인덱스 바인딩(`list[i]`)이 행 삭제 시 인접 행 덮어쓰기·삭제 행 부활을 유발함

- **위치:** [CharConfig.svelte:1735-1763](../../../../../src/lib/SideBars/CharConfig.svelte#L1735-L1763) (`bias[i][0..1]`), [1898-1939](../../../../../src/lib/SideBars/CharConfig.svelte#L1898-L1939) (`alternateGreetings[i]`); [SideChatList.svelte:425](../../../../../src/lib/SideBars/SideChatList.svelte#L425), [453](../../../../../src/lib/SideBars/SideChatList.svelte#L453) (`chatFolders[i].name`); 소비자: [TextAreaInput.svelte:284-289](../../../../../src/lib/UI/GUI/TextAreaInput.svelte#L284-L289)
- **위반 불변식:** [ui-theming.md](../../../../structure/ui-theming.md) Invariants (편집 가능한 목록은 안정된 키로 `{#each}`를 키잉해 삭제·이동 시 포커스/변경 이벤트가 다른 행이나 삭제된 슬롯으로 전이되지 않게 해야 함)
- **원인 및 consumer 흐름:** 세 목록 모두 `{#each}` 키 없이 인덱스 `i`로 직접 `bind:value`를 건다. `alternateGreetings`의 `TextAreaInput`은 `optimaizedInput = true` 기본값으로 `change` 이벤트에서 `value`를 커밋하므로, 마지막 행을 편집한 직후 삭제 버튼 클릭 시 브라우저가 요소 제거 `change`를 발생시키면 방금 삭제된 `alternateGreetings[1]`에 편집 문자열이 다시 대입되어 행이 부활한다. `bias`와 `chatFolders`의 `TextInput`/`NumberInput`은 `input`만 바인딩하지만, 0번 행 삭제 시 0번 입력 DOM 노드가 언마운트되지 않고 밀려 올라온 1번 행에 재바인딩되어 후속 타이핑이 1번 행을 덮어쓴다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteCharConfig.probe.test.ts` + `w1RefuteSideChatListD6.probe.test.ts` 통과):** `alternateGreetings` 마지막 행 삭제 중 `change` 발생 시 `"Edited Second"`가 `alternateGreetings[1]`로 부활하고, `bias`·`chatFolders`에서 0번 행 삭제 후 포커스 유지 입력이 1번 행을 덮어씀을 확인.
- **영향:** 대체 인사말·바이어스·채팅 폴더 편집 중 행 삭제 시 의도치 않은 데이터 덮어쓰기 또는 삭제된 항목 부활.

#### `W1-D9` (`W1-S5-D7`) · `P2` · `confirmed, narrower` (`w1-refuter-2`) — `TriggerV2List` 전역 `window` `keydown` 핸들러가 폼 입력 포커스를 검사하지 않아 키보드 편집·이펙트 삭제를 가로챔

- **위치:** [TriggerV2List.svelte:2224-2346](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2224-L2346), [2398](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2398), [2792-2805](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2792-L2805), [2838](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2838)
- **위반 불변식:** 편집 UI 키보드 단축키의 입력 요소(`input`/`textarea`/`select`/`contentEditable`) 격리
- **원인 및 consumer 흐름:** `TriggerV2List.svelte:2398`이 `window`에 등록하는 `handleKeydown`은 `e.target`이 텍스트 입력 요소인지 전혀 검사하지 않는다. 키보드(`Tab`/`Shift+Tab`)로 트리거 이름 `TextInput`(`:2802`)에 포커스를 옮기면 상위 `<div onclick={() => { selectMode = 1; selectedEffectIndex = -1; }}>`(`:2792-2797`)가 실행되지 않으므로, `selectMode === 0` 상태에서는 `Ctrl+C`/`Ctrl+V`가 `e.preventDefault()`와 함께 트리거 전체 복제·붙여넣기를 실행하고 `ArrowUp`/`ArrowDown`이 트리거를 전환하며, `selectMode === 1 && selectedEffectIndex !== -1` 상태에서는 이름 편집 중 누른 `Delete`가 선택된 이펙트를 삭제한다. 마우스 클릭으로 포커스한 경우에도 `Escape`는 모달을 닫는다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteScripts.probe.test.ts` 통과):** `Tab` 포커스된 Name 입력에서 `Ctrl+C`/`Ctrl+V`가 트리거 수를 `3→4`로 복제하고 `Delete`가 선택 이펙트를 `1→0`으로 삭제했으며, 클릭 포커스 시에는 `ArrowDown`은 차단되나 `Escape`가 모달을 닫음을 확인.
- **좁혀진 범위 및 영향:** 마우스 클릭으로 Name/`triggerOn`에 진입할 때는 부모 `onclick`이 `selectMode = 1, selectedEffectIndex = -1`로 재설정해 `Escape`만 발동한다. 그러나 키보드 탐색(`Tab`) 시 트리거 텍스트 편집 중 원치 않는 트리거 복제와 이펙트 삭제(데이터 손실)가 발생한다.

#### `W1-D10` (`W1-S6-D2`) · `P2` · `confirmed` (`w1-refuter-1`) — `PlaygroundInlayExplorer.deleteSelected`가 라이브 `SvelteSet`을 비동기 순회하고 실패 전 `removedIds`를 선반영함

- **위치:** [PlaygroundInlayExplorer.svelte:33](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L33), [44](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L44), [70-105](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L70-L105), [203](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L203); 소비자: [inlays.ts:1078-1100](../../../../../src/ts/process/files/inlays.ts#L1078-L1100)
- **위반 불변식:** 비동기 일괄 삭제의 스냅샷 격리 및 실패 시 일관된 오류 처리
- **원인 및 consumer 흐름:** `deleteSelected()`는 체크박스를 비활성화하지 않고 `selection` 스냅샷도 뜨지 않은 채 `for (const id of selection)`(`:94`)으로 라이브 반응형 `SvelteSet`을 순회하며 `await removeInlayAsset(id)`(`:96`)를 호출하고, 완료 후에도 라이브 `selection.has(assetId)`로 `allAssets`를 필터링(`:103`)한다. 삭제 진행 중 체크박스를 토글하면 (1) 체크 해제한 이미 삭제된 인레이가 UI 목록에 남고, (2) 새로 체크한 미확인 인레이가 확인 없이 서버에서 삭제되거나 서버 미삭제 상태로 목록에서 사라진다. 또한 `deleteAsset`(`:74-75`)과 `deleteSelected`(`:95-96`) 모두 `try/catch` 없는 `await removeInlayAsset(id)` 전에 `removedIds.add(id)`를 실행해, 삭제 실패 시 미처리 거부 예외가 발생하고 마운트 수명 내내 `:44`에서 해당 인레이의 미리보기 URL이 영구 차단된다.
- **검증 근거 (`w1-refuter-1`, `src/lib/Playground/w1s6d2.probe.test.ts` 2/2 통과):** `removeInlayAsset("idA")` 대기 중 `idA` 해제·`idB` 선택 시 확인받지 않은 `idB`가 서버에서 삭제되고 이미 삭제된 `idA`가 `allAssets`에 남음을 확인했으며, `deleteAsset` 실패 시 미처리 거부 및 `<audio>` 미리보기 영구 억제를 검증.
- **영향:** 일괄 삭제 도중 선택 변경 시 확인 없는 서버 인레이 데이터 영구 삭제 및 UI 불일치, 삭제 오류 시 미리보기 영구 먹통.

#### `W1-D11` (`W1-S7-D1`) · `P2` · `confirmed, narrower` (`w1-refuter-2`) — `MemoryEntryList.remove`와 `PagesTab.sendChange`가 확인 다이얼로그 이후 `mounted` 및 `pageId` 일치를 검증하지 않음

- **위치:** [MemoryEntryList.svelte:140-143](../../../../../src/lib/Others/StructuredMemory/MemoryEntryList.svelte#L140-L143); 소비자: [PagesTab.svelte:1454-1479](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1454-L1479), [1558-1589](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1558-L1589), [3889-3908](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L3889-L3908); [StructuredMemoryPanel.svelte:1104](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L1104); [server/src/prompt/memory/structured/edits.ts:562](../../../../../server/src/prompt/memory/structured/edits.ts#L562), [576-581](../../../../../server/src/prompt/memory/structured/edits.ts#L576-L581)
- **위반 불변식:** [`STRUCTURE.md`](../../../../../STRUCTURE.md) `D4` 및 `await` 경계 마운트·대상 페이지 식별자 검증
- **원인 및 consumer 흐름:** `MemoryEntryList.remove`가 `await alertConfirm(...)` 후 `onEdit(...)` → `PagesTab.sendChange`로 진입할 때 `mounted`와 `copy.data.id === edit.pageId` 검사가 모두 없다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteS7.probe.test.ts` W1-S7-D1 3/3 통과 — Svelte 5 반응형 getter 동작으로 메커니즘 정교화):**
  1. **`PagesTab` 언마운트 경합**(`StructuredMemoryPanel.svelte:1104`의 `{#key chatIdentity}`에 의한 채팅 전환, 탭 전환, 모달 닫기): 언마운트 후에도 `copy`가 `pageA`를 유지하므로 확인 클릭 시 `pageA`의 `ent-1`이 `rev-1`에 대해 서버에서 영구 삭제됨을 확인.
  2. **동일 채팅 내 페이지 전환 완료(`pageA`→`pageB`)**: Svelte 5 `$props()`/`{#snippet}` getter가 `pageId`를 `"bob"`(`pageB`)으로 재평가해 `entryDelete(pageId: "bob", entryId: "ent-1")`을 `rev-2`로 전송함(원 주장과 달리 `pageA`를 삭제하거나 `pageB` 위에 `pageA`를 덮어쓰지 않고 서버가 `edits.ts:562`에서 `sectionGone`으로 거절).
  3. **전환 도중(`copy === null`)**: `pageId` 평가 시 미처리 `TypeError` 발생(`alertError` 노출).
- **영향:** 삭제 확인 대화상자 열린 상태에서 채팅/탭 전환 또는 모달 종료 후 확인 시 떠난 채팅의 메모리 엔트리가 영구 삭제되거나, 페이지 전환 중 `TypeError`·잘못된 `sectionGone` 요청이 발생한다.

#### `W1-D12` (`W1-S7-D2`) · `P2` · `confirmed` (`w1-refuter-2`) — `TimelineTab.retract`와 `PagesTab.releaseSection`이 확인 다이얼로그 이후 `mounted`·`readOnly`·`inTrash` 가드를 누락함

- **위치:** [TimelineTab.svelte:640-669](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L640-L669), [726](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L726), [752-759](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L752-L759), [802](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L802); [PagesTab.svelte:2107-2131](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L2107-L2131), [2412-2429](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L2412-L2429); 소비자: [StructuredMemoryPanel.svelte:1104](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L1104)
- **위반 불변식:** Structured Memory 패널 `readOnly` 펜스 및 `await` 경계 `mounted`/`sameChat`/`inTrash` 불변식
- **원인 및 consumer 흐름:** `StructuredMemoryPanel.svelte:1104`가 `<ActiveTab>`을 `chatIdentity`로 키잉하므로 채팅 전환 시 `chatRef` prop은 바뀌지 않은 채 탭이 언마운트되어 `sameChat(ref)`가 여전히 `true`로 남는다. 따라서 확인 다이얼로그 이후 `!mounted` 검사가 필수이다(`TimelineTab.releaseText` `:726`, `removeRetracted` `:802`도 `!mounted` 누락). `TimelineTab.retract`(`:752-759`)는 `await alertConfirm` 후 `!mounted`, `sameChat(ref)`, `!readOnly`를 모두 생략하고 `sendRepair`는 `!facts`만 확인하므로, 대기 중 생성/메모리 태스크/리빌드가 시작되어 `readOnly`가 켜지거나 탭이 언마운트되어도 비가역 `retract`가 그대로 전송된다. `PagesTab.releaseSection`(`:2412-2429`)도 `await alertConfirm` 후 `!mounted`, `actionsOff`, `inTrash`를 검사하지 않아(`sendChange`는 `controlsOff`만 검사), 페이지가 휴지통에 들어가거나 언마운트된 뒤에도 `sectionRelease`를 전송한다.
- **검증 근거 (`w1-refuter-2`, `w1RefuteS7.probe.test.ts` W1-S7-D2 2/2 통과):** `readOnly = true` 전환 및 언마운트 후 `TimelineTab.retract`가 `retract`를 전송하고, `trashedAt` 설정(휴지통) 및 언마운트 후 `PagesTab.releaseSection`이 `sectionRelease`를 전송함을 검증.
- **영향:** 읽기 전용 펜스(실행 중인 잡/태스크/리빌드), 휴지통 상태, 또는 탭 언마운트를 우회해 비가역 메모리 철회·섹션 해제가 실행된다.

---

### `P3` 결함 (37건)

#### Refuter 프로브로 검증·하향된 `P3` 결함 (7건)

- **`W1-D13` (`W1-S2-D1`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w1-refuter-1`) — [CustomBackgroundToggle.svelte:13-26](../../../../../src/lib/Setting/Pages/Display/CustomBackgroundToggle.svelte#L13-L26) (소비자: [util.ts:207-209](../../../../../src/ts/util.ts#L207-L209), [globalApi.svelte.ts:680](../../../../../src/ts/globalApi.svelte.ts#L680), [server/src/data/normalize/ui.ts:38](../../../../../server/src/data/normalize/ui.ts#L38), [shared/backups.ts:43](../../../../../shared/backups.ts#L43), [server/src/data/upstream/assetReferences.ts:38](../../../../../server/src/data/upstream/assetReferences.ts#L38), [backuplocal.ts:73-74](../../../../../src/ts/drive/backuplocal.ts#L73-L74))
  - **내용:** 커스텀 배경 토글 ON 시 `await selectSingleFile`·`await saveImage` 전에 라이브 동기화 필드 `settings.ui.customBackground`에 센티넬 `"-"`을 먼저 쓰고 `saveImage`에 `try/catch`나 취소 토큰을 두지 않아, 업로드 실패 시 `"-"`이 영속 저장·체크박스 고정·미처리 거부로 남고 업로드 중 토글 OFF를 해도 늦게 완료된 `saveImage`가 `""`을 덮어쓴다.
  - **프로브 (`w1-refuter-1`, `w1s2d1.probe.test.ts` 2/2 통과) 및 하향 사유:** 백업/에셋 키 오염 주장은 **반박됨**(`getCustomBackground("-") === ""`, `selectPartialBackupAssets`와 `collectUpstreamAssetReferences` 모두 `startsWith("assets/")`로 필터링해 `"-"`을 무시하고 `backuplocal.ts:73-74`는 서버 보고 누락 키의 라벨 맵만 구성). 복구 가능한 UI/동기화 결함이므로 `P3`로 하향.

- **`W1-D14` (`W1-S4-D1`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w1-refuter-1`) — [Chat.svelte:13](../../../../../src/lib/ChatScreens/Chat.svelte#L13), [234-236](../../../../../src/lib/ChatScreens/Chat.svelte#L234-L236), [1373](../../../../../src/lib/ChatScreens/Chat.svelte#L1373), [1948](../../../../../src/lib/ChatScreens/Chat.svelte#L1948), [2998](../../../../../src/lib/ChatScreens/Chat.svelte#L2998), [3018-3028](../../../../../src/lib/ChatScreens/Chat.svelte#L3018-L3028), [3077-3079](../../../../../src/lib/ChatScreens/Chat.svelte#L3077-L3079) (소비자: [Chats.svelte:1285](../../../../../src/lib/ChatScreens/Chats.svelte#L1285), [1306](../../../../../src/lib/ChatScreens/Chats.svelte#L1306), [1622-1633](../../../../../src/lib/ChatScreens/Chats.svelte#L1622-L1633); [BookmarkList.svelte:250-268](../../../../../src/lib/Others/BookmarkList.svelte#L250-L268))
  - **내용:** `Chat.svelte`의 `data-chat-id`, `isBookmarked`, `mobilechat` 타임스탬프, `§playground` 역할 배지, `getCbsCondition()` 역할 폴백이 행 자신의 `displayedChat` 대신 모듈 수준 `selectedChat()`(`currentChat`)을 읽어 [Chat.svelte:234-236](../../../../../src/lib/ChatScreens/Chat.svelte#L234-L236) 계약(`D1`)을 위반한다.
  - **프로브 (`w1-refuter-1`, `w1s4d1.probe.test.ts` + `w1s4d1.chats.probe.svelte.test.ts` 3/3 통과) 및 하향 사유:** 원 주장의 프로덕션 P2 트리거 2건은 **반박됨** — `Chats.svelte:1622-1633`은 채팅 전환 시 `deferRemoval = false`로 즉시 동기 언마운트하고, 동일 채팅 `trimWindow`의 지연 해제에서도 `removeRow`가 `row.element.remove()`(`:1285`)를 동기 호출해 DOM에서 분리한다; `BookmarkList.svelte`도 `selectedChat()`에서 파생한 `chatRef`와 명시적 `role`을 전달한다. 단독/비동기 마운트에서 노출되는 잠재 계약 결함이므로 `P3`로 하향.

- **`W1-D15` (`W1-S5-D8`)** · `P3` (P2에서 하향) · `confirmed` (`w1-refuter-2`) — [TriggerV2List.svelte:161](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L161), [960-966](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L960-L966), [3456](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L3456), [4236](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L4236) (런타임: [server/src/prompt/triggers.ts:1243-1247](../../../../../server/src/prompt/triggers.ts#L1243-L1247), [1924-1928](../../../../../server/src/prompt/triggers.ts#L1924-L1928))
  - **내용:** `Deprecated` 팔레트에 남아 있는 `v2GetLorebookCount` 이펙트가 편집 폼 분기(`:3456`은 `v2GetLorebookCountNew`만 처리)에서 빠져 `:4236`의 `language.noConfig`로 떨어지므로 `outputVar`를 편집할 수 없다.
  - **프로브 (`w1-refuter-2`, `w1RefuteScripts.probe.test.ts` 통과) 및 하향 사유:** 크래시·데이터 손실이 없고 기존 트리거의 서버 런타임 실행은 정상이며 동일 기능의 대체 이펙트(`v2GetLorebookCountNew`)가 존재하므로 `P3`로 하향.

- **`W1-D16` (`W1-S5-D9`)** · `P3` (P2에서 하향) · `confirmed, narrower` (`w1-refuter-2`) — [TriggerV2List.svelte:1689](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1689), [1857](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1857), [1882-1889](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1882-L1889), [2245-2291](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2245-L2291), [2445](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2445), [2607](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2607)
  - **내용:** `Alt+ArrowUp`/`Alt+ArrowDown` 이펙트 스왑이 `v2Else`/`v2Header` 가드를 생략하고, `deleteEffect`(`:1689`)가 `v2Else`의 `indent`/쌍(`v2If`) 일치 검사를 누락한다.
  - **프로브 (`w1-refuter-2`, `w1RefuteScripts.probe.test.ts` 통과) 및 하향 사유:** `selectedIndex === 0`(`v2Header`)에 대한 `deleteTrigger`/`pasteTrigger` 주장은 **반박됨**(도달 불가: `:2445`, `:2309`, `:2607`이 `selectedIndex > 0` 강제). 정상 블록 구조에서는 `v2Else`(indent `N`)가 양쪽 `N+1` 이웃 사이에 있어 `before.indent === after.indent` 조건에 의해 스왑이 차단되며, 이미 손상·기형인 이펙트 배열에서만 스왑·과삭제가 발생하므로 `P3`로 하향.

- **`W1-D17` (`W1-S2-D3`)** · `P3` · `confirmed, narrower` (`w1-refuter-1`) — [MemorySettings.svelte:163-166](../../../../../src/lib/Setting/Pages/MemorySettings.svelte#L163-L166), [187-204](../../../../../src/lib/Setting/Pages/MemorySettings.svelte#L187-L204), [588-593](../../../../../src/lib/Setting/Pages/MemorySettings.svelte#L588-L593)
  - **내용:** `{#await estimateMaxMemoryRatio() then maxMemoryRatio}`가 `await estimateTemplateTokens()` **이후**에 `char?.loreSettings?.tokenBudget ?? settings.providers.loreBookToken`(`:192`)과 `activePreset.maxResponse`(`:193`)를 읽어 Svelte 5 반응성 추적에서 누락되므로, 이 값들을 바꿔도 `hypaMaxContext`/`promptTemplate`이 변할 때까지 표시 비율이 갱신되지 않는다. 또한 `:197`이 `maxContext === 0`만 검사해 음수 `maxContext`에서 `> 1` 비율을 출력한다(대조: `:166` `hypaMaxContextUsable`).
  - **프로브 (`w1-refuter-1`, `w1s2d3.probe.test.ts` 2/2 통과) 및 좁혀진 범위:** 캐릭터 전환(`selectCharacter`) 자체는 `await` 전 `hypaMaxContext` 읽기로 재실행되므로 제외되며, 동일 캐릭터의 `loreSettings.tokenBudget`·전역 `loreBookToken`·`activePreset.maxResponse` 변경 시 `0.36` 정체 및 `maxContext: -100`에서 `"5"` 출력을 확인.

- **`W1-D18` (`W1-S3-D3`)** · `P3` · `confirmed` (`w1-refuter-1`) — [PluginSettings.svelte:660-670](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L660-L670) (소비자: [settingsViews.svelte.ts:826-829](../../../../../src/ts/storage/settingsViews.svelte.ts#L826-L829), [ModelProfileEditor.svelte:333-341](../../../../../src/lib/Setting/Pages/Model/ModelProfileEditor.svelte#L333-L341))
  - **내용:** 플러그인 제거 시 `activeMainProfile.currentPluginProvider` 초기화(`:668-670`)가 `if (unowned)` 밖에서 실행되어 동일 이름의 중복 플러그인 행이 남아 있어도 활성 프로바이더가 지워지며, 마지막 행을 제거할 때도 `activeMainProfile`만 지우고 `settings.modelProfiles`의 보조/비활성 프로필에는 제거된 `currentPluginProvider`가 잔류한다(`D1`).
  - **프로브 (`w1-refuter-1`, `w1s3d3.probe.test.ts` 2/2 통과):** 중복 `"my-prov"` 2행 중 1행 삭제 시 `activeMainProfile.currentPluginProvider`가 `""`로 초기화되고, 마지막 행 삭제 시 보조 프로필의 `currentPluginProvider: "my-prov"`가 그대로 남음을 확인.

- **`W1-D19` (`W1-S6-D10`)** · `P3` · `confirmed` (`w1-refuter-1`) — [PopupList.svelte:36-43](../../../../../src/lib/UI/PopupList.svelte#L36-L43) (소비자: [App.svelte:464-466](../../../../../src/App.svelte#L464-L466))
  - **내용:** `onMount(async () => { await sleep(0); document.addEventListener("click", close); })`가 언마운트 취소 가드 없이 비동기 등록한다. `App.svelte:464-466`이 `{#if popupStore.children}`으로 `<PopupList />`를 조건부 마운트하므로, 0 ms 타이머 발화 전에 `popupStore.children`이 비워져 언마운트되면 `onDestroy`가 먼저 실행된 뒤 `close` 리스너가 `document`에 영구 누수되어 이후 모든 문서 클릭이 팝업을 즉시 닫는다.
  - **프로브 (`w1-refuter-1`, `w1s6d10.probe.test.ts` 1/1 통과):** `sleep(0)` 전 조기 언마운트 시 `close`가 `document`에 영구 잔류해 후속 `popupStore.children`/`openId`를 클릭마다 초기화함을 확인.

#### Skeptic 소스·소비자 검증 `P3` 결함 (30건)

##### `W1-S1` (4건)

- **`W1-D20` (`W1-S1-D2`)** · `P3` · `confirmed` (`w1-skeptic`) — [botpreset.svelte:408-413](../../../../../src/lib/Setting/botpreset.svelte#L408-L413), [505-509](../../../../../src/lib/Setting/botpreset.svelte#L505-L509), [522-526](../../../../../src/lib/Setting/botpreset.svelte#L522-L526), [569-573](../../../../../src/lib/Setting/botpreset.svelte#L569-L573), [586-590](../../../../../src/lib/Setting/botpreset.svelte#L586-L590) (대조: [483-489](../../../../../src/lib/Setting/botpreset.svelte#L483-L489), [544-553](../../../../../src/lib/Setting/botpreset.svelte#L544-L553))
  - 행 `<button>` 내부에 중첩된 diff·복사·공유·삭제 `<div role="button">` 4개가 `Enter` 키다운에서 `e.preventDefault()`와 `e.stopPropagation()`을 호출하지 않아 상위 행 버튼 클릭(프리셋 선택·모달 닫기)으로 버블링되며 `Space` 키도 처리하지 않는다.
- **`W1-D21` (`W1-S1-D3`)** · `P3` · `confirmed` (`w1-skeptic`) — [Settings.svelte:317](../../../../../src/lib/Setting/Settings.svelte#L317), [320](../../../../../src/lib/Setting/Settings.svelte#L320), [322](../../../../../src/lib/Setting/Settings.svelte#L322), [396](../../../../../src/lib/Setting/Settings.svelte#L396), [408](../../../../../src/lib/Setting/Settings.svelte#L408), [436](../../../../../src/lib/Setting/Settings.svelte#L436) (소비자: [router.svelte.ts:99](../../../../../src/ts/router/router.svelte.ts#L99), [205-207](../../../../../src/ts/router/router.svelte.ts#L205-L207), [240-265](../../../../../src/ts/router/router.svelte.ts#L240-L265))
  - `Settings.svelte`가 템플릿에서 비반응형 `window.innerWidth >= 700`을 직접 읽어, 설정 화면을 연 채 창 너비를 700 px 경계 넘나들며 리사이즈하면 레이아웃이 초기 1단/2단 상태에 고정되는 반면 `router.svelte.ts`는 `wideSettings()`를 실시간 평가해 히스토리·`-1` 메뉴 정규화와 화면 레이아웃이 어긋난다.
- **`W1-D22` (`W1-S1-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [vi.ts:545](../../../../../src/lang/vi.ts#L545), [552](../../../../../src/lang/vi.ts#L552) (소비자: [PlaygroundInlayExplorer.svelte:89](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L89), [175](../../../../../src/lib/Playground/PlaygroundInlayExplorer.svelte#L175))
  - 베트남어 로케일 `playground.inlayDeleteMultipleConfirm`과 `playground.inlayTotalAssets`에 `{count}` 대신 `${count}`가 들어 있어 소비자의 `.replace("{count}", ...)` 후 문자열에 리터럴 `$`가 남는다(예: `"Tổng cộng $5 tài sản"`).
- **`W1-D23` (`W1-S1-D5`)** · `P3` · `confirmed` (`w1-skeptic`) — [de.ts:72](../../../../../src/lang/de.ts#L72), [100](../../../../../src/lang/de.ts#L100), [204](../../../../../src/lang/de.ts#L204); [es.ts:75](../../../../../src/lang/es.ts#L75), [95](../../../../../src/lang/es.ts#L95), [198](../../../../../src/lang/es.ts#L198); [vi.ts:66](../../../../../src/lang/vi.ts#L66), [93](../../../../../src/lang/vi.ts#L93), [193](../../../../../src/lang/vi.ts#L193); [cn.ts:79](../../../../../src/lang/cn.ts#L79); [zh-Hant.ts:103](../../../../../src/lang/zh-Hant.ts#L103) (기준: [en.ts:293](../../../../../src/lang/en.ts#L293), [318](../../../../../src/lang/en.ts#L318), [345-347](../../../../../src/lang/en.ts#L345-L347), [475](../../../../../src/lang/en.ts#L475))
  - 번역된 도움말 문구에서 복사해 쓰는 CBS/슬롯 토큰이 손상됨: `help.translatorPrompt` 오타 `{{solt::content}}`(`de`/`es`/`vi`), `help.exampleMessage` 번역된 `{{usuario}}`(`es`), `help.backgroundHTML` 닫는 `>` 누락 `{{audio::<...}}`(`cn`/`de`/`es`/`vi`/`zh-Hant`), `help.imggen`의 구식 설명 및 `{{slot}}` 누락(`de`/`vi`, `vi`의 `Zn**'always'**`·`*******` 깨짐 포함).

##### `W1-S2` (3건)

- **`W1-D24` (`W1-S2-D2`)** · `P3` · `confirmed` (`w1-skeptic`) — [ModuleSettings.svelte:186-198](../../../../../src/lib/Setting/Pages/Module/ModuleSettings.svelte#L186-L198) (대조: [219](../../../../../src/lib/Setting/Pages/Module/ModuleSettings.svelte#L219); 소비자: [interchangeability.ts:13-18](../../../../../src/ts/interchangeability.ts#L13-L18))
  - 다운로드/편집 버튼(`{#if !rmodule.mcp}`)과 달리 `charConversionMode` 분기는 MCP 모듈에도 캐릭터 변환 버튼을 노출하며 `try/catch` 없이 `convertModuleToCharacter(module)`을 호출해, 클릭 시 `"MCP modules are not supported for character conversion."`이 미처리 거부로 터진다.
- **`W1-D25` (`W1-S2-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [translationSettingsData.ts:315-326](../../../../../src/ts/setting/translationSettingsData.ts#L315-L326), [340-342](../../../../../src/ts/setting/translationSettingsData.ts#L340-L342)
  - `lang.importCache`가 `typeof data !== "object" || Array.isArray(data)`만 검사하고 `data === null`을 빠뜨려, JSON `null` 파일 임포트 시 `Object.entries(data)`(`:321`)가 `TypeError`를 던져 `"Invalid JSON format"` 대신 원시 JS 예외 메시지를 알린다.
- **`W1-D26` (`W1-S2-D5`)** · `P3` · `confirmed, narrower` (`w1-skeptic`) — [ImageGenerationSettings.svelte:50-60](../../../../../src/lib/Setting/Pages/ImageGenerationSettings.svelte#L50-L60) (소비자: [globalApi.svelte.ts:661-682](../../../../../src/ts/globalApi.svelte.ts#L661-L682); 대조: [characters.ts:90-115](../../../../../src/ts/characters.ts#L90-L115), [globalApi.svelte.ts:196-223](../../../../../src/ts/globalApi.svelte.ts#L196-L223), [302-352](../../../../../src/ts/globalApi.svelte.ts#L302-L352))
  - `uploadImage()`가 `await saveAsset(img.data)`(`:55`)를 `try/catch`/`alertError` 없이 호출해 업로드·네트워크 실패가 미처리 거부로 탈출한다. **좁혀진 범위:** `:683`/`:763`/`:1162`의 `{#await getCharImage(..., "plain", 256)}`에 `{:catch}`가 없어 `"Uploading Image.."`가 고착된다는 부가 주장은 **반박됨** — `getThumbSrc`가 `try/catch` 후 `rejectFailedReads` 없는 `getFileSrc`로 폴백하며 실패 시 `""`으로 resolve되어 절대 reject하지 않는다.

##### `W1-S3` (5건)

- **`W1-D27` (`W1-S3-D1`)** · `P3` · `confirmed` (`w1-skeptic`) — [SettingsExportButtons.svelte:42-47](../../../../../src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte#L42-L47) (대조: [observer.svelte.ts:58](../../../../../src/ts/observer.svelte.ts#L58))
  - 비-HTTPS 셀프호스트 출처(`navigator.clipboard === undefined`)나 클립보드 권한 거부·포커스 상실 시 `await navigator.clipboard.writeText(json)`(`:45`)이 `try/catch` 없이 던져져, JSON 다운로드가 완료되었음에도 미처리 거부로 끝나고 `alertNormal(language.settingsExported)`가 표시되지 않는다(`U3`).
- **`W1-D28` (`W1-S3-D2`)** · `P3` · `confirmed` (`w1-skeptic`) — [StorageCleanup.svelte:124-126](../../../../../src/lib/Setting/Pages/Storage/StorageCleanup.svelte#L124-L126), [Button.svelte:37](../../../../../src/lib/UI/GUI/Button.svelte#L37) (토큰 정의: [styles.css:9](../../../../../src/styles.css#L9); 참고: [guiRendering.test.ts:223](../../../../../src/lib/UI/GUI/guiRendering.test.ts#L223)이 오타 클래스를 고정)
  - `src/styles.css:9`는 `--color-selected`(`bg-selected`)를 정의하는데 존재하지 않는 `bg-bg-selected` 클래스를 사용해, 선택된 필터 필 및 `selected={true}` 기본 버튼의 선택 배경색이 적용되지 않는다(`U1`).
- **`W1-D29` (`W1-S3-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [TrafficPanel.svelte:68-74](../../../../../src/lib/Setting/Pages/Advanced/TrafficPanel.svelte#L68-L74), [104-118](../../../../../src/lib/Setting/Pages/Advanced/TrafficPanel.svelte#L104-L118), [132-136](../../../../../src/lib/Setting/Pages/Advanced/TrafficPanel.svelte#L132-L136) (소비자: [trafficMeter.ts:706-728](../../../../../src/ts/diagnostics/trafficMeter.ts#L706-L728))
  - `refresh()`가 요청 시퀀스 번호나 `busy` 가드를 두지 않아, 마운트·`Refresh`·`toggle`에서 시작된 이전 `readTraffic()`이 `clear()` 이후 완료되면 비워진 목록을 삭제 전 행으로 되돌려 덮어쓴다.
- **`W1-D30` (`W1-S3-D5`)** · `P3` · `confirmed` (`w1-skeptic`) — [PluginSettings.svelte:461-474](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L461-L474), [494-502](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L494-L502), [510-520](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L510-L520), [525-535](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L525-L535) (대조: [550](../../../../../src/lib/Setting/Pages/PluginSettings.svelte#L550))
  - 행 헤더 `<div role="button" onclick={() => toggleParams(identity)}>` 내부의 커스텀 링크 `<a>`(`:494`), 업데이트 버튼(`:510`), 활성/비활성 토글 버튼(`:525`, `e.preventDefault()`만 호출)이 `e.stopPropagation()`을 누락해 클릭할 때마다 파라미터 서랍이 의도치 않게 열리거나 닫힌다.
- **`W1-D31` (`W1-S3-D6`)** · `P3` · `confirmed` (`w1-skeptic`) — [PromptPresetSettings.svelte:638-665](../../../../../src/lib/Setting/Pages/PromptPresetSettings.svelte#L638-L665)
  - 프리셋 아이콘 업로드 시 손상·위장 이미지에서 `await img.decode()`(`:653`)가 `try/finally`만 있고 `catch`/`alertError`가 없어 미처리 거부가 발생하며, `canvas.getContext("2d")` 반환값의 null 검사도 빠져 있다(`:646,:659`, `U3`).

##### `W1-S4` (2건)

- **`W1-D32` (`W1-S4-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [PartialEditController.svelte:182-197](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L182-L197), [206-273](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L206-L273), [582-605](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L582-L605), [686-693](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L686-L693), [760-765](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L760-L765), [772-779](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L772-L779)
  - 블록 호버·드래그 선택으로 `document.body`에 플로팅 편집/삭제 버튼이 표시된 상태에서 `blockEditEnabled`/`dragEditEnabled`가 꺼지면(예: 원격 설정 동기화), 뷰포트·호버·드래그 `$effect` 클린업 어느 곳에서도 `hideBlockButton()`/`hideDragButton()`을 호출하지 않아 버튼이 화면에 그대로 남아 클릭 시 기존 `currentHoveredBlock`/`currentDragSelectedText`로 편집·삭제를 실행할 수 있다.
- **`W1-D33` (`W1-S4-D5`)** · `P3` · `confirmed` (`w1-skeptic`) — [Chat.svelte:1240-1259](../../../../../src/lib/ChatScreens/Chat.svelte#L1240-L1259), [Suggestion.svelte:254-263](../../../../../src/lib/ChatScreens/Suggestion.svelte#L254-L263), [688-696](../../../../../src/lib/ChatScreens/Suggestion.svelte#L688-L696)
  - `Chat.svelte:1248-1258`의 `requestRetranslation()`과 `Suggestion.svelte:688-696`의 리롤 확인 핸들러가 `await alertConfirm` 전후 `chatOwnerToken`(및 `Chat.svelte`의 `popupEditorsDestroyed`)을 검사하지 않아 동일 `chaId`/`chatId`로 교체된 수명에 대해 번역·제안 요청이 진행될 수 있다. 또한 `Suggestion.svelte:692`는 `requestSuggestions()`가 `generatingSelectedChat`/`isChatBehind`/`auxRequestRefusal()`로 조기 반환하는 경우에도 먼저 `suggestMessages = []`로 화면 표시 목록을 비워 버린다.

##### `W1-S5` (7건)

- **`W1-D34` (`W1-S5-D10`)** · `P3` · `confirmed, narrower` (`w1-skeptic`) — [RegexList.svelte:33-54](../../../../../src/lib/SideBars/Scripts/RegexList.svelte#L33-L54), [64-69](../../../../../src/lib/SideBars/Scripts/RegexList.svelte#L64-L69), [100-107](../../../../../src/lib/SideBars/Scripts/RegexList.svelte#L100-L107); [SideChatList.svelte:276-280](../../../../../src/lib/SideBars/SideChatList.svelte#L276-L280), [293-303](../../../../../src/lib/SideBars/SideChatList.svelte#L293-L303), [320-325](../../../../../src/lib/SideBars/SideChatList.svelte#L320-L325), [339-342](../../../../../src/lib/SideBars/SideChatList.svelte#L339-L342), [356-364](../../../../../src/lib/SideBars/SideChatList.svelte#L356-L364)
  - `RegexList.svelte:49-50`은 `await sleep(1); createStb();` 전에 `!destroyed && opened === 0`과 `ele` 존재를 확인하지 않아 언마운트·편집 열림 상태에서 Sortable을 재생성할 수 있다. `SideChatList.svelte`는 `:321`에서 화살표 함수 내부 `this.destroy()`가 무음 실패하고, 드래그 중 폴더 목록이 변경되면 `:298`(`folders[folderIdx].id`)에서 `TypeError`가 나거나 `:341`(`chara.chatFolders[folderIdx]`)이 `undefined`를 배열에 넣어 다음 렌더(`:426`)를 깨뜨린다. **좁혀진 범위:** `SideChatList.svelte:278`의 `if (!listEle || !folderEles) return;`가 언마운트 후 `createStb()` 실행 자체는 방어한다.
- **`W1-D35` (`W1-S5-D11`)** · `P3` · `confirmed` (`w1-skeptic`) — [Sidebar.svelte:234-240](../../../../../src/lib/SideBars/Sidebar.svelte#L234-L240), [254](../../../../../src/lib/SideBars/Sidebar.svelte#L254), [308-316](../../../../../src/lib/SideBars/Sidebar.svelte#L308-L316), [369-375](../../../../../src/lib/SideBars/Sidebar.svelte#L369-L375)
  - `inserter`와 `createFolder`가 `getFolderIndex(...)`(미발견 시 `-1` 반환) 결과를 `!== -1`로 검사하지 않고 `order[mainFolderIndex]`/`order[targetFolderIndex]`를 역참조해, 드래그 도중 폴더가 삭제·이동되면 `TypeError`가 발생한다.
- **`W1-D36` (`W1-S5-D12`)** · `P3` · `confirmed` (`w1-skeptic`) — [DevTool.svelte:97](../../../../../src/lib/SideBars/DevTool.svelte#L97), [278](../../../../../src/lib/SideBars/DevTool.svelte#L278)
  - Autopilot JSON 임포트(`:278`)와 `showPreviewBody`(`:97`)가 `JSON.parse`를 `try/catch` 없이 호출해 잘못된 JSON 입력 시 미처리 `SyntaxError`가 발생한다.
- **`W1-D37` (`W1-S5-D13`)** · `P3` · `confirmed` (`w1-skeptic`) — [DropList.svelte:16-28](../../../../../src/lib/SideBars/DropList.svelte#L16-L28), [34-46](../../../../../src/lib/SideBars/DropList.svelte#L34-L46) (소비자: [PromptPresetSettings.svelte:704](../../../../../src/lib/Setting/Pages/PromptPresetSettings.svelte#L704), [shared/presets.ts:658-663](../../../../../shared/presets.ts#L658-L663))
  - `list.length === 1`인 경우(예: `formatingOrder: []` 또는 `["personaPrompt"]`인 임포트 프리셋이 `shared/presets.ts:658-663`을 거쳐 1개 원소로 남는 경우), Up 버튼은 인덱스 `0`과 `1`을 스왑해 `[undefined, x]`를 만들고 Down 버튼은 `0`과 `-1`을 스왑해 `[undefined]`로 오염시킨다.
- **`W1-D38` (`W1-S5-D14`)** · `P3` · `confirmed` (`w1-skeptic`) — [TriggerV2List.svelte:502-532](../../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L502-L532)
  - 모드 복원 `$effect`가 중첩 `setTimeout`(15 ms + 10 ms / 25 ms)을 정리 함수 없이 예약해, 빠른 모드 전환이나 언마운트 시 지연된 타이머가 최신 `selectedIndex`·`selectedTriggerIndex`·`selectedEffectIndex`·`isRestoringMode`를 덮어쓴다.
- **`W1-D39` (`W1-S5-D15`)** · `P3` · `confirmed` (`w1-skeptic`) — [CharConfig.svelte:1362](../../../../../src/lib/SideBars/CharConfig.svelte#L1362), [tts.ts:951-963](../../../../../src/ts/process/tts.ts#L951-L963) (대조: [tts.ts:945-947](../../../../../src/ts/process/tts.ts#L945-L947))
  - `getVOICEVOXVoices()`가 `new URL(...)` 및 `fetch(...)`를 `try/catch` 없이 실행하고 `CharConfig.svelte:1362`의 `{#await getVOICEVOXVoices() then voices}`도 `{:catch}`가 없어, VOICEVOX 서버 연결 실패나 잘못된 URL 설정 시 미처리 거부가 발생한다.
- **`W1-D40` (`W1-S5-D16`)** · `P3` · `confirmed` (`w1-skeptic`) — [Sidebar.svelte:339-347](../../../../../src/lib/SideBars/Sidebar.svelte#L339-L347)
  - `document.querySelector(\`[data-char-id="${characterId}"]\`)`가 `CSS.escape(characterId)`를 생략해 따옴표·백슬래시·대괄호 포함 ID에서 `DOMException: SyntaxError`가 나며, 100 ms `setTimeout`이 언마운트 시 정리되지 않는다.

##### `W1-S6` (7건)

- **`W1-D41` (`W1-S6-D3`)** · `P3` · `confirmed` (`w1-skeptic`) — [OptionalInput.svelte:15-17](../../../../../src/lib/UI/GUI/OptionalInput.svelte#L15-L17), [50-55](../../../../../src/lib/UI/GUI/OptionalInput.svelte#L50-L55)
  - 불리언 모드의 **True** 버튼과 **False** 버튼이 모두 `valToggle = () => { value = !value; }`에 바인딩되어 있어, 이미 `true`일 때 **True**를 누르면 `false`로 뒤집히고 이미 `false`일 때 **False**를 누르면 `true`로 뒤집힌다.
- **`W1-D42` (`W1-S6-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [tag-manager-modal.svelte:51-54](../../../../../src/lib/Others/HypaV3Modal/tag-manager-modal.svelte#L51-L54), [117-124](../../../../../src/lib/Others/HypaV3Modal/tag-manager-modal.svelte#L117-L124), [141-147](../../../../../src/lib/Others/HypaV3Modal/tag-manager-modal.svelte#L141-L147)
  - "Add New Tag" 입력란(`:122`)과 인라인 "Edit Tag" 입력란(`:145`)이 동일한 `tagManagerState.editingTag`에 바인딩되어, 태그 편집 시작 시 추가 입력란에도 값이 복사·동기화되고 추가 입력란에서 `Enter`를 누르면 중복/부분 태그가 추가되면서 인라인 편집 입력이 비워진다.
- **`W1-D43` (`W1-S6-D5`)** · `P3` · `confirmed` (`w1-skeptic`) — [modal-header.svelte:53-73](../../../../../src/lib/Others/HypaV3Modal/modal-header.svelte#L53-L73)
  - `toggleSearch()`가 `await tick()`(`:65`) 이후 `searchState` null 검사 없이 `if (searchState.ref)`(`:67`)에 접근해, `tick()` 대기 중 `searchState`가 `null`로 바뀌면 `TypeError`가 발생한다.
- **`W1-D44` (`W1-S6-D6`)** · `P3` · `confirmed` (`w1-skeptic`) — [PlaygroundMCP.svelte:16](../../../../../src/lib/Playground/PlaygroundMCP.svelte#L16), [18-22](../../../../../src/lib/Playground/PlaygroundMCP.svelte#L18-L22), [39-46](../../../../../src/lib/Playground/PlaygroundMCP.svelte#L39-L46)
  - `toolInputs`가 빈 객체 `{}`로 초기화되는데 Execute 클릭 핸들러(`:42`)가 `try/catch` 없이 `JSON.parse(toolInputs[tool.name])`를 호출해 빈 입력이나 잘못된 JSON에서 미처리 `SyntaxError`를 던지며, `refresh()`(`:18-22`)도 오류·중복 실행 가드가 없다.
- **`W1-D45` (`W1-S6-D7`)** · `P3` · `confirmed` (`w1-skeptic`) — [PlaygroundSubtitle.svelte:253-255](../../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L253-L255), [421](../../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L421), [536-547](../../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L536-L547), [617](../../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L617), [641](../../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L641)
  - (1) Whisper 모드(`:421`)가 LLM 모드(`:253-255`)와 달리 비디오·비-WAV 오디오에도 `data:audio/wav;base64,...` MIME 타입을 하드코딩해 `<video src={fileB64}>` 미리보기가 깨진다. (2) `webVttToSrt()`(`:542-544`)가 모든 빈 줄 구분 블록에 `" --> "`가 있다고 가정해 `NOTE` 주석이나 비정형 큐가 있으면 SRT 다운로드 시 `end.replace(...)`에서 `TypeError`가 발생한다.
- **`W1-D46` (`W1-S6-D8`)** · `P3` · `confirmed` (`w1-skeptic`) — [RealmMain.svelte:46-53](../../../../../src/lib/UI/Realm/RealmMain.svelte#L46-L53), [107-110](../../../../../src/lib/UI/Realm/RealmMain.svelte#L107-L110), [218-222](../../../../../src/lib/UI/Realm/RealmMain.svelte#L218-L222), [248-259](../../../../../src/lib/UI/Realm/RealmMain.svelte#L248-L259) (소비자: [alert.ts:461-475](../../../../../src/ts/alert.ts#L461-L475))
  - (1) URL/ID 임포트에서 `alertInput` 취소(`""`) 시에도 `downloadRisuHub("")`를 호출하고, `"http"`로 시작하는 잘못된 URL은 `new URL(input)`(`:250`)에서 미처리 `TypeError`를 던진다. (2) `getHub()`에 지연 응답 취소·시퀀스 가드가 없어 빠른 검색·정렬·페이지 전환 시 구 응답이 최신 `charas`를 덮어쓰며, NSFW 토글(`:107-110`)은 `page = 0`을 초기화하지 않는다. (3) Menu 모달 카드(`:222`)에 `stopPropagation()`이 없어 내부 클릭 시 메뉴가 닫힌다.
- **`W1-D47` (`W1-S6-D9`)** · `P3` · `confirmed` (`w1-skeptic`) — [RealmPopUp.svelte:28-36](../../../../../src/lib/UI/Realm/RealmPopUp.svelte#L28-L36), [81-104](../../../../../src/lib/UI/Realm/RealmPopUp.svelte#L81-L104) (대조: [115](../../../../../src/lib/UI/Realm/RealmPopUp.svelte#L115), [RealmBlockedCreators.svelte:28](../../../../../src/lib/UI/Realm/RealmBlockedCreators.svelte#L28))
  - 배경 오버레이가 `onclick={() => { openedData = null; }}`(`:32-34`)을 받으면서 내부 다이얼로그 카드(`:36`)와 감정/에셋/로어 배지 버튼(`:81-104`) 모두 `e.stopPropagation()`을 호출하지 않아, 본문 텍스트 선택·여백 클릭·배지 클릭 시 팝업이 즉시 닫힌다.

##### `W1-S7` (2건)

- **`W1-D48` (`W1-S7-D3`)** · `P3` · `confirmed` (`w1-skeptic`) — [StructuredMemoryPanel.svelte:603-627](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L603-L627), [661-690](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L661-L690), [728-745](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L728-L745) (대조: [747-760](../../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L747-L760))
  - `pressChoice`(`pressDecline`·`pressReset`·`pressAbandon`)와 `pressRun`이 `await alertConfirm`/`await run` 이후 `mounted`, `identity === chatIdentity`, `readOnly`/`taskLive` 재검사를 생략하고 `refresh += 1`을 실행해, 확인 중 채팅 전환·언마운트·읽기 전용 전환이 발생해도 기존 `ref`로 변이 요청을 보내고 현재 마운트된 채팅에 불필요한 `refresh`를 유발한다.
- **`W1-D49` (`W1-S7-D4`)** · `P3` · `confirmed` (`w1-skeptic`) — [TimelineTab.svelte:469-496](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L469-L496) (대조: [TimelineTab.svelte:394-398](../../../../../src/lib/Others/StructuredMemory/TimelineTab.svelte#L394-L398), [FactsTab.svelte:257](../../../../../src/lib/Others/StructuredMemory/FactsTab.svelte#L257); 생산자: [structuredMemory.svelte.ts:2185-2208](../../../../../src/ts/process/structuredMemory.svelte.ts#L2185-L2208), [server/src/routes/structuredMemory.ts:1382-1384](../../../../../server/src/routes/structuredMemory.ts#L1382-L1384))
  - `readStory()`가 `readCoverage(0)` 완료와 스토리 조회 사이 라이터 커밋으로 메모리 리비전이 올라 HTTP 409(`{ outcome: "refused", reason: "changed" }`)가 반환될 때 `readCoverage`/`FactsTab.load`와 달리 리셋 후 재시도하지 않고 `storyRevision = null`, `storyFailure = ...`로 영구 실패 상태에 남아, 수동 새로고침 전까지 Read 요약과 구버전 챕터 감지가 비활성화된다.

---

## 확정 비효율 (9건: `High` 0건, `Med` 9건)

### `High` 비효율 (0건)

Wave 1에서는 확정된 `High` 등급 비효율이 없다. 원 제안 `High` 2건 중 `W1-S5-E1`(`RegexData.svelte`)은 `TextAreaInput`의 기본 `optimaizedInput = true` 스로틀링이 확인되어 기각(`Refuted`)되었고, `W1-S7-E1`(`MemoryRelationshipGraph.svelte`)은 무관한 `focusId` 변경 시 재계산되지 않음이 프로브로 확인되어 `Med`(`W1-E1`)로 하향되었다.

---

### `Med` 비효율 (9건)

- **`W1-E1` (`W1-S7-E1`)** · `Med` (High에서 하향) · `confirmed, narrower` (`w1-refuter-1`) — [MemoryRelationshipGraph.svelte:137-159](../../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L137-L159), [relationshipGraph.ts:280-319](../../../../../src/lib/Others/StructuredMemory/relationshipGraph.ts#L280-L319), [RelationshipsTab.svelte:37-72](../../../../../src/lib/Others/StructuredMemory/RelationshipsTab.svelte#L37-L72), [90](../../../../../src/lib/Others/StructuredMemory/RelationshipsTab.svelte#L90)
  - **원인 및 흐름:** `rebuild()`가 `keepLayout` 일치 여부를 확인(`:141-151`)하기 **전에** 무조건 `buildRelationshipGraph()`를 호출해 180틱 × $V(V-1)/2$ 동기 `Math.hypot` 반발력 시뮬레이션($O(V^2)$, 페이지 수 $V$ 상한 없음)을 끝까지 실행한 뒤, `keepLayout === true`이면 계산한 모든 `(node.x, node.y)`를 `prior.x`/`prior.y`로 덮어써 폐기한다.
  - **프로브 (`w1-refuter-1`, `w1s7e1.probe.svelte.test.ts` 1/1 통과) 및 하향 사유:** `RelationshipsTab.svelte:90`의 인라인 `resolveMeta`는 Svelte 5에서 무관한 `focusId` 변경 시 `rebuild()`를 재실행하지 않음(`focusBuilds === 0`). 반면 토폴로지 변경 없는 데이터 새로고침/필터 토글에서는 `refreshBuilds === 1` 및 $\ge 180 \times V(V-1)/2$회 `Math.hypot` 호출 후 좌표가 전량 폐기되므로 `Med`로 하향.

- **`W1-E2` (`W1-S4-E2`)** · `Med` · `confirmed` (`w1-skeptic`) — [PartialEditController.svelte:608-694](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L608-L694), [697-766](../../../../../src/lib/ChatScreens/PartialEditController.svelte#L697-L766)
  - **원인 및 영향:** `blockEditEnabled` 또는 `dragEditEnabled` 활성 시 뷰포트 상하 300 px 이내의 **모든** 메시지 행(`PartialEditController` 인스턴스)이 각자 전역 `document` `mousemove`(각 행별 RAF + `document.elementFromPoint`), 캡처 `scroll`(최대 2중), `selectionchange`(각 행별 150 ms 타이머 + `getBoundingClientRect`), `mousedown` 리스너를 등록해, 포인터 이동·스크롤 핫패스 비용이 가시 행 수에 비례해 선형 증가한다(문서 수준 단일 위임으로 축소 가능; 플로팅 버튼 DOM 자체는 인스턴스별 생성).

- **`W1-E3` (`W1-S5-E2`)** · `Med` · `confirmed` (`w1-skeptic`) — [SideChatList.svelte:426](../../../../../src/lib/SideBars/SideChatList.svelte#L426), [432](../../../../../src/lib/SideBars/SideChatList.svelte#L432), [579](../../../../../src/lib/SideBars/SideChatList.svelte#L579), [696](../../../../../src/lib/SideBars/SideChatList.svelte#L696), [chatFolders.ts:7-15](../../../../../src/lib/SideBars/chatFolders.ts#L7-L15)
  - **원인 및 영향:** 폴더 `{#each}`마다 `chats.filter(chat => chatFolderOf(chat, folders)?.id === folder.id)`로 내부 `.find()` 포함 $O(F^2 \times C)$ 스캔을 수행하고, 폴더 내 채팅 행마다 `chats.indexOf(chat)`($O(C^2)$)과 루트 목록의 `chatFolderOf`($O(C \times F)$) 및 필터링 `chatShown` 내 중복 조회를 매 렌더마다 반복한다. `$derived` 사전 그룹화·인덱스 맵으로 $O(C + F)$로 축소 가능.

- **`W1-E4` (`W1-S5-E3`)** · `Med` · `confirmed` (`w1-skeptic`) — [Sidebar.svelte:175-227](../../../../../src/lib/SideBars/Sidebar.svelte#L175-L227) (소비자: [util.ts:231-239](../../../../../src/ts/util.ts#L231-L239))
  - **원인 및 영향:** 단일 `$effect`가 `settings.ui.roundIcons`(`:224-226`)와 모든 캐릭터의 `name`/`image`/`trashTime`·폴더 메타데이터를 함께 구독해, `roundIcons` 토글이나 캐릭터 이름 한 글자 입력마다 전체 카탈로그의 `getCharacterIndexObject()`·`newCharImages` 배열을 처음부터 재구성하고 `lodash/isEqual`로 전체 심층 비교한다.

- **`W1-E5` (`W1-S5-E4`)** · `Med` · `confirmed` (`w1-skeptic`) — [LoreOverrideList.svelte:174-194](../../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L174-L194), [204-216](../../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L204-L216), [300-303](../../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L300-L303), [482-483](../../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L482-L483)
  - **원인 및 영향:** 재귀 `{#snippet rows}` 템플릿이 모든 폴더 행마다 `changedIds(book).length`와 `entriesOn(book).length`를 직접 호출하고 두 함수 각각 `membersOf([book.key])`를 처음부터 재탐색하므로, 중첩 폴더와 항목이 많은 로어북에서 오버라이드 상태가 바뀔 때마다 모든 폴더·하위 항목을 중복 순회한다.

- **`W1-E6` (`W1-S7-E2`)** · `Med` · `confirmed` (`w1-skeptic`) — [MemoryRelationshipGraph.svelte:84-94](../../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L84-L94), [217-224](../../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L217-L224), [433](../../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L433), [456](../../../../../src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte#L456)
  - **원인 및 영향:** 간선 호버/선택(`activePair` 설정) 시 노드 루프가 각 노드마다 `nodeOpacity(node)`를 두 번(`:433`, `:456`) 호출하며 매 호출에서 `graph.pairs.find(...)`를 선형 실행해 포인터 호버마다 $2 \times V \times P$ 스캔이 발생한다. `counterparties`(`:84-94`)도 매 선택·갱신마다 전체 이벤트를 평탄화·정렬한 뒤 `graph.pairs.some(...)`로 선형 필터링한다.

- **`W1-E7` (`W1-S7-E3`)** · `Med` · `confirmed` (`w1-skeptic`) — [FactsTab.svelte:792-793](../../../../../src/lib/Others/StructuredMemory/FactsTab.svelte#L792-L793), [MemoryFactMatrix.svelte:116-146](../../../../../src/lib/Others/StructuredMemory/MemoryFactMatrix.svelte#L116-L146) (한도: [shared/structuredMemory.ts:345](../../../../../shared/structuredMemory.ts#L345))
  - **원인 및 영향:** 목록 뷰(`ROWS_AT_ONCE = 200`)와 달리 매트릭스 뷰는 페이징·가상화 없이 전체 `filtered`(최대 `factsPerChat = 256`) × 모든 캐릭터 열 `columns`를 동기 `<table>` 셀로 한꺼번에 렌더(예: 100명 기준 25,600개 `<td>`)하고 행마다 `holderStances(fact)` `Map`을 새로 할당한다.

- **`W1-E8` (`W1-S7-E4`)** · `Med` · `confirmed` (`w1-skeptic`) — [ThreadsTab.svelte:144-148](../../../../../src/lib/Others/StructuredMemory/ThreadsTab.svelte#L144-L148), [shared/eligibleHistory.ts:14-32](../../../../../shared/eligibleHistory.ts#L14-L32)
  - **원인 및 영향:** 마지막 유효 메시지 ID 하나(`.at(-1)?.chatId`)만 얻기 위해 채팅 `messages`가 갱신될 때마다 `eligibleHistory(messages)`를 호출해 `allBefore` 마커가 없는 긴 채팅 전체를 역순 복사·배열 할당·`reverse()` 한다(역순 첫 유효 행만 찾는 단순 루프로 $O(1)$ 처리 가능).

- **`W1-E9` (`W1-S7-E5`)** · `Med` · `confirmed` (`w1-skeptic`) — [PagesTab.svelte:1482-1507](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1482-L1507) (특히 [1493](../../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1493))
  - **원인 및 영향:** `overBudgetOnly` 필터에서 현재 페이지의 예산 초과가 해소될 때마다 `pages.slice(position + 1).find(({ id }) => filtered.some((row) => row.id === id))`가 상한 없는 `contents.pages`와 `listedPages`에 대해 $O(P \times F)$ 중첩 선형 탐색을 수행한다(`Set` 조회로 $O(P)$ 축소 가능).

---

## 반증/기각 및 기등록 제외 항목 요약

### 반증/기각 항목 (`Refuted`, 5건)

추후 감사에서 동일 가설을 중복 추적하지 않도록 반증 근거와 프로브 결과를 기록한다.

1. **`W1-S3-E1`** (제안 `Med` → **`refuted`**, `w1-skeptic`, 계약·테스트 대조) — `PluginSettings.svelte:507-508`의 `checkPluginUpdate`가 실패·헤더 누락 응답을 캐시하지 않는다는 주장:
   - **반박 근거:** [plugins.svelte.ts:84](../../../../../src/ts/plugins/plugins.svelte.ts#L84) 주석(`"A remounted row can reuse a valid version check. Never cache failures or missing headers."`), [docs/structure/plugin-sandbox.md:71](../../../../structure/plugin-sandbox.md#L71), 그리고 단위 테스트 [plugins.test.ts:305-310](../../../../../src/ts/plugins/plugins.test.ts#L305-L310)(`"retries an unreadable update header on the next check"`)가 실패·헤더 누락 재시도를 명시적·의도적 계약으로 고정하고 있다.

2. **`W1-S4-E1`** (제안 `Med` → **`refuted`**, `w1-skeptic`, DOM 명세 대조) — `Chats.svelte:435-442`가 매 터치마다 형제 `touchend`/`touchcancel` 리스너를 1개씩 영구 누적 누수한다는 주장:
   - **반박 근거:** [Chats.svelte:427](../../../../../src/lib/ChatScreens/Chats.svelte#L427)의 `lifted`는 `scroller` 마운트당 1회 생성되는 동일 함수 참조이며, `:440`의 `addEventListener(end, lifted, { passive: true, once: true })`는 동일한 `(type, callback, capture)` 튜플을 전달한다. DOM `EventTarget.addEventListener` 표준은 중복 튜플을 제거하므로 동일 요소에 반복 터치해도 리스너가 누적되지 않으며, 서로 다른 터치 대상 DOM 노드당 최대 1개의 휴면 리스너만 노드 언마운트/GC 전까지 존재한다.

3. **`W1-S5-D2`** (제안 `P2` → **`refuted`**, `w1-refuter-2`, Vitest 프로브) — `CharConfig.svelte:1361-1379`에서 VOICEVOX `"None"` 선택 시 `speaker = "None"`이 되어 `JSON.parse` 크래시가 난다는 주장:
   - **반박 근거:** Svelte 5는 `<option {value}>`([OptionInput.svelte:12](../../../../../src/lib/UI/GUI/OptionInput.svelte#L12))를 `$.set_value(option, null)`로 컴파일해 `option.__value = null` 및 `option.value = ""`을 설정하며 `"None"` 문자열을 쓰지 않는다. `"None"` 선택 시 `voicevoxConfig.speaker`는 `null`(falsy)이 되어 `:1371`의 `{#if}`가 `JSON.parse`를 건너뛴다(`CharConfig.svelte:1361`이 유일한 쓰기 경로이며 카드에서도 제외됨: [shared/characterVersions.ts:112](../../../../../shared/characterVersions.ts#L112)).
   - **프로브 (`w1RefuteCharConfig.probe.test.ts` 통과):** `{ hasValueAttr: true, domValue: "", svelteInternalValue: null, speakerAfterNone: null, errorName: null }` 확인.

4. **`W1-S5-E1`** (제안 `High` → **`refuted`**, `w1-refuter-2`, Vitest 프로브) — `RegexData.svelte:91-105,180-186`이 `optimaizedInput` 미지정으로 `editdisplay` `OUT` 매 키 입력마다 `flushResources()`와 `ReloadGUIPointer++`를 실행한다는 주장:
   - **반박 근거:** [TextAreaInput.svelte:74](../../../../../src/lib/UI/GUI/TextAreaInput.svelte#L74)의 기본값은 `optimaizedInput = true`이며 `:273-278`이 `if (inpa++ > 10)`으로 스로틀링하므로, `onInput()`은 매 키 입력이 아니라 **12키 입력마다 1회** 및 `change`/블러 시에만 실행된다.
   - **프로브 (`w1RefuteScripts.probe.test.ts` 통과):** 15회 연속 입력에서 누적 `flushResources` 호출 횟수 `[0,0,0,0,0,0,0,0,0,0,0,1,1,1,1]`(`ReloadGUIPointer` +1) 및 `change` 시 +1 확인.

5. **`W1-S6-D1`** (제안 `P2` → **`refuted`**, `w1-refuter-1`, Vitest 프로브) — `HypaV3Modal/modal-summary-item.svelte:193-250`의 `toggleReroll` / `getMessageFromChatMemo`가 `Promise.all` 대기 중 채팅 전환 시 타 채팅 메시지를 섞어 요약한다는 주장:
   - **반박 근거:** `isOrphan()`(`:195`), `summarizeRef = currentChatRef()`(`:199`), `chatMemos.map(...)` 내부의 모든 `getMessageFromChatMemo`(`:227-247`)와 `processRegexScript`(`utils.ts:124-126`)의 `effectiveCharacter()`·`captureTransform(msgIndex)` 읽기는 첫 번째 실제 중단점(`await serverProcessScript`) 이전에 **단일 동기 호출 스택에서 전부 완료**되므로 채팅 전환이나 메시지 삭제가 끼어들 수 없다. 또한 채팅 전환 시 [HypaV3Modal.svelte:170-184,1190](../../../../../src/lib/Others/HypaV3Modal.svelte#L170-L184)이 새 `rowKey`로 `ModalSummaryItem`을 언마운트해 `:191`의 `$effect` 클린업이 `rerollRequest.abort()`를 호출하므로 `:216`에서 `summarize(...)` 호출도 차단된다.
   - **프로브 (`w1s6d1.probe.test.ts` 2/2 통과):** 지연된 `serverProcessScript` 중 `chatB` 전환 시 언마운트+abort로 `summarize` 호출 0회, `removeMessages`로 `m1` 삭제 시에도 예외 없이 사전 캡처된 `chatA` 메시지가 정상 전달됨을 검증.

---

### 기등록/문서화 제외 항목 (`Already Recorded`)

아래 항목들은 각 샤드 완독 중 확인되었으나 이미 [`docs/backlog/found-issues.md`](../../../../backlog/found-issues.md), [`docs/backlog/known-issues.md`](../../../../backlog/known-issues.md), 또는 담당 가이드 `Known Hazards`에 추적·문서화되어 있어 중복 후보에서 사전 제외했다.

- **`W1-S1`:** `botpreset.svelte:686-688` `importPreset()` 미처리 거부 (`found-issues.md` — _Malformed prompt presets reach the global rejection handler_).
- **`W1-S2`:** `MemorySettings.svelte:985-1048` 관계 한도 프리셋 전환 경합 (`found-issues.md` — _An unfinished relationship limit can apply to another preset_); `ApiKeysSettings.svelte:122` 공백 전용 초기 키 (`found-issues.md` — _A whitespace-only named API key appears bound but requests refuse it_).
- **`W1-S3`:** `StorageCleanup.svelte` 2,000건 초과 고아 인레이 숨김 (`found-issues.md`), `PromptSettings.svelte` `cot` 툴바·행 선택기 불일치 (`found-issues.md`), `PluginSettings.svelte` TypeScript 플러그인 업데이트 미컴파일 (`found-issues.md`), `UserSettings.svelte` `exportAsDataset` 핀 채팅 무시 (`found-issues.md`), `PromptSettings.svelte` 비추적 CBS 토큰 계산 및 `RequestInterceptionSettings.svelte` 팝업 초안·드래그 인덱스 제한 (`settings-i18n.md` Known Hazards).
- **`W1-S4`:** `ChatScreen.svelte:39-47,82,99` 비반응형 `externalStyles` (`found-issues.md`), `PartialEditController.svelte:380-382,928-933` 재개봉 시 구 `textExpectation` 재사용 (`found-issues.md`), `Suggestion.svelte` 후보 전환/마지막 메시지 편집 후 이전 제안 유지 (`found-issues.md`).
- **`W1-S5`:** `DevTool.svelte:308-321` Autopilot 과거 윈도우 append (`found-issues.md`), `LoreBookData.svelte:285-291` / `LoreBookList.svelte:794-799` 중첩 폴더 삭제 시 숨은 하위 항목 활성 잔류 (`found-issues.md`), `LoreEntryFields.svelte` 동기 `tokenCountInput` (`lorebook-editor.md` Gotchas).
- **`W1-S6`:** `HypaV3Modal/modal-footer.svelte` 비활성 메시지 다음 요약 대상 오표시 (`found-issues.md`), `PlaygroundDocs.svelte` 날짜·주석 예제 오류 (`found-issues.md`), `PlaygroundTranslation.svelte` 일괄 번역 입력 변경 경합 (`found-issues.md`), `PromptDataItem.svelte` `cot` 선택기 누락 (`found-issues.md`), `CheckInput.svelte` 키보드 포커스 불가 (`found-issues.md`), `SecretInput.svelte` 공백 키 허용 (`found-issues.md`), `branches.ts` / `AlertComp.svelte` 인사말 노드 빈 미리보기 (`found-issues.md`).
- **`W1-S7`:** `FactsTab.svelte` 서버 롤백 시 `sceneParticipants` 누락 (`found-issues.md`), `PagesTab.svelte` `keepAll` 확인 문구 누락 및 `purgePage` 리비전 변경 (`found-issues.md`), `TimelineTab.svelte` 쉼표 포함 ID 분할 (`found-issues.md`), `ThreadsTab.svelte` 이름 변경 덮어쓰기 (`found-issues.md`), `CoverageTab`/`TimelineTab` 관련 문서화 제한 (`structured-memory/panel.md` Known Hazards).
