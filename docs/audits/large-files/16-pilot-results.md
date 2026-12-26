# 세 가지 시범 리팩토링 전후 비교

기준은 `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`이다. [시범 설계](15-pilots.md) 순서대로 작업했다. 기존 경로에서 공개 이름을 다시 내보내 호환성을 유지했다.

## 실제로 줄어든 의존성

### 1. 메모리 작업 한도

[한도 정의](../../../server/src/prompt/memory/limits.ts)에서 기본값과 타입을 함께 읽을 수 있다. [작업 서비스](../../../server/src/prompt/memory/memoryTasks.ts)는 기존대로 작업별 재정의를 나중에 적용한다. 조립, 수동 기록, 재구축에서 기본 한도를 읽으려고 작업 서비스를 불러오던 세 경로가 모두 사라졌다. 서비스에 직접 연결된 운영 모듈은 4개에서 1개로 줄었다.

프롬프트 계층의 정적 순환 그룹에서는 7개 중 5개 파일이 빠졌다. 남은 두 파일은 `runner.ts`와 `structured/recordJob.ts`다. 그룹 수는 그대로다. 초기 감사에서 제안한 별도의 작업 호스트 추출은 이번 범위에 포함하지 않았다.

### 2. 해시 계산

[해시 함수](../../../src/ts/hash.ts)를 카드 체크섬과 자산 키 생성에서 직접 사용한다. 파서를 직접 참조하는 운영 모듈은 26개에서 24개로 줄었다. 기존 파서 경로를 사용하는 플러그인의 권한 계산은 그대로다.

다음 정적 경로는 남았다.

- `characterCards.ts → characters.ts → parser.svelte.ts`
- `globalApi.svelte.ts → util.ts → characters.ts → parser.svelte.ts`

격리한 복사본에서 파서의 세 `DOMPurify.addHook` 및 세 `$effect.root` 호출 직전에 각각 카운터를 넣고, 진입점마다 새 Vitest 파일에서 동적 import를 한 번 실행했다. 카드와 자산 모듈은 각각 전후 모두 3회와 3회였다. 새 해시 모듈만 읽으면 두 수가 모두 0이었다. 기존 두 진입점의 초기화 비용 절감은 확인되지 않았다. 이 계측은 실행 횟수만 측정했으며 브라우저 번들 크기나 로드 시간을 측정하지 않았다.

### 3. 레코드 복구 판정

[판정 모듈](../../../src/ts/storage/recoveryDecisions.ts)은 입력으로 받은 서버 스냅샷과 저널 레이어만 사용한다. 실행 시 불러오는 내부 모듈은 [JSON 비교](../../../src/ts/storage/sameJson.ts) 하나다. 저널 타입은 타입 전용 import이고, 비교 모듈은 외부 라이브러리 `lodash/isEqual`을 사용한다. 실제 읽기, 오래된 행 처리, 채팅·순서 복구와 수동 적용은 기존 위치에 남겼다. 새 단위 테스트는 부팅 처리나 동기화 저장소를 불러오지 않는다.

별도 검사에서 기준 커밋의 `validIntent`, `decideRecordRecovery`, `sameJson`을 TypeScript AST로 가져와 새 모듈과 같은 방식으로 변환했다. 아래 조합을 두 구현에 전달해 반환 객체 전체를 비교했다.

- JSON 문자열 8개는 키 순서만 바꾼 두 객체, 값이 다른 객체, `1`, `1.0`, `null`, `oops`, 빈 문자열이다. 64쌍에서 동일했다.
- 레코드 입력은 연산 3종, 기준 리비전 3종(null, r, s), 본문 4종(null과 객체 문자열 3개)이다. 최신 값은 부재를 포함해 37종, 전송 값은 전송 완료 표시와 미확정 여부 두 가지를 조합하고 부재를 포함해 73종이다. 서버는 부재 또는 리비전 두 개와 본문 세 개를 조합해 7종이며 거절 레이어의 유무도 바꿨다.
- 총 37,814건의 결과가 일치했다. 초안 37,092건, 재전송 357건, 충족 365건이다. 잘못된 입력도 포함한 조합 검사로 실제 사용 빈도나 저장 시점의 경쟁 상태를 측정하지 않는다.

## 규모와 탐색 비용

| 기존 파일              | 이전 줄 | 이후 줄 | 새 파일              | 새 파일 줄 |
| ---------------------- | ------: | ------: | -------------------- | ---------: |
| memoryTasks.ts         |   2,318 |   2,279 | limits.ts            |         41 |
| parser.svelte.ts       |   2,371 |   2,369 | hash.ts              |          4 |
| journalRecovery.ts     |   2,903 |   2,828 | recoveryDecisions.ts |         79 |
| resourceSync.svelte.ts |   7,951 |   7,937 | sameJson.ts          |         16 |

기존 네 파일에서 130줄이 줄고 새 모듈에 140줄이 생겼다. 호출부의 타입 import 분리까지 포함하면 운영 코드는 **11줄 순증**이다. 전체 그래프의 운영 모듈은 1,016개에서 1,020개로 늘었다. 정적 순환 그룹 수는 10개, 동적 import까지 포함한 그룹 수는 7개로 유지됐다.

| 해당 기능을 직접 import할 때 도달하는 내부 모듈 | 이전 | 이후 |
| ----------------------------------------------- | ---: | ---: |
| 한도 기본값                                     |  228 |    1 |
| 해시 계산                                       |  221 |    1 |
| 레코드 판정                                     |  229 |    2 |
| JSON 비교                                       |  221 |    1 |

시작 모듈 자체와 정적 값 의존성을 재귀적으로 센 수치다. 외부 패키지, 동적 import, 타입 전용 연결, 테스트를 제외했다. **새 모듈을 직접 사용하는 경우의 차이**다. 기존 경로를 쓰면 여전히 큰 그래프를 읽는다. 예컨대 `journalRecovery.ts`의 도달 범위는 오히려 229개에서 232개로 늘었다.

[기존 탐색 질문](14-navigation.md)의 근거 구간을 바이트 단위로 다시 찾아 비교했다. 알림(51줄), 채팅 복구(248줄), 플러그인 권한(218줄) 모두 내용과 분량은 그대로였다. 채팅 복구의 세 구간만 349–523, 805–820, 2539–2549행으로 이동했다. 따라서 일반적인 에이전트 작업에서 55~75%를 절감한다는 기존 추정은 이번 결과로 뒷받침되지 않는다.

## 재측정 방법

저장소 루트에서 다음 명령을 실행한다. [분석 스크립트](graph-review.mjs)의 `--measure`는 새로 만든 미추적 소스도 포함한다. 기준 커밋에서는 [기존 분류](09-graph-review.md)와 같이 CSS와 외부 패키지를 제외한다.

```sh
script="$PWD/docs/audits/large-files/graph-review.mjs"
node "$script" --measure
base=$(mktemp -d)
git archive 433a985e0 src server shared | tar -x -C "$base"
git -C "$base" init -q
git -C "$base" add -f src server shared
(cd "$base" && node "$script" --measure)
rm -r "$base"
```

## 검증 결과와 해석

- 최종 `pnpm --silent test:agent` 전체 기본 검사에서 988개 파일, 22,594건 통과, 82건 건너뜀으로 종료했다. 처리되지 않은 오류는 없었다.

- 기준선과 같은 9개 파일에서 변경 전 455건, 변경 후 457건이 통과했다. 자산 키 자동 생성과 UUID 대체 검사 두 건이 늘었다. 해시 바이트 범위와 복구 판정·JSON 비교의 새 단위 테스트는 이 9개에 포함되지 않는다.
- 최초 전체 실행에서 발견한 두 테스트 의존성을 수정했다. 모듈 가져오기 재시도 테스트는 실제 아이콘 키가 누락됐다는 서버 응답을 명시했다. 콜백 테스트는 기존 공용 모듈 모의를 사용해 파서의 초기화 경로와 분리했다. 해당 22건이 통과했고, 별도 복사본에서 모의 없이 MCP 레지스트리만 불러와도 변경 전후 모두 초기화 오류가 없었다.
- `pnpm check:changed` 4개 프로그램, `pnpm check:tests` 1,025개 파일, `pnpm check:docs`, 대상별 Prettier와 `git diff --check`가 통과했다. 문서 검사에서 `memory.md`가 권장 크기에 근접했다. `resourceSyncHydration.test.ts`의 느린 테스트 1건도 통과했다.
- `pnpm --silent test:agent --e2e --e2e-since=HEAD`는 35건 중 28건이 통과했다. 새 환경에서 7건을 두 묶음으로 분리해 재실행했을 때 6건이 통과했다. 최초 비교 화면 세 건에는 앞선 플러그인 출력인 `Plugin=SECOND`가 남아 있었다. 나머지 일시적 실패의 원인은 확정하지 않았다.
- [플러그인 표시 테스트](../../../e2e/transformAndWindowedSeam.spec.ts#L424)는 변경 전과 후에 동일하게 실패했다. [테스트 정리 코드](../../../e2e/transformAndWindowedSeam.spec.ts#L200)가 원본이 없던 `pluginPermissions`를 삭제하려 하고 [서버](../../../server/src/data/resourceStore.ts#L2163)가 단일 레코드 삭제를 HTTP 400으로 거부한다. 두 버전 모두 아래 명령으로 채팅 바인딩은 통과하고 정리 오류만 남았다. 해당 정리 로직과 서버 정책은 이번 작업에서 유지했다.

```sh
pnpm --silent test:agent --e2e e2e/chatBinding.spec.ts e2e/transformAndWindowedSeam.spec.ts -g 'an unbound chat refuses|a v3 display handler'
pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts e2e/transformGolden.spec.ts -g 'readAsset without|a detached Send|the server transform reproduces|a display trigger|same render holds'
```
