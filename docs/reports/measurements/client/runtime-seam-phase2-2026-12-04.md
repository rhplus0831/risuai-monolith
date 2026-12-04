# Runtime Seam Phase 2 close-out figures

Measured 2026-12-04 at `26d04f548` (the Runtime Seam & Cache Remediation Plan — Phase 2, slices P2-1 to P2-6 landed),
in headless Google Chrome 156.0.8078.47 on an AMD Ryzen 9 3950X (32 threads, 31 GiB) under WSL2 (Linux 6.18.58.1), Node
24.21.0, against the baselines of the
[runtime seam audit](../../audits/codebase/runtime-seam-audit-2026-12-03.md#21-key-wave-2-runtime-measurements-a1-a2-a3)
(at `d7c5c142a`). The wire and Long Task figures come from throwaway CDP probes that are not in the repository; the
render work counts come from `util/playwright/measureRenderWork.mjs`. Every figure ran on the Vite dev stack
(`startStack`) through `util/playwright/offline.sh`.

## Wire bytes

The fixture: one character, one chat of 150 alternating messages of 3,500 B each (inline CSS and prose), a Lua
`editDisplay` listener, a local mock provider, the service worker active. Unlike the audit's fixture it has no chat
assets and, except in the last table, no tab plugin, so aggregate download bytes compare only roughly. W is CDP encoded
download bytes (headers included), D decoded body bytes, upload the request bodies; WebSocket figures are payload bytes.

The open read a 30-row `chatWindows` window (rows 120 to 149, 4,204 W / 108,026 D) before either send.

| Two live-tail sends, no tab plugin  | Send #1     | Audit Send #1    | Send #2     | Audit Send #2 |
| ----------------------------------- | ----------- | ---------------- | ----------- | ------------- |
| HTTP download W / D                 | 2,214 / 647 | 93,291 / 811,760 | 2,073 / 771 | 3,843 / 993   |
| HTTP upload B                       | 2,461       | 397,951          | 2,855       | 3,357         |
| Whole-chat `chats` read W / D       | 0 / 0       | 56,220 / 544,206 | 0 / 0       | —             |
| Window reads                        | 0           | —                | 0           | —             |
| Transform targets / `cached: false` | 2 / 2       | 61 / 32          | 3 / 2       | —             |
| Job socket received B               | 12,788      | —                | 14,303      | —             |
| Feed socket received B              | 14,170      | —                | 14,695      | —             |

Both job sockets sent `chatPatch` frames and no whole-chat frame: the attach matched the tab's revision. A mismatched
revision, a resync or the callback barrier still sends the whole chat (not triggered here; the plan's Limitations).

- **Automatic Suggestions** (opened from the composer menu after the window settled): no chat read at all, against
  about 417 KB decoded in the audit; the provider received rows 140 to 149.
- **Open → Home → Reload → Reopen**: the reopen's one `/api/transform` request sent 30 `sourceDigest` targets and no
  `source` (12,278 B body; the audit uploaded 136,013 B of `targets[].source`), answered 30 `same` in 3,922 W, no
  `needSource`.
- **With a history-reading tab plugin** (a v3 `chatOutput` listener): Send #1 read the whole chat (13,947 W / 537,119 D)
  before opening the job socket, and Send #2 read nothing, as the plan keeps full hydration for a whole-history
  consumer.

Not measured: a Send or Continue from a detached older window, job attach or resync after a revision mismatch, paging
older rows, and the viewport-resize revisit.

## Warm chat switch

Chat A holds 100 messages and a greeting, chat B one message. The timed interval runs from the click that reopens A,
after A and B have settled once, until every body has rendered, tracked requests are idle and two animation frames have
passed. Long Tasks are renderer-main `RunTask` events of at least 50 ms, traced without coverage or the Profiler domain.
Median / p95 of 10 warm returns per fixture, at `c8c629a51` (before P2-6) and `26d04f548`; the work counts come from one
separate untimed return with coverage.

| Plain styled rows, no translation | Before          | After           |
| --------------------------------- | --------------- | --------------- |
| Longest Long Task (ms)            | 328.74 / 356.97 | 295.34 / 338.19 |
| Click to settled (ms)             | 451.84 / 481.08 | 423.41 / 465.97 |
| Markdown formatting calls         | 101             | 0               |
| DOMPurify calls                   | 101             | 0               |
| Style restorations                | 50              | 0               |

| `measureRenderWork` fixture, auto-translated | Before              | After           |
| -------------------------------------------- | ------------------- | --------------- |
| Longest Long Task (ms)                       | 286.71 / 308.95     | 262.39 / 294.66 |
| Long Task total (ms)                         | 346.42 / 437.61     | 312.34 / 381.85 |
| Click to settled (ms)                        | 1,111.74 / 1,288.39 | 867.74 / 932.91 |
| Markdown formatting calls                    | 101                 | 0               |
| Post-translation parses                      | 101                 | 0               |
| DOMPurify calls                              | 202                 | 0               |
| Style restorations                           | 100                 | 0               |

All 101 bodies hit the finished-row cache after P2-6, and every transform target answered `same` at both commits. The
audit's baseline was a 232.50 / 251.00 ms Long Task and 318.75 ms to settle on its own fixture and settle rule, so
these figures compare with it only roughly. The formatting work is gone, but one Long Task of about 260 to 340 ms
remains on every warm return; the traces do not attribute it to functions.

`ROWS=100 SCENARIOS=return,switch util/playwright/offline.sh node util/playwright/measureRenderWork.mjs` confirms the
counts on its own fixture: the return rendered no Markdown, `postTranslationParse`, substantive `trimMarkdown`,
`trimMarkdownSharingStyles` or `scopeCss` work and kept one registry sheet, with 101 `ParseMarkdown` entries.
