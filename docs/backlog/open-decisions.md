# Open Decisions

Product and design questions the [surveys](../reports/surveys/README.md) and one regression analysis left to the owner. They sat at the bottom of the surveys index until 2026-11-11; the questions that were already answered then (server thumbnails, the upstream backup import, the upstream `.bin` stance, the fix crosscheck, direct asset URLs, the stage spinner) were dropped, and their outcomes are in the [plan archive](../archived-plan/README.md).

The rest were read against the later plans and the code on 2026-11-11: a question a plan settled was removed, and one settled in part was cut to what is still open.

## HaejeokRisuai ([§5](../reports/surveys/haejeok-feature-survey.md#5-open-questions))

- Branch model for persistent in-chat branches (A1): a message tree inside one chat record, or linked chats with a parent pointer.
- Should chat tabs with split panes (A6) be added now that Per-Chat Send supports concurrent sends in one tab? BTW threads (A7) were taken up on 2026-11-14 as the OOC Session plan, which landed the same day ([archive](../archived-plan/README.md)).
- Whether to pursue Termux/Android hosting (E3), which hinges on `onnxruntime-node` running there.

## RisuNest ([§3](../reports/surveys/risunest-ideas.md#3-open-questions))

- Plugin storage isolation (item 11): does any plugin in use intentionally read another plugin's keys and need access after those keys become owned? Since 2026-12-25 a database read leaves out what other plugins store for themselves (`997f1ab7c`), so the question is left for the shared stores.

## CBS compatibility

- Should the Playground drop the [unrecognized colon alias](known-issues.md#cbs-renderingruntime), or should `{{:}}` start
  producing a colon? Accepting it would change the output of cards that currently display the literal input.
- Should `#when::3::tis::3::or::7::tis::7` keep evaluating from the right, or should both toggle comparisons run
  before `or`? With the test toggles set to their names, the current grouping hides the body. The alternative shows
  it. The proposed grouping remains skipped in `src/ts/parser/tests/cbs/conditionals.test.ts`.

## Mistake sweeps fix round

Left by the fixes of [the audit of 2026-12-24](../reports/audits/codebase/mistake-sweeps-2026-12-24.md#fixed-2026-12-25). Smaller points with a suggestion each are in its [left-after-fixes.md](../reports/audits/codebase/mistake-sweeps-2026-12-24/left-after-fixes.md).

- Should the question about pictures from the web also offer "for all my characters"? Today every card asks once for each server. Suggested: yes, for one server at a time, and it can be undone in the settings.
- Should HypaV3 summaries always get at least 2,000 tokens, whatever "Max Response Size" says? New presets start at 500. A summary that is cut off is not stored, so its messages are missing from the prompt until the limit is raised, and every reply pays for one more try. Suggested: yes. It takes about 25 lines in ten files.
- Should the Claude cache renewal ("Claude Caching Retrival", off by default) also end when an earlier message is edited or deleted, a module is taken off, an older checkpoint is loaded, another card version is chosen or a chat variable changes? Today it goes on with the prompt as it was, so what was taken back is sent up to five more times. Suggested: yes. It costs one cache miss at most. These are the questions Q7 to Q9 of [the audit of 2026-12-23](../reports/audits/codebase/dynamic-section-2026-12-23.md).
