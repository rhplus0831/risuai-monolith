# Plugin chat instances in Chrome

Measured 2026-11-25 at `fda62cfd2` (the Plugin Chat Instances plan, [archived](../../../archived-plan/README.md), with
slices 1 to 4 landed) with `util/playwright/checkChatInstances.mjs`, in headless Google Chrome 156.0.8078.47 on an AMD
Ryzen 9 3950X (32 threads, 31 GiB) under WSL2 (Linux 6.18.58.1), Node 24.21.0. The check proves the feature in a real
browser and records how long a chat instance takes to become ready and what it costs in memory.

## Command and fixture

```bash
util/playwright/offline.sh node util/playwright/checkChatInstances.mjs
```

Ports default to `SERVER_PORT=6291` and `VITE_PORT=5391`. The check starts the dev stack (`startStack`) with a
loopback streaming mock provider and seeds six characters with one bound chat each, plus one v3 plugin. The plugin
record is `pluginFixtureOp`'s output with `chatInstances: true` and `instanceLocalKeys` set to the plugin's guard key.
Its `replacer` and `dbWrite` grants are seeded by script hash. The fixture plugin (about 4 KB) keeps the assumptions of
a plugin written for one page, one instance and one visible chat:

- a detached initializer registers its `beforeRequest` replacer and its `output` chat listener after the top-level
  script returned (it waits 50 ms first);
- it registers a setting and a floating button under fixed ids and unregisters both ids from `onUnload`;
- it writes a random startup token to the guard key and acts only while the stored token is its own;
- it acts on a reply only when the reply's character and chat indexes equal `getCurrentCharacterIndex` and
  `getCurrentChatIndex`, and only when its own replacer captured the request for that chat;
- its chat listener returns at once and commits a marker into the reply with `setChatToIndex` from a 200 ms timer. It
  reads the chat back and tries again every 250 ms while the reply's lock still refuses the write.

Sends start from page code (`sendChat` with a `target`), so two chats generate at once on one tab and the tab can show
a third chat.

## Cases

All five cases passed in four runs (25.8 to 26.2 s each), the last two back to back on the final file:

| Case                            | What it shows                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `two-chats-at-once`             | Two chats send while the tab shows one of them; both model requests are in flight before either stream ends. Each reply carries one marker with its own chat instance's token. Each instance's replacer and listener saw only its own chat. The main instance ran no hook. Both instances are ready and their sandboxes lack `allow-modals`.                                        |
| `later-client-keeps-guard`      | A second browser context loads the plugin. Its main instance reads back its own token from the guard key, and neither tab's synced plugin storage holds the key. The first tab's next reply in the same chat still gets its marker, from the same chat instance (same token, a second `acted` entry).                                                                               |
| `marker-while-third-chat-shown` | The tab shows a third chat while another chat sends. The marker lands with that chat instance's token. A 1 ms page sampler shows the selection stayed on the third chat from the send to the marker's write. The main instance ran no hook.                                                                                                                                         |
| `ui-after-disposal`             | After `disposeChatInstance`, the instance's unload callback ran (its log line appears) and its `unregisterUIPart` calls removed nothing. The setting and the button are still in their stores. Clicking the floating button and the settings entry in the UI each runs the main instance's callback once.                                                                           |
| `no-native-dialog`              | A native `confirm()` in a chat instance returns `false` in 0.1 to 0.3 ms, and the page's `dialog` event (which covers every frame) fires 0 times. In the same frame `alertConfirm` answers `false` and `getRootDocument` answers `null`. Control: the main instance's sandbox has `allow-modals`, and its `confirm()` raises exactly one `dialog` event, which the check dismisses. |

Every marker landed on its first attempt: by the 200 ms timer, the job had ended and the reply was unlocked (gamma:
206 to 208 ms from the listener to the confirmed write). No run logged a `did not become ready` or `Refused` plugin
warning, a page error, or unexpected egress.

The check catches a broken feature. With `chatInstancesWanted()` changed to return `false` (temporary, uncommitted,
then restored), `two-chats-at-once` failed: the main instance served both jobs, and its timer passed the location gate
only for the shown chat, so the other chat never got a marker. A copy of the check that skipped the first two cases
failed `marker-while-third-chat-shown` the same way (no marker on the sending chat).

## Readiness

Readiness is `chatInstanceReady`: the start answered `ready` and the instance registered as many hooks of each kind as
its main instance has. Settle is the guest's top-level script returning (`host.startup`, `SCRIPT_SETTLED`). There are
two methods:

- **Direct ensure**: the check calls `ensureChatInstances(ref)`, the call `runPinnedServerJob` makes, and times it on
  the page clock to the `start` promise and to the ensure's `wait` (woken by the registration that makes the instance
  ready). Six samples per run on one chat, each followed by `disposeChatInstance`.
- **First send**: a page sampler polls the chat instance table every 1 ms (about 4 ms in practice) during the first
  concurrent send and records the first sight of each row, its start's settle and the first ready answer.

| Run | Direct ensure: settle min / median / max (ms) | Direct ensure: ready min / median / max (ms) | First send settle / ready, alpha and beta (ms) |
| --: | --------------------------------------------: | -------------------------------------------: | ---------------------------------------------: |
|   2 |                              16 / 17.0 / 21.2 |                           67.5 / 68.2 / 72.5 |                               30 / 84, 12 / 65 |
|   3 |                            15.4 / 16.0 / 19.7 |                           66.5 / 67.0 / 70.8 |                               25 / 77, 13 / 66 |
|   4 |                            16.7 / 20.4 / 21.7 |                           67.8 / 71.2 / 73.3 |                               22 / 78, 13 / 68 |
|   5 |                            16.1 / 16.6 / 17.9 |                           67.1 / 67.4 / 68.8 |                               23 / 78, 13 / 66 |

A chat instance is ready about 67 to 73 ms after its start, and its script settles 50 ms or more before that. That
gap is the fixture's 50 ms wait plus two permission-checked registrations, which is why readiness, not the settle,
gates the job. The first instance of a run settles about 10 ms later than its sibling (the sandbox process's first
frame). A send therefore waits about 70 ms for a missing instance of a plugin this small. A real plugin's own
initializer time adds to it, up to the 15 s limit (`CHAT_INSTANCE_READY_MS`).

## Memory

Method: after the second context closed, the check disposes every chat instance and samples three times: zero chat
instances, after one direct ensure is ready, and after three more. Before each sample it waits 1.5 s, collects
garbage through CDP (`HeapProfiler.collectGarbage`) in the page and in every out-of-process sandbox frame, and waits
0.5 s. Processes come from the browser's CDP `SystemInfo.getProcessInfo`. Each process is read from
`/proc/<pid>/status` (`VmRSS`, `VmHWM`) and `/proc/<pid>/smaps_rollup` (`Pss`), and `VmHWM` is reset (`clear_refs` 5)
after each sample. A user-timing mark per frame, traced through the browser session, maps the page and each sandbox
frame to its pid. The JS heap is `Runtime.getHeapUsage` through a sandbox frame's CDP session.

Process layout: every plugin sandbox, the main instance and all chat instances, runs out of process, as Chrome iframe
targets (1, 2, then 5). All of them share one renderer process, separate from the page's (`sandbox processes` stayed
at 1 while the targets grew). The tab has four renderer processes in every phase. The two that hold neither the page
nor a sandbox are not attributed (about 79 and 148 MiB RSS, unchanged across phases); they are in the totals.

Zero / one / four chat instances, MiB (runs 4 and 5; run 3 agrees within 1 MiB on the sandbox rows, run 2 did not attribute processes yet):

| Figure                              |                 Run 4 |                 Run 5 |
| ----------------------------------- | --------------------: | --------------------: |
| Sandbox process RSS                 | 124.5 / 124.4 / 128.0 | 124.1 / 124.0 / 127.3 |
| Sandbox process PSS                 |    33.8 / 33.6 / 37.2 |    33.8 / 33.5 / 36.8 |
| Sandbox process `VmHWM` since reset | 124.5 / 124.4 / 128.0 | 124.1 / 124.0 / 127.3 |
| Sandbox isolate JS heap used        |       0.8 / 1.2 / 2.4 |       0.8 / 1.2 / 2.4 |
| Page process RSS                    | 364.5 / 357.4 / 358.4 | 362.9 / 362.6 / 356.1 |
| All four renderers RSS              | 714.6 / 707.4 / 712.0 | 711.7 / 711.3 / 708.1 |
| All four renderers PSS              | 354.6 / 350.8 / 355.4 | 353.7 / 353.3 / 353.5 |

- With this fixture, a chat instance costs about 0.4 MiB of JS heap (0.8 → 1.2 → 2.4 MiB, the same in every run) and
  about 1.1 to 1.2 MiB of sandbox process RSS and PSS each (+3.3 to 3.6 MiB for the three instances after the
  first). The first instance's RSS change is below the sampling noise, and so is any change in the page process and
  the tab total: the page moves by up to 7 MiB between samples with no chat instance change.
- The peak during the starts is no higher than the end state: the sandbox process's `VmHWM` since the previous reset
  equals its RSS at each sample.
- The figures are a floor. Each chat instance holds a full copy of its plugin (Limitations: "Each chat instance costs a
  full copy of the plugin in memory"), so a large bundle such as Asset Maid's adds its own script, heap and DOM per
  instance on top of the about 1 MiB a sandbox costs here. This report does not measure that bundle.

## Limits of this run

- One machine and one Chrome version. Single samples per phase; the sandbox rows repeat within 1 MiB across three
  runs, while the page and the totals do not resolve differences of a few MiB.
- Readiness timings come from a plugin with a 50 ms initializer. They show the host's overhead, not a real plugin's
  start.
- Sends start from page code, not the input box. The send path past `sendChat` (`runPinnedServerJob` and its ensure)
  is the one the UI uses.
- `ui-after-disposal` disposes with `disposeChatInstance` directly; the idle timer, the cap and chat removal call the
  same function and are covered by the unit tests, not here.
