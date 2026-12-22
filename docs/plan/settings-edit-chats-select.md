# Settings Edit, Chats Select Plan

Status: drafted 2026-12-22 at `e796cc98d` from the owner's rule of the same day. Not audited yet. O1 to O5 are the
owner's decisions. P1 to P9 are this plan's own: the owner accepted P4, P6, and P7 the same day, and the rest are open to
the owner's change. Landed: none.

Sources: `selection` and its setters in `src/ts/storage/selection.svelte.ts`; the `active*` and `edited*` families,
`missingScopeTarget`, and `tabSelectionIds` in `src/ts/storage/settingsViews.svelte.ts`; `chatDisplayIds`,
`chatBinding`, `chatsBoundTo`, and `initialChatBinding` in `src/ts/storage/chatBinding.svelte.ts`; `chatHypaV3Preset` in
`shared/chatMemory.ts`; `selectedHypaV3Preset` in `shared/hypaV3Presets.ts`; `resolveTranslatorPreset` in
`shared/translation/chatSettings.ts`; `checkChatBinding` in `server/src/jobs/chatBinding.ts`; and the files each slice
names. The identifiers are the anchors. Verify each cited location again before editing (STRUCTURE.md protocol step 5).

## Goal

A model request never leaves with a model the user did not knowingly choose. One rule gives that: **the settings screen
only edits, and the place that uses a preset selects it.**

- Opening, adding, or importing a preset in the settings changes nothing that a chat or another feature runs with.
- A chat's selections change only on the chat screen, and the chat screen edits no preset without saying so.
- A request takes its model preset from an explicit selection, or it is refused.

Not goals: a default model preset, prompt preset, or persona (O2); what a chat with complete settings sends.

## Current State

- **Model, prompt, and persona follow the rule for sends.** A send resolves the chat's own ids with no fallback
  (`resolveChatBinding`). The settings pages edit the tab's selection through the `edited*` family, and only the binding
  panel binds. That split landed with the Sidebar-Only Chat Binding plan (`a8f624aff`).
- **The memory preset does not.** `hypaV3Presets.selectedId` is both the preset the Memory page shows and the default of
  every chat without `memoryPresetId`. In `MemorySettings.svelte`, picking, adding, or importing a preset calls
  `selectMemoryPreset`, which writes that default for every device. When the open chat owns the shown preset
  (`chatOwnsPreset`), the same actions write the chat's `memoryPresetId` instead. Both were reproduced in the app on
  2026-12-22. The preset decides requests: it holds `summarizationModel` and the writer's `stageProfiles`.
- **The translator preset does not either.** `TranslatorPresetSettings.svelte` writes `translatorPresets.selectedId` on a
  pick, an add, and an import. That id is the preset of every chat without `translatorPresetId`, and its steps can name
  connections. Read in the code only.
- **Deleting the default moves it silently.** Both pages set `selectedId` to the first remaining preset.
- **A chat's translation can run on the settings' preset.** `chatDisplayIds` fills an unset or deleted field from the
  tab's selection. `runRequest` in `storedTranslation.svelte.ts` and `renderedLLMContext` in `translator.ts` send those
  ids. The server accepts them: `checkChatBinding` in `display` mode takes the sent id for an unset or gone field. So a
  chat whose model preset was deleted translates with the preset last opened in the settings. A step on a named
  connection still uses the scope's model preset.
- **Requests with no chat selected do the same.** `requestChatDataMain`, `requestServer`, `chatlessRequestIds`,
  `IrisModal.svelte`, and `aiaccess.ts` read the `active*` family, which falls back to the tab's selection. The callers
  are Iris, the playground's subtitle, image translation, and translation tools, composer and TTS translation, plugin
  `runLLMModel` calls without a hook, and the AI access tool. With a chat selected they use that chat's bound records.
- **The chat's preset pickers edit.** `botpreset.svelte` serves the settings and the binding panel, and only the header
  line and the pick depend on `chatRef`. Add, rename, copy, move, archive, import, export, and delete all work in the
  chat's picker. `listedPersona.svelte` only picks.
- **Hotkeys pick for the settings while a chat is open.** Ctrl+1..9 calls `pickBinding(…, null)` and shows "Changed to
  Preset". The `presets`, `persona`, and `modelSelect` hotkeys and `quickMenu` open the settings' lists.

## Decisions

Owner, 2026-12-22:

- **O1. The settings screen only edits. The chat screen only selects.**
- **O2. A new character's first chat stays unset.** A model carried over silently is the harm: an expensive one runs
  unnoticed, or a weak one gives poor answers and nobody learns why. An explicit pick is the accepted cost. Inheriting
  between chats of one character is intended. `initialChatBinding` does not change.
- **O3. Memory and translator presets keep a default, and only a "Set as default" action changes it.**
- **O4. The page says when the shown preset is not the default.**
- **O5. Rendering may borrow the settings' preset for an unset chat.** What must not happen is a request to a model the
  user is not aware of. Display regex, toggles, and names stay on `chatDisplayIds`.

This plan's own:

- **P1. O5 covers rendering, not a translation.** A translation shows text but sends a model request, so it follows the
  request rule. This is the one place where the display ids reach a model.
- **P2. A translation is admitted on the model preset as a send is.** Unset, gone, and awaiting review all refuse. The
  prompt preset and persona may still be borrowed, since neither names a model.
- **P3. The edit target is per tab and not stored.** It starts at the default and is kept by id, so a default changed on
  another device does not switch the page while the user types.
- **P4. The default preset cannot be deleted.** The user sets another default first. Moving it for them is the silent
  change O3 rules out.
- **P5. Requests outside a chat share one stored choice**, `chatlessModelPresetId` in the `ui` section, unset at first.
  Each screen that uses it shows it. One choice per tool would repeat the same question with little gain.
- **P6. Plugin and AI access calls without a chat follow P5.** A plugin that calls a model from the home screen fails
  until the user chooses. The alternative is to keep today's fallback for them, which leaves the hole open.
- **P7. Ctrl+1..9 works only while the settings are open.** Elsewhere the key is still consumed, so the browser does not
  switch tabs, and a toast says where the preset is chosen. One keypress is too easy to press by mistake for a selection.
- **P8. The preset, persona, and model list hotkeys and the quick menu open the open chat's picker.** With the settings
  open they open the settings' list. At home they open the matching settings page.
- **P9. Two dialogs may still change a preset from a chat**: the dynamic-slot dialog (`dynamicSlotGuard.ts`) and the OOC
  toggle offer (`answerOocToggleOffer`). Both ask first. Their text must say the change reaches every chat that uses the
  preset.

## Rules For Every Slice

- V1 to V9 apply. Each slice updates the guides it names (`pnpm docs:owner <path>`, `pnpm check:docs`).
- Strings follow `docs/ux-copy.md`: `en.ts` first, `ko.ts` in the same change, checked on the rendered screen.
- Full checks: `pnpm check`, `pnpm check:docs`, `pnpm format:check`, `pnpm --silent test:agent`, and the specs
  `pnpm --silent test:agent --e2e` selects for the diff.
- Workflows: `opus-lite` for a _small_ slice, `opus-workflow` for a _hard_ slice.

## Order

1 before 2 (2 reuses its edit target and notice). 3 and 5 before 4 (4 edits the same request code as 3 and opens the
picker 5 changes). 1, 3, and 5 can run at the same time.

## Slice 1. The Memory page edits its own target (_hard_, `settings-i18n.md`, `memory.md`)

New: `src/ts/storage/editedPresets.svelte.ts` with its test, and `src/lib/Setting/DefaultPresetNotice.svelte`. Existing:
`MemorySettings.svelte`, `StructuredMemoryPrompts.svelte`, `HypaV3Modal/modal-header.svelte`,
`StructuredMemory/SettingsTab.svelte`, `ContextMeter.svelte`, `en.ts`, `ko.ts`.

- **Edit target** (P3). `editedMemoryPreset()` returns the target's record, else the default. `editMemoryPreset(id)` sets
  it. A target that is deleted falls back to the default. Nothing here writes `selectedId` or a chat.
- **The page.** The picker, add, and import move the edit target only. `chatOwnsPreset`, `presetTarget`, and the
  `editingChatPreset` note are removed. The page no longer imports `setChatMemoryPreset`.
- **Default** (O3, O4). The picker marks the default's row. When another preset is shown, the notice names the default
  and offers "Set as default", the only write of `selectedId` on the page. One line says that chats without their own
  preset use the default.
- **Delete** (P4). The default is refused with the next step in the message. For another preset, the confirmation counts
  the chats that name it (`countChatEntries`) and says they will use the default.
- **Links from a chat.** The three "open memory settings" actions set the edit target to that chat's effective preset
  (`chatHypaV3Preset`) before they open the page.
- **Test run.** `pressMemoryTest` runs the open chat's effective preset on the server. The button is enabled only while
  the shown preset is that one. Otherwise a hint says why.
- The budget estimates keep reading the open chat (`active*`). They send nothing.
- Tests: with a chat that owns X, one that follows the default Y, and Z shown, no page action changes X, Y, or either
  chat; "Set as default" changes only `selectedId`; the notice appears and disappears; the default cannot be deleted; the
  three links open the chat's preset; the test run is disabled for another preset. The assertions in
  `MemorySettings.*.test.ts` that expect `selectedId` to follow a pick change to the edit target.

## Slice 2. The translator preset page edits its own target (_small_, `translation.md`)

Existing: `TranslatorPresetSettings.svelte`, `ChatTranslationPanel.svelte`, `en.ts`, `ko.ts`.

- `editedTranslatorPreset()` and `editTranslatorPreset(id)` join the module of slice 1. Pick, add, and import move the
  edit target. The notice, the default mark, and the delete rules are those of slice 1.
- The chat panel calls the default "Default (name)", as the memory panel does, in place of "Global (name)".
- `globalTranslatorPreset` keeps reading `selectedId`. The playground translates with the default, not the edit target.
- Tests: as slice 1, for the translator.

## Slice 3. A chat's translation needs the chat's model preset (_hard_, `translation.md`, `chat-metadata.md`)

Existing: `storedTranslation.svelte.ts`, `translator.ts`, `chatBinding.svelte.ts`, `server/src/jobs/chatBinding.ts`,
`server/src/jobs/jobScope.ts`, `server/src/translation/runner.ts`, `en.ts`, `ko.ts`.

- **Server.** `checkChatBinding` gains the mode `translation`: `display`, plus the model preset must be bound, exist, be
  the sent one, and await no review (P2). A refusal is `chatBindingIncomplete` with that problem. The runner's start, the
  joiner's check, and the send hand-off use it. Rendering keeps `display`.
- **Client.** A resolver beside `chatDisplayIds` gives a chat's request ids, or the model preset's problem.
  `runRequest` and `renderedLLMContext` use it, HTML export included. Only the LLM translator is checked: DeepL, Google,
  and the others name no model preset.
- **What the user sees.** Stored and cached translations still show. A translation the user asked for reports the problem
  with `chatBindingRefusalText`. An automatic one leaves the original text and raises no alert, since a rendered chat
  would otherwise raise one per message.
- Tests: on both sides, unset, gone, and in-review model presets send nothing while the tab selects another preset; a
  bound one sends its own id; a cached translation shows without a request; an automatic translation raises no alert; a
  non-LLM translator is unaffected. V6: each refusal test fails with the display ids restored.

## Slice 4. Requests outside a chat use an explicit choice (_hard_, `llm-requests.md`, `ui-theming.md`, `global-api.md`)

Existing: `shared/sections.ts`, `shared/database.ts`, the `ui` normalizer in `server/src/data/normalize/`, `request.ts`,
`transport.ts`, `translator.ts`, `aiaccess.ts`, `IrisModal.svelte`, the playground's subtitle, image translation, and
translation tools, `stores.svelte.ts`, `App.svelte`, `botpreset.svelte`, `en.ts`, `ko.ts`.

- **Resolver.** One function answers the model preset of a request without its own chat: the selected chat's bound one
  when a chat is selected, else `chatlessModelPresetId` (P5). An unset or gone answer refuses the request with the reason.
  Every reader listed under Current State uses it. No request reads `activeModelPreset.id` any more.
- **Selection.** Each of those screens shows a "Model preset" row with the name in use. At home it opens the model preset
  picker for this choice. With a chat selected, Iris shows that chat's preset and does not offer another.
- **Plugins** (P6). A refused `runLLMModel` returns its usual failed result with the reason.
- Tests: no chat and no choice sends nothing from each caller; with a choice, each sends its id whatever the settings show;
  a selected chat's preset wins; a deleted choice refuses. One test asserts that opening another model preset in the
  settings changes no request.

## Slice 5. The chat's picker only picks (_small_, `settings-i18n.md`, `app-shell.md`, `chat-metadata.md`)

Existing: `botpreset.svelte`, `listedPersona.svelte`, `hotkey.ts`, `dynamicSlotGuard.ts`, `OocPanel.svelte`, `en.ts`,
`ko.ts`.

- With `chatRef`, `botpreset.svelte` shows the rows, folders, and the archived view, and no action that changes a preset
  or the list, drag and drop included.
- Both pickers get "Edit in settings" for the record the chat uses. It sets the edit target and opens the page, as
  `openPromptCacheSettings` does. It never binds.
- Hotkeys follow P7 and P8. The preset toast says what it changed: the preset being edited.
- The two dialogs of P9 say that the change reaches every chat that uses the preset.
- Tests: the picker with and without `chatRef`; the link for each field; every hotkey at home, in a chat, and with the
  settings open over a chat, with the chat's binding unchanged by Ctrl+1..9.

## Copy

Drafts for the owner's review. Final text is checked on the screen.

| Place                      | English                                                                | Korean                                                                               |
| -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Notice (O4)                | `Not the default preset. Default: {name}`                              | `기본값이 아닌 프리셋입니다. 현재 기본값: {name}`                                    |
| Button                     | `Set as default`                                                       | `기본값으로 지정`                                                                    |
| Help                       | `Chats without their own preset use the default.`                      | `프리셋을 따로 고르지 않은 채팅은 기본값을 사용합니다.`                              |
| Delete refused (P4)        | `This is the default preset. Set another one as default to delete it.` | `기본값으로 지정된 프리셋입니다. 삭제하려면 다른 프리셋을 기본값으로 지정해 주세요.` |
| Test run disabled          | `Only the preset the open chat uses can be tested.`                    | `열린 채팅이 사용하는 프리셋만 테스트할 수 있습니다.`                                |
| No choice outside a chat   | `Choose a model preset first.`                                         | `모델 프리셋을 먼저 선택해 주세요.`                                                  |
| Picker link                | `Edit in settings`                                                     | `설정에서 편집`                                                                      |
| Ctrl+1..9 outside settings | `Choose this chat's preset in the sidebar.`                            | `이 채팅의 프리셋은 사이드바에서 선택해 주세요.`                                     |
| Dialogs that edit a preset | `Applies to every chat that uses this preset.`                         | `이 프리셋을 사용하는 모든 채팅에 적용됩니다.`                                       |

## Not In This Plan

- **Refusing to render an unset chat** (O5).
- **A note on the Model, Prompt, and Persona pages about the open chat.** It was built and removed on 2026-11-17
  (`b3c473a5d`, `0bffafd92`).
- **Removing the tab selection from the RisuAI-compatible export and the plugin API's `selectedPersona`.** Both formats
  need one selected record.
- **Moving the shared streaming toggles out of the Model preset page.** They apply to every model preset and the page
  does not say so. It is a separate wording fix.
- **The prompt preset and persona of requests outside a chat.** They keep today's resolution, since neither names a model.

## Manual Checks

For the owner, after all slices:

1. In a chat that follows the memory default, open the settings, add a memory preset, and return: the chat still shows the
   old default. Press "Set as default": the chat shows the new one.
2. In a chat with its own memory preset, open another preset on the Memory page: the chat's preset does not change.
3. Delete the model preset a chat uses, open that chat, and translate a message: the app asks for a model preset and the
   request log has no new entry.
4. At home, open Iris and the subtitle tool before choosing a model preset: each asks for one and sends nothing.
5. In a chat, press Ctrl+2 and the preset hotkey: the first changes nothing in the chat, and the second opens the chat's
   picker without edit actions.
6. On a phone, the notice, the "Set as default" button, and the "Edit in settings" link fit and can be pressed.
