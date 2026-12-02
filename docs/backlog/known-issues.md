# Known Issues

Confirmed defects and advertised but unwired behavior, kept as one queue across the focused guides. The guides keep
their `Unconfirmed:` claims (reproduction comes first for those), their Limitations, and their Gotchas; a claim that
is confirmed moves here, and so does a [found issues](found-issues.md) entry once it is reproduced. Each entry is one
bullet under its owning guide, with its links pointed back at the guide, and says how it was reproduced; the Contents
list counts each guide's entries. Line numbers and identifiers drift: re-check the code before acting on an entry
(STRUCTURE.md protocol step 5), and delete it in the same commit that fixes it or shows it is gone. A defect the owner
decides to keep moves back to the guide as a Limitation with the decision. A new confirmed defect goes here, not into
the guide.

This file holds open entries only, written in the present tense. Do not add history here: which entries moved in
when, who fixed what and how, and what the owner decided about an entry that has left belong in the commit message of
the commit that moves, fixes, or closes it (`git log -- docs/backlog/known-issues.md`), and in the guide's Limitation
when the owner keeps the behavior. When a fix closes part of an entry, rewrite the entry to what is left.

## Contents

- [plugin-sandbox](#plugin-sandbox) (1)

## plugin-sandbox

Guide: [Plugin sandbox](../structure/plugin-sandbox.md#known-hazards).

- `pluginStorage` refuses a write the owner decided to allow. After an instance reads or writes key `k`, `setItem` and `removeItem` on `k` expect that version when the plugin passes no expectation (`storageExpectation` in `src/ts/plugins/apiV3/v3.svelte.ts`). Once another device's write to `k` reaches the tab, the plugin's next write rejects with "Plugin storage changed since it was read" (`setOwnedPluginStorageItem` and `removeOwnedPluginStorageItem` in `src/ts/storage/pluginStorageStore.svelte.ts`). `clear()` without an argument expects the global plugin-storage revision the instance last read, so it rejects after any plugin or device wrote any key. A plugin that writes from memory on every save fails on its second device; the owner's decision of 2026-11-17 kept such writes last-writer-wins per key for that reason. The checks should apply only when the caller passes an expectation (`getItemWithVersion`, the `options` argument). Read and traced by two readers at `af26a16c2`, not run.
