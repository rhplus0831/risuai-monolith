# Large-File Structural Audit (`docs/audits/large-files/`)

> [!NOTE]
> [시범 리팩토링 세 건의 전후 비교](16-pilot-results.md)에서 실제 의존성 변화, 동작 검증 결과와 측정 방법을 확인할 수 있습니다. 아래 원본 감사는 변경 전 기준입니다.

- **Plan 1 server cycle verification**: See [17-server-cycle-results.md](./17-server-cycle-results.md) for the reproducible before-and-after graph comparison (`433a985e0` → `cb88d829c` → `9acc3813f`), named SCC membership, remaining routes, file metrics, and regression verification across the three targeted server cycles.

> [!IMPORTANT]
> **실행 전 [Sol 교차 검증 및 보완 감사](07-cross-validation.md)를 먼저 확인하세요.** 원보고서의 일부 결함 판정과 순환 의존성 해소 예측이 변경되었습니다. [대형 테스트 25개](10-test-audit.md)와 [시범 작업 순서](15-pilots.md)도 추가했습니다.

- **Baseline commit**: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00, branch `dev`)
- **Scope**: Read-only structural audit and refactoring design across the entire repository. **No refactoring was performed.**
- **Coverage**: 2,346 tracked code files surveyed; 1,017 production files (`src/`, `server/`, `shared/`, 396,223 lines); **55 production targets audited in depth** (6 files `>= 5,000L`, all 26 files `2,000–4,999L`, and 23 selected files `1,000–1,999L` — representing **152,276 lines / 38.4%** of all production code).

## Deliverables

| Document                                                                                   | Purpose                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [01-comprehensive-audit-report.md](./01-comprehensive-audit-report.md)                     | Executive summary, Phase 1 full census & git-churn analysis, concentration stats, cross-cutting findings, live defects/doc-drift side findings, and main-agent final cross-validation review                                                           |
| [02-measurement-methodology-and-criteria.md](./02-measurement-methodology-and-criteria.md) | Baseline metadata, git windows, `.git-blame-ignore-revs` handling, AST/lexical tooling, known limitations & heuristic corrections, C1–C5 selection criteria, 100-pt Necessity/Risk rubric, P0–P4 bands, uniform 11-section template                    |
| [03-all-files-statistics.csv](./03-all-files-statistics.csv)                               | Quantitative CSV for all 2,346 tracked code files (lines, lexical code/comment/blank, bytes, est. tokens `[E]`, AST complexity flat + closure-inclusive for 55 targets, imports/exports, 30d/90d/100c git stats, co-changes, classification)           |
| [04-dependency-analysis.md](./04-dependency-analysis.md)                                   | Repo-wide dependency graph (2,169 `src/`+`server/`+`shared/` files), all 10 static value-edge SCCs, 7 dynamic-value SCCs, 14 any-edge SCCs, root-cause edges & surgical leaf breakers, Mermaid dissolution diagrams, and canonical reconciled path map |
| [05-refactoring-priority-table.md](./05-refactoring-priority-table.md)                     | Sortable summary table and full 12-category score matrix for all 55 audited targets grouped P0–P4 with direct links to each report                                                                                                                     |
| [06-phased-refactoring-roadmap.md](./06-phased-refactoring-roadmap.md)                     | Execution Waves 0–4, conflict-avoidance matrix, test/design gates, verification recipes (`STRUCTURE.md` V1–V9), rollback procedures, tradeoff analysis, and governance recommendations                                                                 |
| [16-pilot-results.md](./16-pilot-results.md)                                               | Pilot before-and-after measurements (`limits.ts`, `hash.ts`, `recoveryDecisions.ts`, `sameJson.ts`) and baseline verification notes                                                                                                                    |
| [17-server-cycle-results.md](./17-server-cycle-results.md)                                 | Plan 1 server cycle verification (`433a985e0` → `cb88d829c` → `9acc3813f`): SCC counts (`10 → 7` static, `7 → 4` value), named membership, remaining routes, file sizes, compatibility checks, and regression/baseline E2E results                     |
| [`targets/`](./targets/)                                                                   | 55 standardized 11-section detailed audit reports (one file per audited target)                                                                                                                                                                        |

## At a Glance

- **P0 — Immediate structural risks**: **9** files (52,225L, ~605k est. tokens `[E]`)
- **P1 — Prioritized refactoring**: **8** files (27,725L, ~313k est. tokens `[E]`)
- **P2 — Test/design prerequisites first**: **15** files (32,231L, ~376k est. tokens `[E]`)
- **P3 — Incremental on future changes**: **16** files (30,336L, ~336k est. tokens `[E]`)
- **P4 — Keep current structure**: **7** files (9,759L, ~102k est. tokens `[E]`)
- **Verdicts**: `Structural redesign` **12** · `Partial extraction` **36** · `Keep as is` **7**
- **Repo health note**: All **55/55** reports passed exact 100-pt arithmetic verification, size-band consistency, and conflict review. Repository `git status` contains only files added under `docs/audits/large-files/`.
