# 작업별 코드 탐색 기준선

[로드맵](06-phased-refactoring-roadmap.md)의 55~75% 절감은 아직 검증할 수 없다. 기존 구조에서도 검색으로 읽을 범위를 좁힐 수 있다. 작업 전후에 동일한 질문에 답하기 위해 확인해야 하는 구현, 호출부, 검증 코드를 비교한다.

## 기준 커밋 433a985e0

| 질문                                                                     | 파일 수 | 연속 구간 수 |  줄 | 바이트 |
| ------------------------------------------------------------------------ | ------: | -----------: | --: | -----: |
| notice · 저장 거부 알림은 어디서 조합되고 어떤 조건에서 사라지는가?      |       3 |            5 |  51 |  2,803 |
| journal · 서버 리비전이 바뀌었을 때 메시지 변경을 다시 적용할 수 있는가? |       2 |            4 | 248 | 12,322 |
| permission · 기존 허용 항목의 재확인 창을 Escape로 닫으면 다시 묻는가?   |       2 |            5 | 218 | 10,519 |

각 질문을 설명하는 근거로 선택한 구간의 크기다. 전체 탐색 로그, 실제 모델 입력 토큰, 작업 시간이나 수정에 필요한 최소 분량은 측정하지 않았다. 검색 결과, 가이드와 도구 출력도 표에서 제외했다. 표본은 서로 다른 세 가지 질문으로 한정했다.

- **notice** — `refusedNotice`는 문구를 조합한다. `ReloadNotice.svelte`에서 거부된 초안 목록을 구분해 표시한다. 테스트는 검토 화면을 열면 알림이 숨고, 닫으면 돌아오며, 초안이 사라지면 알림이 사라지는 경우를 확인한다. 문구 함수만 옮겨도 이 세 역할은 함께 확인해야 한다.
- **journal** — `decideChatRecovery`가 리비전 변경 여부를 전달한다. `decideChatOpsRecovery`의 최종 판정에서 이미 반영된 결과는 satisfied, 미반영 상태에서 리비전이 그대로인 경우에만 replay 후보가 된다. 이 결과를 부팅 시 소비하는 곳에서는 조건에 따라 미전송 초안 판정까지 이어진다. 통째로 교체하는 연산이나 수동 적용까지 일반화하면 안 된다.
- **permission** — `getDatabase`의 주기적 재확인은 기존 허용이 있는 상태에서 닫아도 그 권한이 유지된다. `declineQuestion`의 closed 경로는 페이지 메모리에 기록하며 영구 거절을 저장하기 전에 반환한다. 테스트는 같은 페이지에서 플러그인을 다시 로드해도 질문이 한 번만 나오는지 확인한다.

## 재측정

저장소 루트에서 아래 Python 3 코드를 실행한다. 각 범위는 양 끝을 포함한다. 변경 후에는 기존 표를 유지하고 새 커밋에서 같은 질문의 판정, 호출, 테스트 위치를 다시 찾아 별도 표로 기록한다. 이름 변경과 재수출을 따라간 구간도 포함한다. 실제 작업 비용을 평가할 때는 별도 세션에서 질문만 제공하고, 검색 실패와 재열람을 포함한 전체 출력량, 정답과 누락 조건, 확인한 테스트를 함께 기록한다.

```python
from subprocess import check_output
rev = "433a985e0"
tasks = {
    "notice": {
        "src/ts/storage/chatStore.svelte.ts": [(8180, 8192)],
        "src/lib/Others/ReloadNotice.svelte": [(3, 5), (31, 34), (71, 73)],
        "src/lib/Others/ReloadNotice.drafts.test.ts": [(180, 207)],
    },
    "journal": {
        "src/ts/storage/journalRecovery.ts": [(424, 598), (880, 895), (2614, 2624)],
        "src/ts/storage/tests/journalRecovery.test.ts": [(136, 181)],
    },
    "permission": {
        "src/ts/plugins/apiV3/v3.svelte.ts": [(1534, 1665), (1668, 1720), (4140, 4143), (4672, 4683)],
        "src/ts/plugins/apiV3/permissions.test.ts": [(697, 713)],
    },
}
for name, files in tasks.items():
    spans = []
    for path, ranges in files.items():
        lines = check_output(["git", "show", rev + ":" + path]).splitlines(True)
        for start, end in ranges:
            assert 0 < start <= end <= len(lines)
            spans.append(lines[start-1:end])
    print(name, len(files), len(spans), sum(map(len, spans)), sum(len(b"".join(s)) for s in spans))
```

아래 명령으로 세 파일에서 기본 실행 대상인 테스트 175개가 통과했다. 이는 현재 동작에 대한 기준선이며 추출 후 결과나 별도 결함의 재현 여부를 보증하지 않는다.

```sh
pnpm --silent test:agent src/lib/Others/ReloadNotice.drafts.test.ts src/ts/storage/tests/journalRecovery.test.ts src/ts/plugins/apiV3/permissions.test.ts
```
