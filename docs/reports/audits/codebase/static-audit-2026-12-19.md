# 고위험 영역 정적 감사 보고서 — 2026-12-19

- **감사 대상 커밋:** `a7ccbbc3c` (`fix(prompt): budget merged lore snapshots consistently in structured memory`, 브랜치 `dev`)
- **감사 일자:** `2026-12-19`
- **선행 감사 기준:** [2026-12-10 전체 소스 정적 감사](static-audit-2026-12-10.md) 이후 반영된 대규모 변경과 4개 고위험 영역을 집중 재감사
- **감사 렌즈:** 결함(`P1` / `P2` / `P3`) 및 효율성(`High` / `Med` / `Low`)만 포함 (**Dead code 제외**)
- **감사 대상 트랙 (4개):**
  - **Track 1 (`DATA`)**: 데이터 영속성, 동시성/동기화, 윈도우드 `chatStore`, 초안 복구, 서버 리소스/히스토리/백업 (`persistence`, `resource-sync`, `live-updates`, `live-update-feed`, `chat-store`, `chat-checkpoints`, `chat-history`, `draft-recovery`, `server-resources`, `server-backups`)
  - **Track 2 (`SEC`)**: 보안 경계, 샌드박스, SSRF/프록시, 자격 증명 격리, HTML/CSS 새니타이징, Safe Boot, Lua/Trigger `lowLevelAccess`, Plugin v3, MCP, 진단 로그 (`cbs-rendering/display`, `app-shell`, `scripts-triggers`, `plugin-sandbox`, `plugin-storage`, `plugin-data-access`, `plugin-chat-instances`, `mcp`, `llm-credentials`, `self-host-server`, `diagnostics`)
  - **Track 3 (`GEN`)**: 서버 생성 잡, 프롬프트/로어북 캐시 스냅샷·리트리밍, 메모리 시스템(HypaV3·Structured Memory), OOC 세션, 토크나이저/임베딩 (`server-generation`, `chat-pipeline`, `ooc-session`, `memory`, `structured-memory`, `tokenizers`, `embeddings`, `network-jobs`)
  - **Track 4 (`CLI`)**: 클라이언트 `await` 경계 식별자 유지(`U4`/`U5`), 스트리밍/CBS 렌더링, 번역, LLM 모델 라우팅·어댑터·재시도·응답 파싱 (`llm-requests`, `cbs-rendering/runtime`, `cbs-rendering/transforms`, `chat-screen`, `chat-transcript`, `characters-modules`, `lorebook-editor`, `settings-i18n`, `translation`, `media-aux`, `ui-theming`)

## 방법 및 스웜 구성

이번 감사는 메인 워크스페이스를 읽기 전용으로 유지하면서 독립 격리 워크트리에서 프로브 검증을 수행하는 Swarm 구조로 진행했다.

- **Finders (Helium High, 읽기 전용 4트랙):** `finder-data`(서브 헬퍼 3명 `audit-srv-store`, `audit-history-bkp`, `audit-draft-rec` 병렬 투입 후 통합), `finder-sec`, `finder-gen`, `finder-client`. 각 트랙은 [`STRUCTURE.md`](../../../../STRUCTURE.md) 불변식, 담당 가이드의 `Known Hazards`, [`docs/backlog/known-issues.md`](../../../backlog/known-issues.md), [`docs/backlog/found-issues.md`](../../../backlog/found-issues.md)를 선확인해 기존 추적 항목 중복을 배제했다.
- **Skeptic (Neon XHigh, 백로그 게이트키퍼·트리아지·P3/Med/Low 검증·보고서 작성):** 실시간으로 접수된 `P1`/`P2`/`High` 후보를 백로그·가이드·소비자 코드 기준으로 트리아지하여 13건 전량을 두 Refuter에게 분배했고, 보류된 `P3`/`Med`/`Low` 45건 전량을 소스·소비자·가이드 대조로 직접 검증했다.
- **Refuters (Neon XHigh, 격리 `share` 워크스페이스 2명):** `refuter-1`(서버/스토리지/생성/메모리/LLM 어댑터 6건)과 `refuter-2`(클라이언트/보안/프록시/새니타이저/스냅샷 7건)가 임시 `*.probe.test.ts` Vitest 프로브를 실제 모듈과 라우트에 대해 작성·실행한 뒤(네트워크/외부 경계는 `V7`에 따라 목 처리), 프로브 삭제 및 `git status --short` 클린 상태를 확인했다.

### 등급 및 판정 기준

[2026-12-10 정적 감사](static-audit-2026-12-10.md)의 기준을 그대로 따른다.

- **결함(Defects):**
  - **`P1`**: 데이터 손실·손상, 보안 경계 우회(XSS/SSRF/비밀 유출), 또는 일반 사용자 경로에서의 오동작·잘못된 결과
  - **`P2`**: 현실적 경로에서의 정확성·가용성·영속성·권한·예산·재시도 결함
  - **`P3`**: 좁은 경계 조건·신뢰성·계약 불일치 또는 방어 심화(defense-in-depth) 결함
- **효율성(Efficiency):**
  - **`High`**: 세션당 반복 실행되는 경로에서 채팅 길이·레코드 수·페이로드 크기에 따라 증가하는 낭비(예: $O(N^2)$, 불필요한 전체 채팅 로드) 또는 매번 불필요한 네트워크 왕복·모델 호출·전체 테이블 스캔을 유발하는 경우
  - **`Med`**: 세션당 수회 발생하는 스케일링 낭비, 또는 핫패스의 상수 크기 낭비
  - **`Low`**: 드문 경로의 낭비 또는 작은 상수 크기 낭비
- **판정(Verdicts):** `confirmed`(원 주장 그대로 확인), `confirmed, narrower`(결함은 실재하나 조건·영향이 원 제목/주장보다 좁음), `already recorded`(기존 백로그·가이드 제한사항·중복), `refuted`(반박·미채택)

## 요약 표

총 **58건**의 후보가 제기되어 **56건**이 채택(kept)되고 **2건**이 반박(refuted)되었다. 기등록(`already recorded`) 및 중복 탈락은 0건이다. 채택된 56건은 **결함 35건**(`P1` 1, `P2` 8, `P3` 26)과 **효율성 21건**(`High` 0, `Med` 9, `Low` 12)으로 구성된다.

### 트랙별 집계 (채택 기준)

| 트랙             | 제출   | 채택   | 미채택(Refuted) | P1    | P2    | P3     | High  | Med   | Low    |
| ---------------- | ------ | ------ | --------------- | ----- | ----- | ------ | ----- | ----- | ------ |
| Track 1 (`DATA`) | 24     | 24     | 0               | 0     | 2     | 9      | 0     | 5     | 8      |
| Track 2 (`SEC`)  | 12     | 11     | 1               | 1     | 1     | 7      | 0     | 1     | 1      |
| Track 3 (`GEN`)  | 8      | 8      | 0               | 0     | 1     | 4      | 0     | 2     | 1      |
| Track 4 (`CLI`)  | 14     | 13     | 1               | 0     | 4     | 6      | 0     | 1     | 2      |
| **합계**         | **58** | **56** | **2**           | **1** | **8** | **26** | **0** | **9** | **12** |

### 판정 및 검증 주체별 집계

| 구분                         | 대상   | `confirmed` | `confirmed, narrower` | `refuted` | `already recorded` | 등급 조정           |
| ---------------------------- | ------ | ----------- | --------------------- | --------- | ------------------ | ------------------- |
| `refuter-1` (프로브 검증)    | 6      | 2           | 4                     | 0         | 0                  | `GEN-D2` (P2 → P3)  |
| `refuter-2` (프로브 검증)    | 7      | 5           | 0                     | 2         | 0                  | `DATA-D2` (P2 → P3) |
| `skeptic` (소스·소비자 검증) | 45     | 39          | 6                     | 0         | 0                  | 없음                |
| **전체 합계**                | **58** | **46**      | **10**                | **2**     | **0**              | **2건 하향**        |

- 결함 37건 판정: `confirmed` 28건, `confirmed, narrower` 7건(`DATA-D11`, `SEC-D4`, `SEC-D8`, `GEN-D1`, `GEN-D2`, `CLI-D1`, `CLI-D4`), `refuted` 2건(`SEC-D3`, `CLI-D3`).
- 효율성 21건 판정: `confirmed` 18건, `confirmed, narrower` 3건(`DATA-E3`, `DATA-E12`, `SEC-E1`), `refuted` 0건.

---

## P1 결함 (1건)

### `SEC-D1` · `P1` · `confirmed` (`refuter-2`) — 플러그인 `/proxy`·`/proxy2` SSRF 가드의 DNS 리바인딩 TOCTOU 및 IPv6/IPv4 차단 목록 누락

- **위치:**
  - [server/src/http/pluginProxyGuard.ts:22-64](../../../../server/src/http/pluginProxyGuard.ts#L22-L64), [84-96](../../../../server/src/http/pluginProxyGuard.ts#L84-L96), [120](../../../../server/src/http/pluginProxyGuard.ts#L120)
  - [shared/localNetwork.ts:136-147](../../../../shared/localNetwork.ts#L136-L147), [202-255](../../../../shared/localNetwork.ts#L202-L255)
  - 소비자: [server/src/routes/proxy.ts:571-587](../../../../server/src/routes/proxy.ts#L571-L587), [633-636](../../../../server/src/routes/proxy.ts#L633-L636), [src/ts/plugins/apiV3/v3.svelte.ts:1504](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L1504) (대조: [server/src/lua/egress.ts:42-96](../../../../server/src/lua/egress.ts#L42-L96), [187-244](../../../../server/src/lua/egress.ts#L187-L244))
- **위반 불변식:** [self-host-server.md](../../../structure/self-host-server.md) Invariants (`registerProxyRoutes`의 `allowPluginPrivateNetwork` 기반 `/proxy2` SSRF 강제), [plugin-sandbox.md](../../../structure/plugin-sandbox.md) Invariants (`risuFetch`/`nativeFetch` 제한 네트워크 차단)
- **트리거 및 호출 체인:**
  1. **DNS 리바인딩 TOCTOU:** `allowPrivateNetwork`가 기본 비활성인 상태에서 `risu-plugin-fetch: 1` 요청이 `server/src/routes/proxy.ts:578` → `fetchWithPluginProxyGuard` → `validatePluginProxyTarget`으로 진입한다. `validatePluginProxyTarget`은 `dnsLookup(bareHost, { all: true })`로 모든 IP를 조회하고 `isRestrictedNetworkHost(ip)`를 통과하면 검증된 IP 목록을 버린 채 `URL`만 반환한다. 이어 `fetchWithPluginProxyGuard`([pluginProxyGuard.ts:90-96](../../../../server/src/http/pluginProxyGuard.ts#L90-L96))가 `dispatcher`나 IP 핀닝 없이 `fetchImpl(currentUrl.href, ...)`를 호출하므로 실제 연결 시 `globalThis.fetch`가 DNS를 다시 해석한다(모든 3xx 리다이렉트 홉에도 동일). Lua egress의 `pinnedHttpsFetch`([egress.ts:187-244](../../../../server/src/lua/egress.ts#L187-L244))와 달리 커스텀 `lookup` 핀닝이 없다.
  2. **IPv6/IPv4 특수 대역 누락:** `shared/localNetwork.ts`의 `isRestrictedNetworkHost`가 6to4(`2002::/16`), 로컬 용도 NAT64(`64:ff9b:1::/48`), 벤치마킹(`198.18.0.0/15`), Teredo/IETF(`2001::/23`), discard(`100::/64`), 문서화(`3fff::/20`), SRv6(`5f00::/16`)를 차단하지 않는다(모두 `server/src/lua/egress.ts:42-96`의 `isBlockedAddress`에서는 차단됨).
- **전제 조건:** 기본 설정(`allowPrivateNetwork` 비활성)의 셀프호스트 서버에서, 플러그인이 공격자 도메인에 fetch 동의를 받았거나(또는 동의된 공개 호스트가 공격자 도메인으로 3xx 리다이렉트 — 리다이렉트 시 호스트별 동의는 재검사되지 않음) IPv6 전환 리터럴 주소를 요청할 수 있는 경우. 인터넷 노출 서버에서 플러그인이 서버 측 루프백·사설망·클라우드 메타데이터(`169.254.169.254`)에 도달할 수 있다.
- **Refuter 프로브 (`refuter-2`):** `pnpm --silent test:agent --no-rerun server/src/tests/secD1.probe.test.ts` (2개 테스트 통과 후 삭제):
  1. `/proxy2` (`risu-plugin-fetch: 1`)가 1차 DNS 응답(`93.184.216.34`)으로 검증을 통과한 뒤 `dispatcher`/핀닝 없이 `fetchImpl`을 호출했고, 2차 조회에서 `169.254.169.254`로 재해석되어 불활성 마커와 함께 HTTP 200을 반환함을 확인.
  2. 누락 주소 9종(`2002:7f00:0001::`, `2002:a9fe:a9fe::`, `64:ff9b:1::127.0.0.1`, `64:ff9b:1::a9fe:a9fe`, `198.18.0.1`, `2001::1`, `100::1`, `3fff::1`, `5f00::1`) 모두 `isRestrictedNetworkHost === false`인 반면 `isBlockedAddress === true`임을 확인했고, 리터럴 `http://[64:ff9b:1::a9fe:a9fe]/probe` 및 DNS AAAA 응답 모두 `validatePluginProxyTarget`/`fetchWithPluginProxyGuard`를 통과함을 검증.

---

## P2 결함 (8건)

### `DATA-D1` · `P2` · `confirmed` (`refuter-1`) — `draftJournal.transfer()`가 트랜잭션 커밋 전에 `reserved`를 변경해 중단 시 해당 키의 저널링이 영구 비활성화됨

- **위치:** [src/ts/storage/draftJournal.ts:1581-1586](../../../../src/ts/storage/draftJournal.ts#L1581-L1586) (대조: [1349](../../../../src/ts/storage/draftJournal.ts#L1349), [1367-1368](../../../../src/ts/storage/draftJournal.ts#L1367-L1368), [1494](../../../../src/ts/storage/draftJournal.ts#L1494), [1641-1649](../../../../src/ts/storage/draftJournal.ts#L1641-L1649), [1717](../../../../src/ts/storage/draftJournal.ts#L1717), [1746](../../../../src/ts/storage/draftJournal.ts#L1746), [2470](../../../../src/ts/storage/draftJournal.ts#L2470)); 소비자: [src/ts/storage/journalRecovery.ts:1484](../../../../src/ts/storage/journalRecovery.ts#L1484)
- **위반 불변식:** `reserved` 집합은 커밋된 행만 추적해야 함 ([draftJournal.ts:51-53](../../../../src/ts/storage/draftJournal.ts#L51-L53)).
- **트리거 및 호출 체인:** 부팅 시 `recoverJournal()` → `journal.adoptOrphans()` → `transfer(other)`가 `withDatabase("readwrite", ...)` 내부에서 `store.put(adopted, target)` 커밋 전에 `reserved.add(target)`([:1581](../../../../src/ts/storage/draftJournal.ts#L1581))을 먼저 실행한다(`moveToDrafts`, `release`, `purgeExpired`는 모두 커밋 후 변경). 트랜잭션이 abort·할당량 초과·`openTimeoutMs` 타임아웃으로 롤백되면 `adoptOrphans()`가 예외를 잡아 `0`을 반환하고, IndexedDB에는 `target`이 존재하지 않으므로 이후 `readOwn()`이 `target`을 반환하지 못해 `release()`/`moveToDrafts()`가 `reserved`에서 제거할 경로가 사라진다. 탭 수명이 끝날 때까지 해당 `target`의 모든 `write()`는 `reserved.has(key)`에 걸려 조용히 `"skipped"`를 반환(이벤트 미발행)하고 `removeRows()`도 무시된다.
- **전제 조건:** 부팅 복구 중 다른 죽은 탭의 고아 저널 행을 인수하는 IDB 쓰기 트랜잭션이 중단(abort/quota/timeout)되는 상황.
- **Refuter 프로브 (`refuter-1`):** `pnpm --silent test:agent src/ts/storage/tests/dataD1.probe.test.ts` (1개 테스트 통과 후 삭제) — 이전 탭의 고아 `characters\0c` 행을 저장한 뒤 새 탭에서 `adoptOrphans()` 도중 `IDBObjectStore.prototype.put` 트랜잭션을 abort시켜 `adoptOrphans() === 0` 및 `readOwn({ reserve: true }) === []`를 확인하고, 이후 `writeEntries()` 2회 호출이 모두 `["skipped"]`를 반환하며 `readOwn()`이 계속 `[]`임을 검증.

### `DATA-D3` · `P2` · `confirmed` (`refuter-2`) — `buildSettingsReport()`의 `REPORT_REMOVED_KEYS`에서 `NAIImgConfig`, `characterFavorites`, `globalscript`가 누락됨

- **위치:** [src/ts/storage/snapshots.svelte.ts:156-204](../../../../src/ts/storage/snapshots.svelte.ts#L156-L204), [215-241](../../../../src/ts/storage/snapshots.svelte.ts#L215-L241); 소비자: [src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte:43-45](../../../../src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte#L43-L45); 스키마: [shared/database.ts:267](../../../../shared/database.ts#L267), [309](../../../../shared/database.ts#L309), [511](../../../../shared/database.ts#L511), [1314-1348](../../../../shared/database.ts#L1314-L1348), [shared/sections.ts:152](../../../../shared/sections.ts#L152), [257](../../../../shared/sections.ts#L257), [321](../../../../shared/sections.ts#L321)
- **위반 불변식:** [docs/structure/persistence.md:323-325](../../../structure/persistence.md#L323-L325) 및 [snapshots.svelte.ts:210-213](../../../../src/ts/storage/snapshots.svelte.ts#L210-L213) (버그 리포트 설정 내보내기에서 개인 정보·자유 텍스트·대용량 키 제거).
- **트리거 및 호출 체인:** 사용자가 Settings → Advanced의 버그 리포트 설정 내보내기를 실행하면 `buildSettingsReport()`가 `REPORT_REMOVED_KEYS`, `llmSecretFields`, `auxiliarySecretFields`, 그리고 `/key|proxy|hypa/i` 패턴으로 키를 필터링한다. 그러나 `NAIImgConfig`(내부에 `base64image`, `character_base64image`, `vibe_data` 썸네일/벡터, `reference_image_multiple`, `v4_prompt`, `v4_negative_prompt` 포함), `characterFavorites`(`characterOrder`와 모든 `*Folders`는 제거하면서 누락), `globalscript`(사용자 전역 정규식 스크립트 — `inputHooks`/`requestInterceptions`/`promptTemplate`는 제거하면서 누락)가 모두 제외 목록과 패턴에서 빠져 그대로 리포트에 포함된다.
- **전제 조건:** `NAIImgConfig`, `characterFavorites`, `globalscript` 중 하나 이상에 데이터가 있는 상태에서 버그 리포트용 설정 스냅샷을 내보내는 경우.
- **Refuter 프로브 (`refuter-2`):** `pnpm --silent test:agent --no-rerun src/ts/storage/tests/dataD2D3.probe.test.ts` (`DATA-D3` 테스트 1개 통과 후 삭제) — `buildSettingsReport()`가 `characterOrder`는 제거하면서도 `characterFavorites`, `globalscript`, 그리고 `NAIImgConfig`의 base64 이미지·`vibe_data`·`v4_prompt` 원문을 그대로 포함해 내보냄을 확인.

### `SEC-D2` · `P2` · `confirmed` (`refuter-2`) — DOMPurify `uponSanitizeAttribute`의 `x-risu-` 클래스 접두사 강제가 공백 외 ASCII 공백 문자로 우회됨

- **위치:** [src/ts/parser/parser.svelte.ts:163-179](../../../../src/ts/parser/parser.svelte.ts#L163-L179) (특히 [166](../../../../src/ts/parser/parser.svelte.ts#L166)); 소비자: `trimMarkdown`, `trimMarkdownSharingStyles`, `ParseMarkdown` 등 탭 내 모든 `DOMPurify.sanitize` 싱크 (`ChatBody`, `BackgroundDom`, `RealmMain` 등)
- **위반 불변식:** [`STRUCTURE.md`](../../../../STRUCTURE.md) `S1` 및 [cbs-rendering/display.md](../../../structure/cbs-rendering/display.md) Invariants (`parser.svelte.ts` DOMPurify 훅의 클래스 접두사 격리 유지).
- **트리거 및 호출 체인:** 신뢰되지 않은 채팅 메시지, 캐릭터 카드 HTML, 또는 Realm 허브 HTML에 `<div class="a\nfixed\tinset-0\rz-50">` (리터럴 또는 `&#10;`/`&#9;`/`&#13;` 엔티티)가 포함되면, DOMPurify는 `uponSanitizeAttribute` 호출 전 앞뒤 공백만 제거(`node_modules/dompurify/dist/purify.es.mjs:2292-2298`)하므로 내부 `\t`, `\n`, `\r`, `\f`가 그대로 남는다. `parser.svelte.ts:166`이 `data.attrValue.split(" ")`만 수행하므로 결과는 `class="x-risu-a\nfixed\tinset-0\rz-50"`이 되며, 브라우저는 HTML `classList`를 모든 ASCII 공백으로 토큰화하므로 `fixed`, `inset-0`, `z-50` 같은 호스트 Tailwind/앱 클래스가 접두사 없이 적용된다.
- **전제 조건:** 신뢰되지 않은 채팅/카드/Realm HTML의 `class` 속성 첫 토큰 뒤에 `\t`, `\n`, `\r`, `\f`(또는 대응 숫자 엔티티)와 호스트 클래스명을 배치.
- **Refuter 프로브 (`refuter-2`):** `pnpm --silent test:agent --no-rerun src/ts/parser/tests/secD2.probe.test.ts` (2개 테스트 통과 후 삭제) — `trimMarkdown`, `trimMarkdownSharingStyles`, 그리고 전체 `ParseMarkdown` (`"normal"` 엔티티/탭 입력 및 `"back"` 줄바꿈/탭 입력)을 통과한 DOM의 `div.classList`에 `x-risu-` 없는 `fixed`, `inset-0`, `z-50`, `bg-red-500`가 그대로 포함됨을 검증.

### `GEN-D1` · `P2` · `confirmed, narrower` (`refuter-1`) — 태스크 실행 중 `chat.memoryEnabled = false`로 꺼도 실행 중인 Structured Memory writer·rebuild 태스크가 중단되지 않음

- **위치:** [server/src/prompt/memory/memoryTasks.ts:899-904](../../../../server/src/prompt/memory/memoryTasks.ts#L899-L904) (`requireStructured`), [1163](../../../../server/src/prompt/memory/memoryTasks.ts#L1163), [1206-1210](../../../../server/src/prompt/memory/memoryTasks.ts#L1206-L1210), [1294](../../../../server/src/prompt/memory/memoryTasks.ts#L1294), [1342](../../../../server/src/prompt/memory/memoryTasks.ts#L1342), [1360](../../../../server/src/prompt/memory/memoryTasks.ts#L1360), [1414](../../../../server/src/prompt/memory/memoryTasks.ts#L1414); [server/src/prompt/memory/storedAlgorithm.ts:6-10](../../../../server/src/prompt/memory/storedAlgorithm.ts#L6-L10); [server/src/prompt/memory/structured/writer.ts:755-791](../../../../server/src/prompt/memory/structured/writer.ts#L755-L791) (대조: `hypaV3Work` [memoryTasks.ts:1085-1093](../../../../server/src/prompt/memory/memoryTasks.ts#L1085-L1093), UI 쓰기 [src/lib/SideBars/ChatMemoryPanel.svelte:59-66](../../../../src/lib/SideBars/ChatMemoryPanel.svelte#L59-L66) → [src/ts/storage/chatMemory.svelte.ts:22](../../../../src/ts/storage/chatMemory.svelte.ts#L22))
- **위반 불변식:** [docs/structure/memory.md](../../../structure/memory.md) (`Background memory task` / `Limitations` D17 — 분리 백그라운드 태스크는 윈도우 및 커밋 경계마다 메모리 활성 상태를 재확인해야 함; `hypaV3Work`는 `d52aa7964`에서 수정됨).
- **트리거 및 호출 체인:** Structured Memory writer 태스크(최대 `maxWriterWindows = 8` 윈도우 + 자동 챕터) 또는 `rebuildWork`가 진행 중일 때 사용자가 채팅 메모리를 끈다(`{ op: "meta", set: { memoryEnabled: false } }`). `meta` op은 태스크/리빌드 락이 없고 `sourceGeneration`을 올리지 않는다([server/src/data/chatStore.ts:3077-3100](../../../../server/src/data/chatStore.ts#L3077-L3100)). `commitOf`, `structuredWork` 루프, `rebuildOpen`(리빌드 윈도우·플러시·컴팩션·`swapRebuild`)이 모두 호출하는 `requireStructured`는 `storedAlgorithm(input)`(`chat.memoryMode`만 조회)만 검사하고 `memoryEnabled === false`를 확인하지 않으며, `commitWindow`와 `makeTaskChapter`도 `memoryEnabled`를 검사하지 않는다(`makeTaskChapter`는 `requireStructured`도 생략). 결과적으로 메모리를 끈 뒤에도 남은 윈도우 LLM 호출, 이벤트·영수증 커밋, 그리고 `fresh`/`rebuild`의 파괴적 `swapRebuild`까지 그대로 수행된다.
- **전제 조건:** 분리형 Structured Memory writer 또는 rebuild 태스크가 실행 중일 때 채팅의 `memoryEnabled`를 명시적으로 `false`로 전환.
- **Refuter 프로브 (`refuter-1`):** `pnpm --silent test:agent server/src/tests/genD1D2.probe.test.ts` (4개 중 `GEN-D1` 2개 테스트 통과 후 삭제):
  1. `structuredWork`(`cadence: "everyTurn"`, 3윈도우)에서 윈도우 1 진행 중 `memoryEnabled: false`를 기록해도 3개 윈도우 전체(LLM 호출 3회, 이벤트/런 3건, 답장 영수증, `{ state: "done", done: 3, total: 3 }`)가 커밋됨을 확인(이후 새 `handOff`는 `memoryOff`로 스킵됨).
  2. `rebuildWork`(`fresh`, 2윈도우)에서 윈도우 1 진행 중 `memoryEnabled: false`를 기록해도 윈도우 2 및 `swapRebuild`가 실행되어 기존 `old-event`를 삭제하고 새 라이브 이벤트 2건을 설치함을 확인. (`makeTaskChapter`와 `flushJob.ts`는 코드 추적 기준.)
- **좁혀진 범위 (Narrower):** 실행 중인 분리형 `structuredWork` 및 `rebuildWork` 배치에 대한 명시적 `chat.memoryEnabled = false` 전환에 해당한다. 다음은 제외된다: (a) 인잡(in-job) `flushJob.ts:90`은 `memory.md` D17에 따라 admission 시점(`recordJob.ts:118-125`)에만 스위치/모드를 검사하고 `job.signal` 중단으로 제어됨, (b) 연쇄 리빌드 후속 태스크(`continueRebuild`, `memoryTasks.ts:1496`)는 `startChecks`에서 `memoryOff`로 차단됨, (c) `chat.memoryEnabled` 미설정 시 `owner.supaMemory` 폴백 변경(`hypaV3Work`의 `current?.memoryEnabled === false` 계약과 동일).

### `CLI-D1` · `P2` · `confirmed, narrower` (`refuter-1`) — `requestHorde`(및 로컬 `requestOllama`)가 `arg.ctx.transport`를 우회해 생성 요청 예산·요청 이력·페치 로그·오류 매핑을 건너뜀

- **위치:** [server/src/llm/request.ts:1926](../../../../server/src/llm/request.ts#L1926), [1988](../../../../server/src/llm/request.ts#L1988) (`requestHorde` submit/poll, 대조: `cancelJob` [1971](../../../../server/src/llm/request.ts#L1971)), [1665-1674](../../../../server/src/llm/request.ts#L1665-L1674) (로컬 `requestOllama`, 대조: 클라우드 [1666](../../../../server/src/llm/request.ts#L1666)); 소비자 계약: [server/src/llm/requests.ts:70](../../../../server/src/llm/requests.ts#L70), [1499](../../../../server/src/llm/requests.ts#L1499), [1704-1719](../../../../server/src/llm/requests.ts#L1704-L1719), [server/src/llm/transport.ts:1-19](../../../../server/src/llm/transport.ts#L1-L19), [143-156](../../../../server/src/llm/transport.ts#L143-L156)
- **위반 불변식:** [docs/structure/llm-requests.md:276-278](../../../structure/llm-requests.md#L276-L278) (`createLlmRequests`의 모든 단독 생성 POST는 `beforeDispatch`로 `MAX_STANDALONE_GENERATION_POSTS` 예산을 공유) 및 [server/src/llm/transport.ts:1-19](../../../../server/src/llm/transport.ts#L1-L19) (모든 프로바이더 교환을 transport로 로깅·기록·URL 리댁션).
- **트리거 및 호출 체인:** Horde 모델(`horde:::*`) 또는 비클라우드 로컬 Ollama로 생성 요청을 보내면, `requestHorde`는 `arg.ctx.transport`는 물론 `providerFetch`까지 건너뛰고 전역 `fetch`를 직접 호출하고, 로컬 `requestOllama`는 `arg.ctx.transport` 대신 `providerFetch`를 직접 호출한다. 따라서 `beforeDispatch` / `charge("generation")` / `MAX_STANDALONE_GENERATION_POSTS` 예산 차감, `transport.ts` 요청 이력(`record`/`summarize`) 및 탭 `log` SSE 이벤트 기록, `unreachable()`의 URL 쿼리 문자열 제거 및 `ProviderResponseError`/`localFailureStatus` 매핑이 모두 건너뛰어진다. `requestHorde`는 추가로 `providerFetch`의 `PROVIDER_RESPONSE_TIMEOUT_MS` 유휴 타임아웃까지 누락한다.
- **전제 조건:** Horde 또는 비클라우드 로컬 Ollama 모델로 채팅·단독 생성 요청 수행.
- **Refuter 프로브 (`refuter-1`):** `pnpm --silent test:agent server/src/tests/cliD1D2D4.probe.test.ts` (7개 중 `CLI-D1` 테스트 통과 후 삭제):
  1. `requestHorde` (`horde:::auto`)가 전역 `fetch` 2회(submit+poll)를 직접 호출하고 `fetchImpl` 0회, `observer.exchange` 0건, `log` SSE 0건이었으며, `outerLoop: true` + `requestRetrys: 66` + 500 응답 조건에서 `MAX_STANDALONE_GENERATION_POSTS = 65`를 초과해 총 67회 POST를 실행함.
  2. 로컬 `requestOllama` (`ollama-hosted`)가 `providerFetch` 1회를 직접 호출하고 transport/이력/`log` 기록이 모두 0건임을 확인.
- **좁혀진 범위 (Narrower):** (a) 저장된 자격 증명 시크릿 리댁션 자체는 완전히 누락되지 않는다 — `server/src/llm/requests.ts:1737,1762,1770,1834-1835,1847-1848`이 반환·예외 오류에 `redactor.text` / `emitRedacted`를 계속 적용한다(누락되는 것은 `unreachable()`의 URL 쿼리 제거와 `localFailureStatus` 매핑). (b) 로컬 `requestOllama`의 직접 `providerFetch` 사용은 `request.ts:1663-1664`와 `llm-requests.md:75-76`에 의도 주석이 있어 `PROVIDER_RESPONSE_TIMEOUT_MS`와 `watchFirstByte`는 유지되지만, `MAX_STANDALONE_GENERATION_POSTS`와 요청 이력·페치 로그 누락은 여전히 실재한다.

### `CLI-D2` · `P2` · `confirmed` (`refuter-1`) — OpenAI Responses 스트리밍 파서가 후속 `.done` 이벤트가 접미사로 일치하지 않을 때 누적 `text`/`reasoning`을 통째로 덮어씀

- **위치:** [server/src/llm/openAI/responses.ts:811-812](../../../../server/src/llm/openAI/responses.ts#L811-L812) (`response.output_text.done`), [819-822](../../../../server/src/llm/openAI/responses.ts#L819-L822) (`response.reasoning_summary_text.done` / `response.reasoning_text.done`), [773-784](../../../../server/src/llm/openAI/responses.ts#L773-L784) (`appendReasoning`), [844-850](../../../../server/src/llm/openAI/responses.ts#L844-L850) (`response.completed`)
- **위반 불변식:** [docs/structure/llm-requests.md:263](../../../structure/llm-requests.md#L263) ("Preserve cumulative text ... through the final parser chunk").
- **트리거 및 호출 체인:** `getResponsesTranStream` 처리 중 응답이 복수의 출력 텍스트 항목이나 복수의 추론 요약 파트를 스트리밍할 때, `response.output_text.done`의 `if (event.text && !text.endsWith(event.text)) text = event.text`와 `reasoning_*.done`의 `if (event.text && !reasoning.endsWith(event.text)) reasoning = event.text`가 누적 버퍼 전체를 마지막 단일 항목의 `event.text`로 덮어쓴다. 추론의 경우 `appendReasoning`([:773-784](../../../../server/src/llm/openAI/responses.ts#L773-L784))이 모든 델타 사이에 `"\n\n"`을 삽입하므로 정상적인 다중 델타 추론 파트 2에서도 `!reasoning.endsWith(event.text)`가 참이 되어 파트 1 전체가 소실된다. `response.completed`가 완전한 `response.output`을 실어 오면 종료 시점에 일부 복구되지만 스트리밍 도중 화면이 손상되며, `response.completed`가 누락·절단되거나 호환 백엔드가 전체 `output`을 생략하면 텍스트/추론 소실이 영구화된다.
- **전제 조건:** OpenAI Responses API 스트리밍(`useStreaming: true`)에서 다중 텍스트 항목 또는 다중 추론 파트가 도착하거나, `.done` 텍스트가 누적 델타 접미사와 일치하지 않는 경우.
- **Refuter 프로브 (`refuter-1`):** `cliD1D2D4.probe.test.ts` (`requestOpenAIResponseAPI`, `useStreaming: true`):
  1. `output_text.delta("Part 1 ")` → `output_text.done("Part 1 ")` → `output_text.done("Part 2")` 스트림의 최종 청크 `"0"`이 `"Part 2"`만 남아 `"Part 1 "`이 유실됨을 확인.
  2. 정상적인 다중 델타 추론 파트 1(`"Step "` + `"one."` + `done("Step one.")`) 후 파트 2(`"Step "` + `"two."` + `done("Step two.")`) + `"Final answer."` 스트림이 `<Thoughts>\n\nStep two.\n\n</Thoughts>\nFinal answer.`를 출력해 `"Step one."` 전체가 사라짐을 확인.

### `CLI-D4` · `P2` · `confirmed, narrower` (`refuter-1`) — Gemini 요청 및 도구 후속 재시도가 영구 HTTP 4xx(`noRetry`) 분류를 누락해 불필요한 백오프 재시도를 반복함

- **위치:** [server/src/llm/google.ts:676-685](../../../../server/src/llm/google.ts#L676-L685), [708-718](../../../../server/src/llm/google.ts#L708-L718), [837-851](../../../../server/src/llm/google.ts#L837-L851) (`requestGoogle` 버퍼 도구 후속), [1064-1087](../../../../server/src/llm/google.ts#L1064-L1087) (`wrapToolStream` 스트리밍 도구 후속) (대조: `anthropic.ts:989,998,1192,1204`, `openAI/requests.ts:961,972,1038,1045,1451`, `openAI/responses.ts:623,635,691,703,986`)
- **위반 불변식:** [docs/structure/llm-requests.md:265-275](../../../structure/llm-requests.md#L265-L275) (영구 실패 / `noRetry` 시 재시도 중단).
- **트리거 및 호출 체인:** `server/src/llm/google.ts`는 `providerFailureOptions`나 `noRetry`를 단 한 번도 사용하지 않는다. 1차 요청 실패(`:676-685`, `:708-718`)는 HTTP 400/401/403/404/422에도 `noRetry: undefined`를 반환해 `requestChatDataOuter`의 불필요한 재시도를 유발하며, 도구 실행 후 후속 요청에서도 버퍼 경로(`:842`)는 `resRec.type != "fail"`만, 스트리밍 `wrapToolStream`(`:1076`)은 `resRec.status == 200`만 검사하고 비-200 응답 본문도 취소하지 않은 채 `db.requestRetrys`만큼 `toolRetryDelay` (`1, 2, 4, 8 s`) 백오프 재시도를 반복해 지연과 `MAX_STANDALONE_GENERATION_POSTS` 예산을 소모한다.
- **전제 조건:** Gemini 모델(1차 요청 또는 도구 호출 후속 요청)이 HTTP 400/401/403/404/422 같은 영구 클라이언트 오류를 반환하고 `db.requestRetrys > 0`인 경우.
- **Refuter 프로브 (`refuter-1`):** `cliD1D2D4.probe.test.ts` (가짜 타이머, `requestRetrys: 3`):
  1. 버퍼 Gemini 도구 후속 요청이 HTTP 400을 반환할 때 총 5회 fetch(초기 1 + 후속 4)와 7초 백오프 동안 `reportRetry` 3회 호출 후 `alertError` 발생 확인.
  2. 스트리밍 `wrapToolStream` 도구 후속 요청이 HTTP 403을 반환할 때도 동일하게 총 5회 fetch와 `reportRetry` 3회 호출 확인.
  3. 1차 비도구 Gemini HTTP 400 응답이 `{ type: "fail", noRetry: undefined }`를 반환함을 확인.
- **좁혀진 범위 (Narrower):** 중단(`AbortSignal`)된 요청은 루프를 돌지 않는다 — `sleep`([server/src/llm/util.ts:4-18](../../../../server/src/llm/util.ts#L4-L18))이 `signal.aborted` 시 즉시 resolve되고 `:847`/`:1083`에서 `if (arg.abortSignal?.aborted) break;`로 탈출하며 `fetchStream`도 abort 시 throw한다. 실재 결함은 `providerFailureOptions`/`noRetry` 영구 HTTP 4xx 분류 및 검사의 누락이다.

### `CLI-D5` · `P2` · `confirmed` (`refuter-2`) — NovelAI `NAII2I`에서 참조 이미지가 없거나 읽지 못하면 `reqlist`가 `{}`인 채 빈/기형 요청을 전송함

- **위치:** [src/ts/process/stableDiff.ts:290](../../../../src/ts/process/stableDiff.ts#L290), [520-562](../../../../src/ts/process/stableDiff.ts#L520-L562); 소비자 예: [src/lib/Playground/PlaygroundImageGen.svelte:26](../../../../src/lib/Playground/PlaygroundImageGen.svelte#L26) (`createBlankChar()`)
- **위반 불변식:** [docs/structure/media-aux.md](../../../structure/media-aux.md) / [stableDiff.ts:214](../../../../src/ts/process/stableDiff.ts#L214) (참조 이미지 누락 시 기형 요청을 묵묵히 전송하지 않고 실패 처리하거나 폴백해야 함).
- **트리거 및 호출 체인:** `sdProvider === "novelai"`이고 `NAII2I === true`인 상태에서 별도 업로드 `image` 없이 호출하면 `:525-527`이 `readAsset(currentChar.image, { signal })`을 읽는다. 아바타가 없는 캐릭터(또는 항상 빈 캐릭터를 넘기는 `PlaygroundImageGen.svelte:26`)이거나 `readAsset`이 `null`/빈 버퍼를 반환하면 `base64img`가 `""`로 남아 `if (base64img)`(`:535-541`)이 건너뛰어진다. `else`(`:542-545`)는 `if (NAII2I)`에 묶여 있으므로 실행되지 않고 `reqlist`는 `{}` 그대로 남는다. 이어 `:550-554`가 `auxFetch("novelai-image", ..., { method: "POST", body: undefined, signal })`를 호출하거나, 키가 없으면 `:561`이 `globalFetch(NAIImgUrl, { abortSignal: signal })`를 `body`/`headers`/`action` 없이 호출한다.
- **전제 조건:** `sdProvider === "novelai"`, `NAII2I === true`, 사용자 지정 `NAIImgConfig.image` 없음, 그리고 `currentChar.image`가 비어 있거나 읽기에 실패한 경우(`PlaygroundImageGen`에서는 항상 충족).
- **Refuter 프로브 (`refuter-2`):** `pnpm --silent test:agent --no-rerun src/ts/process/cliD5.probe.test.ts` (2개 테스트 통과 후 삭제) — `auxSecretSet("NAIApiKey") === true`일 때 `auxFetch`가 `{ method: "POST", body: undefined, signal: undefined }`로 호출되고, `false`일 때 `globalFetch`가 `body`/`headers` 없이 `{ abortSignal: undefined }`로 호출됨을 검증.

---

## P3 결함 (26건)

### Refuter 프로브로 검증·하향된 P3 결함 (2건)

- **`GEN-D2`** · `P3` (P2에서 하향) · `confirmed, narrower` (`refuter-1`) — [server/src/prompt/memory/structured/step.ts:675-752](../../../../server/src/prompt/memory/structured/step.ts#L675-L752), [805-852](../../../../server/src/prompt/memory/structured/step.ts#L805-L852), [server/src/prompt/assemble.ts:3256-3270](../../../../server/src/prompt/assemble.ts#L3256-L3270)
  - **내용:** `loreCacheMode: "snapshot"`과 Structured Memory(`targets.evidence > 0`)를 함께 쓸 때 초기 `finalizeSelection`이 미커버 메시지 `M`을 자르고 `M`의 근거 발췌(evidence excerpt)를 `state.card`에 담은 뒤, 후행 `case "lorebook"`에서 `addLoreReason(lorePlaced, "prefixChanged")`로 로어가 줄어들어(`loreDelta < 0`) `retrimHistory(loreDelta)`가 호출되면 `M`이 원문 그대로 `trimmed.history`에 복구되지만 `state.card`를 그대로 재사용해 [step.ts:348-349](../../../../server/src/prompt/memory/structured/step.ts#L348-L349) 불변식("Excerpts therefore never duplicate surviving raw text")을 위반한다.
  - **프로브 (`refuter-1`, `genD1D2.probe.test.ts`):** `memory`-before-`lorebook` (`[prefixNote, memoryCard, betweenNote, loreCard, beforeLast, dynamic, last]`, `targets.evidence: 500`, `maxContext: 1620`)에서 send 2에 `betweenNote`의 `$mood`가 바뀌자 `bigLore`(816토큰)가 탈락하고 `retrimHistory`가 `u1`을 원문 복구(`gapTokens: 0`)하면서도 `u1`의 `lexicalMessage` 발췌가 메모리 블록과 `memory.items`에 동시에 남음을 확인. 반면 `lore`-before-`memory` 대조군에서는 `u1` 중복이 발생하지 않음.
  - **좁혀진 범위 및 하향 사유:** `lore-before-memory` 경로는 **반박됨**([assemble.ts:2824-2844](../../../../server/src/prompt/assemble.ts#L2824-L2844)가 초기 메모리 선택 전에 이미 `addLoreReason`을 실행하고 `case "lorebook"`을 건너뛰며, `chat` 이후 `lorebook`은 `emittedHistory`로 차단됨). `loreCacheMode: "snapshot"` + `dynamic` 슬롯 + `memory`-before-`lorebook`-before-`chat` + `targets.evidence > 0` + 늦은 `prefixChanged` + 원문은 잘리고 발췌만 들어가다 로어 축소 후 둘 다 들어가는 좁은 토큰 예산 대역에서만 도달하고 영속 손상이 없는 단발 프롬프트 중복이므로 `P3`로 하향.

- **`DATA-D2`** · `P3` (P2에서 하향) · `confirmed` (`refuter-2`) — [src/ts/storage/snapshots.svelte.ts:114](../../../../src/ts/storage/snapshots.svelte.ts#L114), [140](../../../../src/ts/storage/snapshots.svelte.ts#L140), [149](../../../../src/ts/storage/snapshots.svelte.ts#L149), [src/ts/storage/chatFieldDraft.svelte.ts:59](../../../../src/ts/storage/chatFieldDraft.svelte.ts#L59), [69](../../../../src/ts/storage/chatFieldDraft.svelte.ts#L69), [82](../../../../src/ts/storage/chatFieldDraft.svelte.ts#L82)
  - **내용:** Svelte의 `$state.snapshot()`(`node_modules/svelte/src/internal/shared/clone.js:83-105`)은 `Object.defineProperty` 대신 `copy[key] = clone(...)`을 사용한다. `snapshots.svelte.ts:140`은 `pluginStorage`에만 `plainClone`을 적용하고 `characters`, `modules`, `plugins`, `personas`, `enabledModules`, 설정 키에는 `$state.snapshot`을 호출해(소비자: 플러그인 `getDatabase` [v3.svelte.ts:3990](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L3990)), 자체 `"__proto__"` 키가 원시값이면 누락되고 객체/`null`이면 복제 객체의 프로토타입을 변조한다. `createChatFieldDraft`(`localLoreDraft`/`loreOverridesDraft`)도 `JSON.stringify($state.snapshot(...))`를 쓰므로 무관한 필드를 편집해 저장할 때 자체 `"__proto__"` 키가 제거된 배열이 `chatStore`에 영속화된다.
  - **프로브 (`refuter-2`, `dataD2D3.probe.test.ts` 2개 테스트 통과 후 삭제):** `characters[0].extentions`와 `plugins[0].realArg`의 프로토타입 변조(`Object.hasOwn === false`, `Object.getPrototypeOf === { polluted: "yes" }`), `globalLore[0].extentions` 원시 `__proto__` 누락(`pluginCustomStorage`는 유지), 그리고 `createChatFieldDraft`의 `content` 편집 후 누락 영속화를 확인.
  - **하향 사유:** 카드/로어 `extentions`나 `plugin.realArg` 등에 JSON 자체 `"__proto__"` 키가 존재하는 특수·제작 입력이 필요하므로 서버 측 형제 결함(`DATA-D8`)과 균형을 맞춰 `P3`로 하향.

### Skeptic 검증 P3 결함 (24건)

#### Track 1 (`DATA`, 8건)

- **`DATA-D4`** · `P3` · `confirmed` (`skeptic`) — [server/src/routes/backupsUpstreamExport.ts:533-546](../../../../server/src/routes/backupsUpstreamExport.ts#L533-L546) (대조: [backups.ts:462](../../../../server/src/routes/backups.ts#L462), [recordStream.ts:83-84](../../../../server/src/http/recordStream.ts#L83-L84), [124](../../../../server/src/http/recordStream.ts#L124))
  - `GET /api/backups/export-upstream/download`가 `iteratorStream(iterator, finalize)`에 `{ signal }`을 전달하지 않고 별도 `abort` 리스너에서 `iterator.return(undefined)`만 호출해 스트림 컨트롤러를 에러 처리하지 않는다(정상 종료 시 리스너도 해제되지 않음). pull 사이 클라이언트 중단 시 `recordStream.ts:124`가 `controller.close()`로 정상 종료시킨다(단, 잘린 `.bin`은 후행 `database.risudat`이 빠져 조용히 복원되지는 않으며, 종료 대기는 `server-backups.md:145`에 문서화됨).
- **`DATA-D5`** · `P3` · `confirmed` (`skeptic`) — [server/src/data/dataHealth.ts:250-254](../../../../server/src/data/dataHealth.ts#L250-L254), [server/src/routes/dataHealth.ts:41-47](../../../../server/src/routes/dataHealth.ts#L41-L47)
  - `POST /api/storage/health/repair`가 `:250`에서 복구 트랜잭션을 이미 커밋한 뒤 후속 `store.dataHealth.scan(...)`이나 `signal.throwIfAborted()`/`admit()`가 실패(중단, 256 MiB 워커 OOM, 동시 점검)하면 오류 응답을 반환하며 `snapshotId`와 `repaired` 결과를 누락해 호출자가 DB 변경 사실을 알 수 없다.
- **`DATA-D6`** · `P3` · `confirmed` (`skeptic`) — [server/src/data/chatHistoryFile/examineRunner.ts:37-46](../../../../server/src/data/chatHistoryFile/examineRunner.ts#L37-L46)
  - `close()`가 `worker.terminate().then(...)`에 `.catch()`를 두지 않아(형제 러너 `chatHistoryFile/runner.ts:58-60`, `restore/validateRunner.ts:84-86`, `dataHealth.ts:33-35`와 불일치) `terminate()`가 reject되면 `pending.release()`와 `pending.reject(error)`가 실행되지 않아 `captureFlights > 0`([chatHistoryStore.ts:2211-2219](../../../../server/src/data/chatHistoryStore.ts#L2211-L2219))이 영구 잔류해 에셋 스윕을 차단할 수 있다.
- **`DATA-D7`** · `P3` · `confirmed` (`skeptic`) — [server/src/routes/backupsUpstreamExport.ts:309](../../../../server/src/routes/backupsUpstreamExport.ts#L309), [315-319](../../../../server/src/routes/backupsUpstreamExport.ts#L315-L319) (대조: [backups.ts:341-348](../../../../server/src/routes/backups.ts#L341-L348))
  - `prepare()`가 `snapshots.exclusive` 대기 후 내부에서 `signal.aborted`, `staging.closed`, 디스크 여유 공간을 재확인하지 않고 곧바로 전체 `store.backupTo(copy)`를 수행한다.
- **`DATA-D8`** · `P3` · `confirmed` (`skeptic`) — [server/src/data/chats.ts:50-63](../../../../server/src/data/chats.ts#L50-L63), [69](../../../../server/src/data/chats.ts#L69), [74](../../../../server/src/data/chats.ts#L74), [shared/chats.ts:12](../../../../shared/chats.ts#L12), [shared/chatValidation.ts:14-31](../../../../shared/chatValidation.ts#L14-L31), [server/src/data/chatStore.ts:3094](../../../../server/src/data/chatStore.ts#L3094), [3417](../../../../server/src/data/chatStore.ts#L3417)
  - `CHAT_META_FORBIDDEN_KEYS`에 `"__proto__"`가 없고 `normalizeChatMeta`가 `meta[key] = value`로 대입해(`targetedMeta`가 비정규식 키를 폴백시킴) `meta` 프로토타입을 변조한다. `name`/`note`/`localLore`/`fmIndex` 기본값 할당과 `chatMetaError` 검증이 프로토타입 속성을 읽어 건너뛰어지며, `JSON.stringify` 직렬화 시 `"__proto__"`와 누락된 자체 기본값이 모두 빠진다(`D2` 위반).
- **`DATA-D9`** · `P3` · `confirmed` (`skeptic`) — [server/src/routes/messageSearch.ts:251-260](../../../../server/src/routes/messageSearch.ts#L251-L260)
  - `POST /api/chats/search` catch 블록에서 `if (signal.aborted)`(`:256`)가 `storeErrorResponse(c, error)`(`:260`)보다 앞서 실행되어, `MaintenanceError`/`ResourceStoreClosedError`와 클라이언트 중단이 동시에 발생하면 503 `Retry-After` 대신 400을 반환한다.
- **`DATA-D10`** · `P3` · `confirmed` (`skeptic`) — [src/ts/storage/recoveryDrafts.svelte.ts:151-164](../../../../src/ts/storage/recoveryDrafts.svelte.ts#L151-L164)
  - 겹친 `recoveryDrafts.refresh()` 호출에서 `version === refreshVersion` 가드가 `replace`만 보호하고 `finally { refreshing = false; }`(`:162`)는 무조건 실행해, 최신 `listDrafts()`가 아직 진행 중인데 로딩 표시가 먼저 꺼진다.
- **`DATA-D11`** · `P3` · `confirmed, narrower` (`skeptic`) — [src/ts/storage/chatStore.svelte.ts:10008](../../../../src/ts/storage/chatStore.svelte.ts#L10008), [10088-10105](../../../../src/ts/storage/chatStore.svelte.ts#L10088-L10105), [src/ts/ooc/oocSession.svelte.ts:758-767](../../../../src/ts/ooc/oocSession.svelte.ts#L758-L767), [799-817](../../../../src/ts/ooc/oocSession.svelte.ts#L799-L817), [src/lib/Others/OocPanel.svelte:65-69](../../../../src/lib/Others/OocPanel.svelte#L65-L69), [89](../../../../src/lib/Others/OocPanel.svelte#L89), [182](../../../../src/lib/Others/OocPanel.svelte#L182)
  - `loadChatWindow`는 항상 `omitHeavyMeta: true`로 요청하며, `!sameBody`일 때 이전 리비전의 `chat.memos`/`chat.oocLog`를 유지한 채 `omittedMeta`에 표시한다.
  - **좁혀진 범위:** 메모 측 동작은 의도적([src/ts/chatMemos.ts:39-41](../../../../src/ts/chatMemos.ts#L39-L41))이고 `clearOocLog`도 실제 수정 전 `editSession` → `ensureChatMetaLoaded(ref, ["oocLog"])`([:710](../../../../src/ts/ooc/oocSession.svelte.ts#L710))을 거치므로 쓰기 예외는 나지 않는다. 그러나 `OocPanel` 재하이드레이션 대기/실패 중에 `readOocSegments`와 `captureOocRemoval`이 `omittedMeta.includes("oocLog")`를 확인하지 않고 구버전 `chat.oocLog`를 읽어 표시하거나 이전 세그먼트 삭제 대상 ID 목록(`plan.ids`)을 잘못 캡처할 수 있다.

#### Track 2 (`SEC`, 7건)

- **`SEC-D4`** · `P3` · `confirmed, narrower` (`skeptic`) — [server/src/routes/proxy.ts:112](../../../../server/src/routes/proxy.ts#L112), [353](../../../../server/src/routes/proxy.ts#L353), [359](../../../../server/src/routes/proxy.ts#L359), [555](../../../../server/src/routes/proxy.ts#L555), [561](../../../../server/src/routes/proxy.ts#L561)
  - `auxOp`과 일반 프록시 핸들러에서 `decodeURIComponent(risuUrl)` 및 `JSON.parse(decodeURIComponent(risuHeader))`가 `try/catch` 밖에서 실행되어 잘못된 퍼센트 인코딩이나 JSON 헤더에 400 대신 500을 반환한다(대조: `encodedCharacter`는 `:369-373`에서 400 처리). **좁혀진 범위:** `buildUpstreamHeaders`가 비객체 `risu-header`에 대해 500 예외를 던지는 동작은 `:112` 주석에 명시되어 있다.
- **`SEC-D5`** · `P3` · `confirmed` (`skeptic`) — [server/src/http/pluginProxyGuard.ts:122-126](../../../../server/src/http/pluginProxyGuard.ts#L122-L126)
  - 플러그인 프록시 교차 출처 리다이렉트 시 `authorization`, `proxy-authorization`, `cookie`만 제거하고 `x-api-key`, `xi-api-key`, `x-goog-api-key`, `api-key` 등 흔한 API 키 헤더는 리다이렉트 대상 출처로 그대로 전달한다.
- **`SEC-D6`** · `P3` · `confirmed` (`skeptic`) — [server/src/routes/auth.ts:218-220](../../../../server/src/routes/auth.ts#L218-L220)
  - `isStoredPassword`가 SHA-256 해시 비교에 `crypto.timingSafeEqual` 대신 `===`를 사용한다(`/api/login`은 10회/30초 레이트 리밋이 적용된 방어 심화 항목).
- **`SEC-D7`** · `P3` · `confirmed` (`skeptic`) — [src/ts/parser/chatStyleSyntax.ts:55-92](../../../../src/ts/parser/chatStyleSyntax.ts#L55-L92), [src/ts/parser/parser.svelte.ts:157-162](../../../../src/ts/parser/parser.svelte.ts#L157-L162)
  - `hideAllImages` 활성 시 `withoutBackgroundUrls`가 인라인 `style` 속성의 `background`/`background-image` `url(...)`만 제거하고 `mask-image`, `border-image`, `list-style-image`, `content`, `cursor`의 `url(...)` 및 `<style>` 블록(`scopeCss`는 `hideAllImages` 미검사)은 필터링하지 않는다.
- **`SEC-D8`** · `P3` · `confirmed, narrower` (`skeptic`) — [src/ts/parser/chatStyleSyntax.ts:99-124](../../../../src/ts/parser/chatStyleSyntax.ts#L99-L124), [src/ts/parser/parser.svelte.ts:1740-1829](../../../../src/ts/parser/parser.svelte.ts#L1740-L1829)
  - `checkCssStatementStrings`가 소문자 `@(?:import|charset|namespace)`만 검사한다. **좁혀진 범위:** `@adobe/css-tools` 4.4.4 직접 확인 결과 `@IMPORT url(...);`는 `missing '{'` 예외로 차단되고 `@IMPORT url(...) {}`는 `.chattext `가 붙은 셀렉터 규칙으로 변환되어 브라우저가 `@import`로 실행하지 못하므로 `@import` 보안 우회나 ReDoS 우회는 발생하지 않는다; CSS 명세의 대소문자 무구분 규칙과의 일관성 결함이다.
- **`SEC-D9`** · `P3` · `confirmed` (`skeptic`) — [src/ts/process/command.ts:232-236](../../../../src/ts/process/command.ts#L232-L236)
  - `/test_lorebook` 명령이 활성화된 로어북 프롬프트를 `debugLog` 대신 `console.log(p)`로 출력해 [`STRUCTURE.md`](../../../../STRUCTURE.md) `S4`를 위반한다.
- **`SEC-D10`** · `P3` · `confirmed` (`skeptic`) — [src/lib/Others/AlertComp.svelte:412](../../../../src/lib/Others/AlertComp.svelte#L412), [src/lib/UI/GUI/MultiLangDisplay.svelte:72](../../../../src/lib/UI/GUI/MultiLangDisplay.svelte#L72), [src/lib/UI/Realm/RealmMain.svelte:147](../../../../src/lib/UI/Realm/RealmMain.svelte#L147)
  - `ParseMarkdown`/`trimMarkdown` 결과를 `{@html}`로 렌더링하는 세 컴포넌트가 `cssImportTrust.cssImportPolicyVersion`을 추적하지 않아(대조: `ChatBody.svelte`, `BackgroundDom.svelte:34`, `Suggestion.svelte:658`), CSS `@import` 허용 정책 변경 시 즉시 재렌더링되지 않는다(`S3` 경미한 불일치).

#### Track 3 (`GEN`, 3건)

- **`GEN-D3`** · `P3` · `confirmed` (`skeptic`) — [server/src/prompt/assemble.ts:2314-2323](../../../../server/src/prompt/assemble.ts#L2314-L2323) vs [3032-3039](../../../../server/src/prompt/assemble.ts#L3032-L3039), [3093-3096](../../../../server/src/prompt/assemble.ts#L3093-L3096)
  - 활성 `pos: "depth"`(`depth > 0`) 또는 `reverse_depth` 로어북 항목을 `:2318` 토큰 계산 시 한 번, `:3037` `renderedDepthPrompts` 생성 시 한 번 총 2회 `parse(resolvePosition(...))` 실행한다(`:3031` 주석 의도와 불일치). CBS 예산을 이중 소모하고 `setvar`/`addvar` 부수 효과를 두 번 실행하며 `random`/`roll` 사용 시 계산 토큰과 실제 삽입 텍스트가 어긋날 수 있다.
- **`GEN-D4`** · `P3` · `confirmed` (`skeptic`) — [server/src/prompt/runner.ts:2486-2505](../../../../server/src/prompt/runner.ts#L2486-L2505)
  - 비스트리밍(버퍼) `continue` 생성 시 `:2486-2493`에서 `scripts.process(owner, mess.trim(), "editoutput", ...)`를 실행해 `result2`를 만든 뒤 즉시 버리고, `:2495-2503`에서 `((lastMessage?.data ?? "") + mess).trim()`에 대해 `"editoutput"`을 한 번 더 실행한다([runner.ts:306](../../../../server/src/prompt/runner.ts#L306) 계약 위반, 부수 효과 중복 및 플러그인 `editoutput` 훅 등록 시 불필요한 오너 탭 콜백 왕복 1회 추가).
- **`GEN-D5`** · `P3` · `confirmed` (`skeptic`) — [server/src/prompt/assemble.ts:2589-2596](../../../../server/src/prompt/assemble.ts#L2589-L2596), [2796-2802](../../../../server/src/prompt/assemble.ts#L2796-L2802), [3340](../../../../server/src/prompt/assemble.ts#L3340)
  - 명시적 전치 `memory` 카드 앞에 후행 공백이 있는 정적 시스템 카드가 있을 때, 메모리가 0개였던 턴에는 `prefixHashBeforeCard`가 `canMergeLaterStaticSystem`으로 후행 공백을 보존해 해시를 저장하지만, 다음 턴에 메모리가 1개 이상 생기면 `canMergeSystemEntry("static", "memory")`가 `false`가 되어 `:3340`에서 후행 공백이 제거된 해시가 계산되어 `preceding_prefix_changed` 병합(coalesce)이 1회 오발동한다.

#### Track 4 (`CLI`, 6건)

- **`CLI-D6`** · `P3` · `confirmed` (`skeptic`) — [src/lib/ChatScreens/Chat.svelte:1350](../../../../src/lib/ChatScreens/Chat.svelte#L1350), [1371-1379](../../../../src/lib/ChatScreens/Chat.svelte#L1371-L1379), [1403](../../../../src/lib/ChatScreens/Chat.svelte#L1403)
  - `getTranslationCacheKey()`가 `ParseMarkdown(msgDisplay, character, "pretranslate" | "notrim", idx, getCbsCondition())`에 `displayedChat`에서 캡처한 `capturedTransform`과 `AbortSignal`을 전달하지 않아 `prepareMarkdown`이 `currentChatRef()`로 폴백하고 탐색 전환 시 파싱이 중단되지 않는다.
- **`CLI-D7`** · `P3` · `confirmed` (`skeptic`) — [src/lib/ChatScreens/Chat.svelte:13](../../../../src/lib/ChatScreens/Chat.svelte#L13), [2126-2138](../../../../src/lib/ChatScreens/Chat.svelte#L2126-L2138)
  - `genInfo` 버튼 클릭 핸들러가 `chatRef`에는 `displayedChat`을 넘기면서도 `currentGenerationInfo`와 `message`는 모듈 수준 `$derived(selectedChat())`인 `currentChat?.message[idx]`에서 읽는다.
- **`CLI-D8`** · `P3` · `confirmed` (`skeptic`) — [src/ts/translator/translator.ts:552-561](../../../../src/ts/translator/translator.ts#L552-L561)
  - `deeplX` 번역(`noWaitForTranslate` 비활성)의 3초 슬롯 대기(`await sleep(slot - now)`)가 `arg.signal`을 전달받지 않아, 스크롤·채팅 전환으로 중단된 문단 번역도 `waitTrans`를 3초씩 밀어내고 슬롯을 끝까지 대기한 뒤에야 `:561`에서 abort를 확인한다.
- **`CLI-D9`** · `P3` · `confirmed` (`skeptic`) — [src/lib/ChatScreens/ChatBody.svelte:914](../../../../src/lib/ChatScreens/ChatBody.svelte#L914), [926-931](../../../../src/lib/ChatScreens/ChatBody.svelte#L926-L931) (대조: [944-948](../../../../src/lib/ChatScreens/ChatBody.svelte#L944-L948))
  - `newImageHandlingBeta`의 `checkImg`가 `:914`에서 `effectiveCharacter().prebuiltAssetStyle`을 null 가드 없이 접근하고, 정확 일치 분기(`:926-931`)에서는 `await getFileSrc(foundAsset)` 이후 현재 `img.src` 변경 여부를 재확인하지 않고(`name === name2` 검사 누락) 무조건 덮어쓴다.
- **`CLI-D10`** · `P3` · `confirmed` (`skeptic`) — [server/src/llm/openAI/requests.ts:843-849](../../../../server/src/llm/openAI/requests.ts#L843-L849)
  - OpenAI Chat `processTextResponse`가 `:843`에서는 `!result.startsWith("<Thoughts>")`를 확인하지만 `:847`의 `dat?.choices?.[0]?.message?.reasoning` 분기에는 동일 가드가 없어 `reasoning_content`(또는 `<think>`)와 `message.reasoning`을 동시에 반환하는 백엔드에서 `<Thoughts>` 블록이 중복 래핑된다.
- **`CLI-D11`** · `P3` · `confirmed` (`skeptic`) — [src/ts/characters.ts:825-831](../../../../src/ts/characters.ts#L825-L831)
  - `exportAllChats()`가 `const char = selectedCharacter()`에 대한 null 검사 없이 `char.chaId`를 역참조해 선택된 캐릭터가 없을 때 `TypeError`가 원시 오류 알림으로 노출된다.

---

## 효율성 발견 사항 (21건: `High` 0, `Med` 9, `Low` 12)

4개 트랙 전체에서 `High` 등급 효율성 결함은 발견되지 않았다.

### `Med` (9건)

- **`DATA-E1`** · `Med` · `confirmed` (`skeptic`) — [server/src/data/chatStore.ts:2202-2205](../../../../server/src/data/chatStore.ts#L2202-L2205), [2252-2281](../../../../server/src/data/chatStore.ts#L2252-L2281)
  - `planWindow`가 기본 꼬리(tail) 열기에서도 `ORDER BY position LIMIT ? OFFSET ?`로 `messages_position` 인덱스의 앞쪽 `totalMessages - limit`개 항목을 선형 스캔하며, `tailFromMessageId`는 `OFFSET` 전에 `COUNT(*) WHERE position < ?`까지 추가 실행해 채팅 길이에 비례한다.
- **`DATA-E2`** · `Med` · `confirmed` (`skeptic`) — [server/src/data/chatStore.ts:2287-2296](../../../../server/src/data/chatStore.ts#L2287-L2296), [2312-2316](../../../../server/src/data/chatStore.ts#L2312-L2316)
  - `omitHeavyMeta`/`omitMeta` 요청 시 `planWindow`가 크기 계산 쿼리(`SELECT octet_length(json_remove(meta, ...))`)와 본문 조회 쿼리(`SELECT json_remove(meta, ...) ...`)에서 `json_remove(meta, ...)`를 서빙되는 매 윈도우마다 두 번 수행한다.
- **`DATA-E3`** · `Med` · `confirmed, narrower` (`skeptic`) — [server/src/data/chatHistoryStore.ts:1988](../../../../server/src/data/chatHistoryStore.ts#L1988), [server/src/data/chatHistoryLoss.ts:104-105](../../../../server/src/data/chatHistoryLoss.ts#L104-L105), [server/src/data/chatHistoryPass.ts:405-418](../../../../server/src/data/chatHistoryPass.ts#L405-L418)
  - `beforeLoss`가 `upToDate`/`unchanged`/`missing` 같은 무변경 결과에서도 `afterCapture()`를 호출해 전체 정리 패스를 돌리고, `:1988`이 `overCap` 값이 변하지 않았는데도 매번 `OVER_CAP_KEY`를 `synchronous = FULL`로 fsync 쓰기한다. **좁혀진 범위:** [docs/structure/chat-history.md:132](../../../structure/chat-history.md#L132)가 비실패 결과의 `requestCleanup()` 스케줄링을 문서화하고 있어 `afterCapture()` 게이팅은 설계 변경이 필요하며, 변경 없는 `setMeta` fsync 생략이 순수 무위험 최적화에 해당한다.
- **`DATA-E4`** · `Med` · `confirmed` (`skeptic`) — [src/ts/storage/journalRecovery.ts:894-895](../../../../src/ts/storage/journalRecovery.ts#L894-L895), [916](../../../../src/ts/storage/journalRecovery.ts#L916)
  - `applyChatOps()`가 매 op마다 `new Set(findChat(ref)!.message.map(...))`를 재생성해 $O(K \times M)$ 비용이 발생하며(최대 5,000 op), 기존 추가 행 비교(`:916`)마다 선형 `.find()`를 수행한다.
- **`DATA-E5`** · `Med` · `confirmed` (`skeptic`) — [src/ts/storage/chatFieldDraft.svelte.ts:55-84](../../../../src/ts/storage/chatFieldDraft.svelte.ts#L55-L84)
  - `useDraft()`가 해제 없는 영구 `$effect.root`를 시작해 탭 수명 내내 모든 채팅 전환에 반응하며, 로어북 편집 키 입력마다 `$state.snapshot` + `JSON.stringify` + `JSON.parse` + `write` 후 `$effect.pre`의 `$state.snapshot` + `JSON.stringify`가 즉시 재실행된다.
- **`SEC-E1`** · `Med` · `confirmed, narrower` (`skeptic`) — [server/src/routes/proxy.ts:160-187](../../../../server/src/routes/proxy.ts#L160-L187), [395](../../../../server/src/routes/proxy.ts#L395), [583](../../../../server/src/routes/proxy.ts#L583), [592](../../../../server/src/routes/proxy.ts#L592), [server/src/http/pluginProxyGuard.ts:87](../../../../server/src/http/pluginProxyGuard.ts#L87)
  - `/proxy`와 `/proxy2`가 최대 100 MiB POST 본문을 스트리밍하지 않고 `c.req.arrayBuffer()`로 메모리에 전량 적재하며, `auxOp`는 `cap = Infinity`의 `collectBytes` 2배 성장 버퍼로 최대 ~200 MiB 일시 할당을 유발한다. **좁혀진 범위:** `pluginProxyGuard`는 307/308 리다이렉트 재전송을 위해 버퍼링이 필요할 수 있고 `auxOp`는 `:25,405`에 따라 `auxAdmission` 이전 본문 완료를 요구하지만, 리다이렉트 재시도가 없는 일반 `/proxy2`(`:592`)와 `collectBytes` 2배 할당은 불필요한 메모리 압박을 만든다.
- **`GEN-E1`** · `Med` · `confirmed` (`skeptic`) — [server/src/prompt/memory/structured/retrieve.ts:385-400](../../../../server/src/prompt/memory/structured/retrieve.ts#L385-L400), [574](../../../../server/src/prompt/memory/structured/retrieve.ts#L574), [731](../../../../server/src/prompt/memory/structured/retrieve.ts#L731), [1339](../../../../server/src/prompt/memory/structured/retrieve.ts#L1339), [1739](../../../../server/src/prompt/memory/structured/retrieve.ts#L1739)
  - `bestSimilarities`가 호출될 때마다 전체 로드 벡터로 `new Map(vectors.map(...))`를 4~5회 재구축하고 점수를 메모이즈하지 않는다. `relatedPages`(`:1339`)가 이미 모든 `reading.facts`를 채점했는데 `:1739`가 `factBest`를 무조건 한 번 더 계산한다(`targets.pages === 0`이어서 팩트 벡터가 없어도 이벤트 벡터가 있으면 `Map`을 재구축).
- **`GEN-E2`** · `Med` · `confirmed` (`skeptic`) — [server/src/prompt/memory/structured/retrieve.ts:797-808](../../../../server/src/prompt/memory/structured/retrieve.ts#L797-L808), [994-1009](../../../../server/src/prompt/memory/structured/retrieve.ts#L994-L1009)
  - `pageKnowledge`가 `reading.facts.filter` 내부에서 `reading.pages.find`를 반복해 $O(\text{facts} \times \text{pages})$로 동작하고, `relationshipBody`가 레거시 다중 행 `relationships` 각 줄마다 모든 가시 페이지의 제목·별칭에 대해 `flattened(name).toLowerCase()`와 `namesKey`를 반복 수행한다($O(R \times L \times P \times A)$).
- **`CLI-E1`** · `Med` · `confirmed` (`skeptic`) — [src/ts/process/modules.ts:768-801](../../../../src/ts/process/modules.ts#L768-L801)
  - `getModules`가 전역 단일 슬롯 캐시(`lastModules`, `lastModuleRevision`, `lastModuleData`)만 유지해 서로 다른 모듈 구성을 가진 채팅이나 스코프를 번갈아 파싱·렌더링할 때마다 `getModuleByIds(ids, personaIds)`가 매번 재계산된다.

### `Low` (12건)

- **`DATA-E6`** · `Low` · `confirmed` (`skeptic`) — [server/src/data/resourceStore.ts:3637-3639](../../../../server/src/data/resourceStore.ts#L3637-L3639), [2159-2162](../../../../server/src/data/resourceStore.ts#L2159-L2162): `readRefsWithinBudget`이 `windowPlans`처럼 결과를 캐시하지 않고 지정된 `chatSummaries`를 크기 계산과 실제 응답에서 두 번 조회·직렬화한다.
- **`DATA-E7`** · `Low` · `confirmed` (`skeptic`) — [server/src/data/chatStore.ts:4778-4793](../../../../server/src/data/chatStore.ts#L4778-L4793), [server/src/data/resourceStore.ts:2170-2178](../../../../server/src/data/resourceStore.ts#L2170-L2178): `readCollection`이 채팅마다 `selectChatMessages`와(Structured Memory 채팅의 경우) `overlayMemoryProjection` 쿼리를 N+1회 실행한다.
- **`DATA-E8`** · `Low` · `confirmed` (`skeptic`) — [server/src/routes/resources.ts:505-510](../../../../server/src/routes/resources.ts#L505-L510): 배치 쓰기 라우트가 전체 `data`를 이미 전달받은 비-패치 `inlays` 쓰기에서도 `store.get`으로 저장본을 재조회한다.
- **`DATA-E9`** · `Low` · `confirmed` (`skeptic`) — [server/src/data/dataHealthWorker.ts:108-120](../../../../server/src/data/dataHealthWorker.ts#L108-L120), [121-162](../../../../server/src/data/dataHealthWorker.ts#L121-L162), [167-170](../../../../server/src/data/dataHealthWorker.ts#L167-L170): `:122-124`에서 `plugins`/`pluginStorage`를 조회·`JSON.parse`해 두고 무시한 뒤 `:167-170`에서 두 싱글톤을 다시 조회·파싱하며(256 MiB 워커 힙 압박), `:110,113`에서 캐릭터 루프마다 `db.prepare(...)`를 호출한다.
- **`DATA-E10`** · `Low` · `confirmed` (`skeptic`) — [src/ts/storage/journalRecovery.ts:355-356](../../../../src/ts/storage/journalRecovery.ts#L355-L356), [361](../../../../src/ts/storage/journalRecovery.ts#L361), [386](../../../../src/ts/storage/journalRecovery.ts#L386), [404](../../../../src/ts/storage/journalRecovery.ts#L404), [462](../../../../src/ts/storage/journalRecovery.ts#L462), [478](../../../../src/ts/storage/journalRecovery.ts#L478), [490-495](../../../../src/ts/storage/journalRecovery.ts#L490-L495): `decideChatOpsRecovery()`가 전체 채팅을 `copyJson`으로 2회 복제하고 op·추가 ID마다 선형 스캔을 반복한다.
- **`DATA-E11`** · `Low` · `confirmed` (`skeptic`) — [src/ts/storage/journalRecovery.ts:1108-1134](../../../../src/ts/storage/journalRecovery.ts#L1108-L1134), [1588-1603](../../../../src/ts/storage/journalRecovery.ts#L1588-L1603): `keepRecoveryMemory()`가 서로 다른 `hypaV3Data`마다 `journal.listDrafts()`와 `recoveryDrafts.refresh()`로 전체 IDB 드래프트 스캔을 2회씩 수행한다.
- **`DATA-E12`** · `Low` · `confirmed, narrower` (`skeptic`) — [src/ts/storage/draftJournal.ts:1203](../../../../src/ts/storage/draftJournal.ts#L1203), [1206](../../../../src/ts/storage/draftJournal.ts#L1206), [1302](../../../../src/ts/storage/draftJournal.ts#L1302), [1316](../../../../src/ts/storage/draftJournal.ts#L1316), [1328](../../../../src/ts/storage/draftJournal.ts#L1328), [1385](../../../../src/ts/storage/draftJournal.ts#L1385), [1939](../../../../src/ts/storage/draftJournal.ts#L1939): `writeBatch`가 `structuredClone` 전후로 `sizeOf`를 중복 계산하고, 삭제 전용 쓰기에서도 전체 `totalSize` 인덱스 스캔을 수행하며, 예산 초과 항목마다 전체 커서 `evict()`를 반복할 수 있다. **좁혀진 범위:** `listComposerValues`(`:1939`)의 `structuredClone`은 인메모리 `handoffs`/`memoryDrafts`(`:1937-1938`)의 별칭 변조 방지에 필요하며, 방금 역직렬화된 IDB 행에 대해서만 중복이다.
- **`DATA-E13`** · `Low` · `confirmed` (`skeptic`) — [src/ts/storage/chatStore.svelte.ts:7122-7124](../../../../src/ts/storage/chatStore.svelte.ts#L7122-L7124), [7518-7522](../../../../src/ts/storage/chatStore.svelte.ts#L7518-L7522), [10254-10257](../../../../src/ts/storage/chatStore.svelte.ts#L10254-L10257): `takeChatWork`/`ackChatWork`가 순서 변경이 있는 캐릭터마다 전체 `chatRevisions.keys()`를 스캔하고, `loadChats`는 `readUnloaded` 이후 활성 채팅들의 `loadFullChat`을 직렬로 `await`한다.
- **`SEC-E2`** · `Low` · `confirmed` (`skeptic`) — [src/ts/process/mcp/filesystemclient.ts:773-781](../../../../src/ts/process/mcp/filesystemclient.ts#L773-L781): `globToRegex`가 연속된 `*`를 하나로 축약하지 않고 각각 `.*`로 전개해 병리적 패턴과 긴 파일명 조합에서 정규식 역추적(backtracking) 위험이 있다.
- **`GEN-E3`** · `Low` · `confirmed` (`skeptic`) — [server/src/prompt/tokens.ts:248](../../../../server/src/prompt/tokens.ts#L248), [463](../../../../server/src/prompt/tokens.ts#L463) (대조: [425](../../../../server/src/prompt/tokens.ts#L425)): `countLocal`과 Google `countTokens` 비-200 폴백이 `tokenizers.count(...)` 대신 `tokenizers.encode(...).length`를 호출해 길이만 읽고 버릴 `Uint32Array` 전체를 워커 스레드에서 복사해 온다.
- **`CLI-E2`** · `Low` · `confirmed` (`skeptic`) — [src/lib/ChatScreens/ChatBody.svelte:739-743](../../../../src/lib/ChatScreens/ChatBody.svelte#L739-L743), [760-780](../../../../src/lib/ChatScreens/ChatBody.svelte#L760-L780), [src/ts/translator/translator.ts:1356-1358](../../../../src/ts/translator/translator.ts#L1356-L1358): `autoTranslateCachedOnly` 캐시 히트 시 `getLLMCache(translationSource)`로 IDB를 읽어 존재 여부만 확인하고 값을 버린 뒤 `translated = true`를 설정해 `markParsing` 재실행 시 `translateHTML`이 동일 IDB 항목을 다시 읽는다.
- **`CLI-E3`** · `Low` · `confirmed` (`skeptic`) — [src/lib/SideBars/LoreBook/LoreBookList.svelte:518-535](../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L518-L535): 드래그 재정렬 `onEnd`가 폴더마다 전체 `newArray`를 중첩 순회($O(N \times F)$ / 최악 $O(N^2)$)해 `subItem.folder === item.key`를 수집하며, 다단계 중첩 폴더가 있는 경우 하위 폴더의 자식 순서를 평탄화한다.

---

## 미채택 / 반박 항목 (Not kept / Refuted, 2건)

추후 감사에서 동일 가설을 중복 추적하지 않도록 반박 근거를 남긴다.

### `SEC-D3` · 제안 `P2` → **`refuted`** (`refuter-2`, 코드 추적) — Safe boot `css` 스위치가 `BackgroundDom` 배경 HTML/CSS를 끄지 않는다는 주장

- **반박 근거:** 모든 공식 계약([`STRUCTURE.md`](../../../../STRUCTURE.md) `S1`, [src/ts/safeBoot.ts:12](../../../../src/ts/safeBoot.ts#L12), [src/ts/stores.svelte.ts:182-186](../../../../src/ts/stores.svelte.ts#L182-L186), [docs/structure/app-shell.md:112](../../../structure/app-shell.md#L112), [121-123](../../../structure/app-shell.md#L121-L123), [src/lang/en.ts:5293](../../../../src/lang/en.ts#L5293) `"custom CSS and GUI HTML"` vs [:1448](../../../../src/lang/en.ts#L1448) `"Background Embedding"`)은 `SafeModeStore` / Safe Boot `css` 범위를 전역 `settings.ui.customCSS`([src/ts/gui/colorscheme.ts:385-389](../../../../src/ts/gui/colorscheme.ts#L385-L389))와 `theme === "customHTML"`의 `settings.ui.guiHTML`([src/lib/ChatScreens/Chat.svelte:3039-3041](../../../../src/lib/ChatScreens/Chat.svelte#L3039-L3041))로 명시적으로 한정한다. [BackgroundDom.svelte:20-76](../../../../src/lib/ChatScreens/BackgroundDom.svelte#L20-L76)은 Home/Settings가 아닌 채팅 화면 내부의 `isolate` 래퍼([ChatScreen.svelte:63,65,89,91](../../../../src/lib/ChatScreens/ChatScreen.svelte#L63-L91)) 안에서만 렌더링되며 `ParseMarkdown(..., "back")`([parser.svelte.ts:1319,1339](../../../../src/ts/parser/parser.svelte.ts#L1319))로 새니타이징 및 `.chattext` 스코핑되어 `ChatBody.svelte`·`Suggestion.svelte`와 동일한 범주다. 따라서 이를 끄는 것은 결함 수정이 아니라 기능 범위 확장이다.

### `CLI-D3` · 제안 `P2` → **`refuted`** (`refuter-2`, 프로브 검증) — `Chat.svelte` 복사 버튼 `ParseMarkdown`의 `capturedTransform` 누락으로 탐색 전환 시 다른 채팅 컨텍스트가 캡처된다는 주장

- **반박 근거:** [Chat.svelte:2433](../../../../src/lib/ChatScreens/Chat.svelte#L2433)이 `capturedTransform = undefined`를 넘기는 것은 사실이지만, 주장된 비동기 탐색 경합은 모든 실제 프로덕션 마운트 지점에서 차단된다.
  - `renderRawStreaming`이 `true`가 될 수 있는 유일한 프로덕션 마운트 지점은 [Chats.svelte:1221](../../../../src/lib/ChatScreens/Chats.svelte#L1221)뿐이다([DefaultChatScreen.svelte:3459](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L3459)와 [BookmarkList.svelte:250](../../../../src/lib/Others/BookmarkList.svelte#L250)은 `isOptimizedStreamingMessage`를 전달하지 않아 `source = { text: msgDisplay }`가 동기 처리되며 `onclick` 안에서 동기 캡처된다).
  - 어떤 채팅 전환이 일어나도 [Chats.svelte:1553-1633](../../../../src/lib/ChatScreens/Chats.svelte#L1553-L1633)이 `sameRoom = false`, `deferRemoval = false`로 즉시 `removeRow(row, false)` → `unmount(row.instance)`([:1306](../../../../src/lib/ChatScreens/Chats.svelte#L1306))을 호출해 `popupEditorsDestroyed = true`([Chat.svelte:1776](../../../../src/lib/ChatScreens/Chat.svelte#L1776))를 설정한다. 비동기 `flight`가 완료될 때 `displayPrePass`([Chat.svelte:1555-1565,1634](../../../../src/lib/ChatScreens/Chat.svelte#L1555-L1565))가 `undefined`를 반환하므로 [messageCopy.ts:175-180](../../../../src/lib/ChatScreens/messageCopy.ts#L175-L180)이 `input.render` (`ParseMarkdown`) 실행 전에 복사를 취소한다. 또한 프로덕션 마운트 지점 3곳 모두 비-null `role`을 전달해 `Chat.svelte:1364` 폴백도 실행되지 않는다.
- **Refuter 프로브 (`refuter-2`):** `pnpm --silent test:agent --no-rerun src/lib/ChatScreens/cliD3.probe.test.ts` (4개 테스트 통과 후 삭제) — 실제 `Chats.svelte` 마운트 환경에서 `ensureFullChatLoaded` 진행 중 일반 전환(Case 1)과 동일 턴 `release.resolve(); selectChat(refB)` 경합(Case 2) 모두 복사 `ParseMarkdown` 호출 0회(`copied.html === undefined`)로 취소되었고, 동일 채팅 복사(Case 3)는 `refA`/`messageId: "message"`/`chatIndex: 3`을 정확히 캡처했으며, 잘못된 채팅 캡처는 선택 전환 시 언마운트되지 않는 인위적 단독 `Chat.svelte` 마운트(Case 4)에서만 재현되었다.
