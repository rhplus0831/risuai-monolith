<script module lang="ts">
    import { SvelteMap } from "svelte/reactivity";
    import { getModelInfoForMode } from "src/ts/model/modellist";
    import { chatBinding, chatContextIds } from "src/ts/storage/chatBinding.svelte";
    import {
        type ChatRef,
        chatEntry,
        chatHasUnackedWork,
        chatOwnerToken,
        chatWindow,
        findChat,
        isChatBehind,
        setChatMeta,
    } from "src/ts/storage/chatStore.svelte";
    import {
        resolvedEffectiveCharacterNow,
        resolveEffectiveCharacterSoon,
    } from "src/ts/storage/characterVersions.svelte";
    import { settings, activePreset, readPresetFieldOf, resolveModelSlot } from "src/ts/storage/settingsViews.svelte";
    import { getUserName, replacePlaceholders } from "../../ts/util";

    /**
     * What a chat's suggestion prompt is built from, taken when one of the chat's reservations
     * (`localSends`) began. `entry` is the registry's entry object of that reservation, which is also
     * the chat's ref: each reservation stores a new object, so its identity names the reservation.
     * `owner` is the character's `chatOwnerToken` at that time.
     */
    type InputSnapshot = { entry: ChatRef; owner: string; inputs: string };

    /**
     * The snapshots by chat key, at most one a chat. A reservation that owns one proves at its end
     * whether the prompt's inputs changed, so its start clears nothing. Module state, not an
     * instance's: the chat screen destroys this component while the selected chat loads and mounts
     * it again, and the new instance sees every running reservation as new. Without the snapshot it
     * would clear the suggestions of a reservation that changes nothing, and a reservation that
     * ended in between would never be compared. Not reactive, and the entries stay unproxied.
     */
    const inputSnapshots = new Map<string, InputSnapshot>();

    /**
     * The chats whose clear of stored suggestions still waits for its save. Settle that write before
     * reading the next prompt (detached reads require an idle chat). The instance that wrote the
     * clear may be destroyed before it is saved.
     */
    const unsavedClears = new Set<string>();

    const chatKeyOf = (ref: ChatRef) => `${ref.chaId}\u0000${ref.chatId}`;

    // A switch through a loading chat remounts the strip. Keep one deferred request per chat across
    // mounts and discard it if its owner is replaced, even when the ids are reused.
    const pendingChatOwners = new SvelteMap<string, string>();

    /**
     * By chat key, a hash of the last suggestion request when a token limit cut its answer off. Nothing is stored
     * for such an answer, so without this every mount and every reservation without a reply would pay for it again.
     */
    const cutOffRequests = new Map<string, string>();

    type SuggestionRows = NonNullable<ReturnType<typeof findChat>>["message"];

    /** The last ten rows when the held slice covers them. */
    function heldTail(ref: ChatRef): SuggestionRows | undefined {
        const messages = findChat(ref)?.message;
        if (!messages) return;
        const window = chatWindow(ref);
        if (window && (window.hasNewer || (messages.length < 10 && window.startIndex > 0))) return;
        return messages.slice(-10);
    }

    /**
     * Whether a clear of `ref`'s stored suggestions still waits for its save, with the chat's other
     * queued work. Read in an effect, it runs the effect again when the work is acknowledged.
     */
    function awaitsClearSave(ref: ChatRef): boolean {
        const key = chatKeyOf(ref);
        if (!unsavedClears.has(key)) return false;
        if (chatHasUnackedWork(ref)) return true;
        unsavedClears.delete(key);
        return false;
    }

    /**
     * Resolve the prompt context for `ref`, including its submodel profile and descriptor. A
     * reservation can prove its inputs unchanged only with a complete binding and a known card.
     */
    function promptContext(ref: ChatRef) {
        try {
            const character = resolvedEffectiveCharacterNow(ref).character;
            if (!character) return null;
            const binding = chatBinding(ref);
            if (!binding?.ok) return null;
            const ids = chatContextIds(binding.ids);
            const prompt = readPresetFieldOf(ids, "autoSuggestPrompt");
            if (typeof prompt !== "string") return null;
            return {
                character: character.name,
                user: getUserName(ref),
                ids,
                prompt,
                slot: resolveModelSlot("submodel", ids),
                model: getModelInfoForMode("submodel", ids).id,
            };
        } catch {
            return null;
        }
    }

    /** A reservation requires a resolved context. A request also records the actual rows it used. */
    function suggestionInputs(ref: ChatRef, requestedRows?: SuggestionRows): string | null {
        const rows = requestedRows ?? heldTail(ref);
        if (!rows) return null;
        const context = promptContext(ref);
        if (!context && !requestedRows) return null;
        return JSON.stringify({ messages: rows.map(({ chatId, role, data }) => ({ chatId, role, data })), context });
    }

    /**
     * Compares a snapshot whose reservation ended with the chat as it is now and drops it; returns
     * true while it must wait instead, because the chat is not loaded. Unchanged inputs write
     * nothing. Changed or unreadable inputs, or a chat known to be behind the server, clear the
     * stored suggestions when there are any, and note the clear in `unsavedClears`. A chat that is
     * gone or belongs to another owner lifetime is left alone.
     */
    function settleInputSnapshot(key: string, snapshot: InputSnapshot): boolean {
        const ref = snapshot.entry;
        const drop = () => {
            if (inputSnapshots.get(key) === snapshot) inputSnapshots.delete(key);
        };
        if (!chatEntry(ref) || chatOwnerToken(ref.chaId) !== snapshot.owner) {
            drop();
            return false;
        }
        const chat = findChat(ref);
        if (!chat) return true;
        drop();
        if ((isChatBehind(ref) || suggestionInputs(ref) !== snapshot.inputs) && chat.suggestMessages?.length) {
            setChatMeta(ref, { suggestMessages: [] });
            unsavedClears.add(key);
        }
        return false;
    }
</script>

<script lang="ts">
    import { selectedCharacter, type ClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { requestChatData } from "src/ts/process/request/request";
    import { type OpenAIChat } from "../../ts/process/index.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import { generatingBadgeKeys } from "src/ts/process/chatStatus.svelte";
    import { translate } from "src/ts/translator/translator";
    import { chatAutoTranslate } from "src/ts/translator/chatTranslation.svelte";
    import { CornerDownLeft, LanguagesIcon, RefreshCcwIcon } from "@lucide/svelte";
    import { alertConfirm } from "src/ts/alert";
    import { keepClear } from "src/ts/gui/keepClear.svelte";
    import { tooltip } from "src/ts/gui/tooltip";
    import { language } from "src/lang";
    import { onDestroy, untrack } from "svelte";
    import { withoutHiddenCalls } from "../../../shared/cbs/comments.ts";
    import { removeThoughtsBlocks } from "../../../shared/llm/responseChecks.ts";
    import { isProtectedTranslationLine } from "../../../shared/translation/pipeline.ts";
    import { parseRevisionToken } from "../../../shared/resources.ts";
    import { textHash } from "../../../shared/textHash.ts";
    import {
        heldChatRevision,
        isChatStreamedHere,
        readDetachedChatRows,
        ensureFullChatLoaded,
        pinChat,
        currentChatRef,
        selectedChat,
        selectedChatId,
    } from "src/ts/storage/chatStore.svelte";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { ParseMarkdown } from "src/ts/parser/parser.svelte";
    import { mediaGate } from "src/ts/parser/remoteMediaTrust.svelte";
    import { defaultAutoSuggestPrompt, legacyAutoSuggestPrompt } from "../../ts/storage/defaultPrompts.js";
    import { auxRequestRefusal, onWithheldChange } from "src/ts/plugins/devicePlugins";

    const subModel = $derived(getModelInfoForMode("submodel").id);
    const currentCharacter = $derived(selectedCharacter());
    interface Props {
        send: () => any;
        /** Puts a suggestion in the message box, or with `add` on a new line below the text already there. */
        messageInput: (string: string, add?: boolean) => any;
        /** Asks before a sent suggestion replaces a message in progress. Undefined when there is none. */
        confirmSend?: () => Promise<boolean> | undefined;
    }

    let { send, messageInput, confirmSend }: Props = $props();
    let suggestMessages: readonly string[] = $state(selectedChat()?.suggestMessages);
    let suggestMessagesTranslated: string[] = $state();
    /** Whether the suggestions show translated: the chat's `autoTranslate` until clicked. */
    let toggleTranslate: boolean = $state(false);
    /** The chat and flag `toggleTranslate` was last started from: a change of either starts it again. */
    let toggleSource: string | null = null;
    let progress: boolean = $state();
    /** The chat and owner a running request is for, or null. */
    let progressChatRef: (ChatRef & { owner: string }) | null = null;
    let abortController: AbortController | undefined;
    let suggestionRequestId = 0;
    let chatId: string | null = $state(null);
    /** This tab's sends (`localSends`), as the subscription below last saw them. */
    let sends: ReadonlyMap<string, ChatRef | null> = $state.raw(new Map());
    /** The chat whose last request a withheld plugin refused, or whose answer a token limit cut off, or null. */
    let refusedChatRef: (ChatRef & { cutOff?: true }) | null = $state.raw(null);
    /** Bumped when the withheld plugins change: `auxRequestRefusal` reads module state Svelte does not track. */
    let withheldRevision = $state(0);
    const stopWithheldWatch = onWithheldChange(() => {
        withheldRevision += 1;
    });
    /** The refusal line: shown while the selected chat is the refused one and a plugin's refusal still holds. */
    const refusalLine = $derived.by(() => {
        void withheldRevision;
        if (refusedChatRef === null || !isSelectedChat(refusedChatRef)) return null;
        // Another device can have stored whole suggestions for the chat since.
        if (refusedChatRef.cutOff) return suggestMessages?.length ? null : language.suggestionsCutOff;
        return auxRequestRefusal();
    });

    const isSelectedChat = (ref: ChatRef) => {
        const selected = currentChatRef();
        return selected?.chaId === ref.chaId && selected?.chatId === ref.chatId;
    };
    const sendingSelectedChat = $derived.by(() => {
        const selected = currentChatRef();
        return selected !== null && isLocalSend(selected, sends);
    });
    // A different tab's send can have appended its input before the reply gets a lock.
    const generatingSelectedChat = $derived.by(() => {
        const ref = currentChatRef();
        return ref !== null && generatingBadgeKeys().has(chatKeyOf(ref));
    });

    const finishSuggestionRequest = () => {
        // A switch may unmount the strip or the answer may settle before the selection effect.
        // A new send owns its own request when it ends.
        if (
            progressChatRef &&
            (!isSelectedChat(progressChatRef) || generatingSelectedChat) &&
            !isLocalSend(progressChatRef, sends)
        ) {
            pendingChatOwners.set(chatKeyOf(progressChatRef), progressChatRef.owner);
        }
        progress = false;
        progressChatRef = null;
        abortController = undefined;
    };

    const cancelSuggestionRequest = () => {
        const controller = abortController;
        suggestionRequestId += 1;
        finishSuggestionRequest();
        controller?.abort();
    };

    /**
     * Requests suggestions for the selected chat, only when none are shown. A `reroll` replaces the
     * shown ones: they are cleared once nothing refuses or defers the request, else they stay.
     */
    const requestSuggestions = async (reroll = false) => {
        if (
            sendingSelectedChat ||
            currentCharacter === undefined ||
            (!reroll && suggestMessages && suggestMessages.length > 0) ||
            progress
        ) {
            return;
        }

        const requestChatRef = currentChatRef();
        if (!requestChatRef) return;
        const currentChat = findChat(requestChatRef);
        if (!currentChat) return;
        if (generatingSelectedChat || isChatBehind(requestChatRef)) {
            pendingChatOwners.set(chatKeyOf(requestChatRef), chatOwnerToken(requestChatRef.chaId));
            return;
        }
        // Refused while a plugin these requests need is withheld here: show why instead of requesting.
        refusedChatRef = null;
        if (auxRequestRefusal() !== null) {
            refusedChatRef = requestChatRef;
            return;
        }
        if (reroll) suggestMessages = [];
        const owner = chatOwnerToken(requestChatRef.chaId);
        const requestId = ++suggestionRequestId;
        const requestController = new AbortController();
        abortController = requestController;
        progress = true;
        progressChatRef = { ...requestChatRef, owner };
        const release = pinChat(requestChatRef);
        const stillCurrentRequest = () =>
            !requestController.signal.aborted &&
            suggestionRequestId === requestId &&
            chatOwnerToken(requestChatRef.chaId) === owner &&
            isSelectedChat(requestChatRef);
        const stored = JSON.stringify(currentChat.suggestMessages ?? []);
        const revision = heldChatRevision(requestChatRef);
        // Metadata saves can advance the counter. A recreated chat can reuse every visible id.
        const sameChat = () => {
            const current = heldChatRevision(requestChatRef);
            if (current === revision) return true;
            const start = parseRevisionToken(revision);
            const now = parseRevisionToken(current);
            return start && now && start.epoch === now.epoch && start.seq === now.seq;
        };
        const canApply = () =>
            stillCurrentRequest() &&
            sameChat() &&
            !sendingSelectedChat &&
            !generatingSelectedChat &&
            JSON.stringify(findChat(requestChatRef)?.suggestMessages ?? []) === stored;
        const localWork = () => chatHasUnackedWork(requestChatRef) || isChatStreamedHere(requestChatRef);
        // A missing or cancelled chat ends the request. Unavailable pages can fall back to a full
        // read before asking the model, but never force a full load just to verify an answer.
        const readTail = async (): Promise<SuggestionRows | null | undefined> => {
            if (localWork()) return;
            attempts: for (let attempt = 0; attempt < 3; attempt++) {
                let revision: string | undefined;
                let beforeIndex: number | undefined;
                let rows: SuggestionRows = [];
                while (true) {
                    const page = await readDetachedChatRows(
                        requestChatRef,
                        { limit: 10 - rows.length, beforeIndex },
                        requestController.signal,
                    );
                    if (!canApply() || page.status === "gone" || page.status === "cancelled") return null;
                    if (page.status !== "ok" || localWork()) return;
                    if (revision !== undefined && page.revision !== revision) continue attempts;
                    revision = page.revision;
                    rows = [...page.messages, ...rows];
                    if (rows.length >= 10 || page.startIndex === 0) return rows.slice(-10);
                    if (!page.messages.length || (beforeIndex !== undefined && page.startIndex >= beforeIndex)) return;
                    beforeIndex = page.startIndex;
                }
            }
        };
        try {
            let detached: SuggestionRows | null | undefined;
            if (!heldTail(requestChatRef)) {
                detached = await readTail();
                if (detached === null || !canApply()) return;
                if (!detached) {
                    const loaded = await ensureFullChatLoaded(requestChatRef);
                    if (!canApply() || !loaded) return;
                }
            }
            // The prompt names the character of the card this chat uses: a chat pinned to a character
            // version has its snapshot's name. A snapshot that is gone or unreadable asks nothing.
            // Only a pinned chat whose snapshot is not loaded waits here.
            const soon = resolveEffectiveCharacterSoon(requestChatRef);
            const requestChar = (soon instanceof Promise ? await soon.catch(() => null) : soon)?.character;
            if (!requestChar || !canApply()) return;
            const detachedStillCurrent = () => !localWork() && heldChatRevision(requestChatRef) === revision;
            const lastMessages = heldTail(requestChatRef) ?? (detachedStillCurrent() ? detached : undefined);
            if (!lastMessages?.length) return;
            const inputs = suggestionInputs(requestChatRef, lastMessages);
            // The prompt preset holds the limit and the reasoning that uses it up.
            const requestHash = textHash(JSON.stringify([inputs, activePreset]));
            const chatKey = chatKeyOf(requestChatRef);
            if (!reroll && cutOffRequests.get(chatKey) === requestHash) {
                refusedChatRef = { ...requestChatRef, cutOff: true };
                return;
            }
            cutOffRequests.delete(chatKey);
            const prompt =
                activePreset.autoSuggestPrompt &&
                activePreset.autoSuggestPrompt.length > 0 &&
                activePreset.autoSuggestPrompt !== legacyAutoSuggestPrompt
                    ? activePreset.autoSuggestPrompt
                    : defaultAutoSuggestPrompt;
            const promptbody: OpenAIChat[] = [
                { role: "system", content: replacePlaceholders(prompt, requestChar.name) },
            ];
            const promptText = (data: string) => withoutHiddenCalls(removeThoughtsBlocks(data));
            if (subModel === "textgen_webui" || subModel === "mancer" || subModel.startsWith("local_")) {
                for (const { role, data } of lastMessages) {
                    promptbody.push({
                        role: role === "user" ? "user" : "assistant",
                        content: promptText(data),
                    });
                }
            } else {
                promptbody.push({
                    role: "user",
                    content: lastMessages
                        .map(
                            ({ role, data }) =>
                                (role === "char" ? requestChar.name : getUserName()) + ":" + promptText(data),
                        )
                        .join(","),
                });
            }

            const rq2 = await requestChatData(
                {
                    formated: promptbody,
                    bias: {},
                    tools: [],
                    allowConfiguredTools: true,
                    currentChar: requestChar as ClientCharacter,
                    chatRef: requestChatRef,
                    chatOwner: owner,
                },
                "submodel",
                requestController.signal,
            );
            if (rq2.type !== "streaming" && rq2.endReason === "length") {
                cutOffRequests.set(chatKey, requestHash);
                if (stillCurrentRequest()) refusedChatRef = { ...requestChatRef, cutOff: true };
            } else if (rq2.type !== "fail" && rq2.type !== "streaming" && rq2.type !== "multiline" && canApply()) {
                // A translation or memory save can move the revision without changing the prompt.
                // Compare the actual inputs, rereading only a detached tail whose revision moved.
                const answerRevision = heldChatRevision(requestChatRef);
                const rows = heldTail(requestChatRef) ?? (detachedStillCurrent() ? lastMessages : await readTail());
                const currentTargetChat = findChat(requestChatRef);
                if (
                    !rows ||
                    !canApply() ||
                    !currentTargetChat ||
                    answerRevision !== heldChatRevision(requestChatRef) ||
                    suggestionInputs(requestChatRef, rows) !== inputs
                )
                    return;
                const suggestMessagesNew = rq2.result
                    .split("\n")
                    .filter((msg) => msg.startsWith("-"))
                    .map((msg) => msg.replace("-", "").trim());
                // An empty answer over no suggestions changes nothing: a write would move the
                // chat's revision, and with it every row's transform key.
                if (suggestMessagesNew.length > 0 || currentTargetChat.suggestMessages?.length) {
                    setChatMeta(requestChatRef, { suggestMessages: suggestMessagesNew });
                }
                suggestMessages = suggestMessagesNew;
            }
        } catch (error) {
            if (stillCurrentRequest()) console.error(error);
        } finally {
            release();
            if (suggestionRequestId === requestId) finishSuggestionRequest();
        }
    };

    /** Shows `ref`'s stored suggestions, assigning only when their texts differ from the shown ones. */
    const showStoredSuggestions = (ref: ChatRef) => {
        const storedList = findChat(ref)?.suggestMessages;
        const shown = suggestMessages ?? [];
        if (shown.length !== (storedList?.length ?? 0) || shown.some((text, i) => text !== storedList?.[i])) {
            suggestMessages = storedList;
        }
    };

    /**
     * Whether the reservation `entry` of the chat `key` owns an input snapshot, taking one when it
     * can: for a reservation this instance sees begin (not one already running when it subscribed,
     * whose start it has no inputs from) in a chat whose inputs are readable. An older snapshot of
     * the chat that still waits for the chat to load keeps its place, and `entry` owns none.
     */
    const ownsInputSnapshot = (key: string, entry: ChatRef) => {
        const held = inputSnapshots.get(key);
        if (held?.entry === entry) return true;
        if (!initialized || (held && settleInputSnapshot(key, held))) return false;
        const inputs = suggestionInputs(entry);
        if (inputs === null) return false;
        inputSnapshots.set(key, { entry, owner: chatOwnerToken(entry.chaId), inputs });
        return true;
    };

    /**
     * A reservation started in `ref`'s chat: nothing is requested for it while it runs. One that owns
     * an input snapshot (`owned`) leaves the suggestions stored, hidden while the chat is reserved,
     * until its end compares the inputs: an OOC question, a prompt preview or a memory preview then
     * costs no chat write and no request. Without that proof the suggestions are cleared here.
     */
    const sendStarted = (ref: ChatRef, owned: boolean) => {
        pendingChatOwners.delete(chatKeyOf(ref));
        if (progressChatRef?.chaId === ref.chaId && progressChatRef?.chatId === ref.chatId) {
            cancelSuggestionRequest();
        }
        if (owned) return;
        if (findChat(ref)) {
            setChatMeta(ref, { suggestMessages: [] });
        }
        if (isSelectedChat(ref)) {
            suggestMessages = [];
        }
    };

    /**
     * Requests suggestions for the selected chat after any clear of its stored list is saved.
     */
    const requestForSelectedChat = () => {
        const ref = currentChatRef();
        if (ref && awaitsClearSave(ref)) {
            pendingChatOwners.set(chatKeyOf(ref), chatOwnerToken(ref.chaId));
        } else {
            if (ref) pendingChatOwners.delete(chatKeyOf(ref));
            requestSuggestions();
        }
    };

    /**
     * A reservation ended (`ref` null: one without a chat). Its input snapshot is compared first
     * (`settleInputSnapshot`), which clears the stored suggestions when the inputs changed, and the
     * selected chat shows what is stored. Then suggestions are requested if its chat is selected
     * (`requestForSelectedChat`), which asks only when none are shown, else the chat's key is queued
     * for when it is.
     */
    const sendEnded = (key: string, ref: ChatRef | null) => {
        if (ref !== null) {
            const snapshot = inputSnapshots.get(key);
            if (snapshot?.entry === ref) settleInputSnapshot(key, snapshot);
            if (isSelectedChat(ref)) showStoredSuggestions(ref);
        }
        if (ref === null || isSelectedChat(ref)) {
            requestForSelectedChat();
        } else if (chatEntry(ref)) {
            pendingChatOwners.set(chatKeyOf(ref), chatOwnerToken(ref.chaId));
        }
    };

    let initialized = false;
    const unsub = localSends.subscribe((next) => {
        const previous = sends;
        sends = next;
        // The caller that takes or releases a reservation may run inside an effect.
        untrack(() => {
            if (!initialized) {
                // A snapshot whose reservation ended while no instance was mounted is compared now.
                for (const [key, snapshot] of inputSnapshots) {
                    if (next.get(key) === snapshot.entry) continue;
                    settleInputSnapshot(key, snapshot);
                    if (isSelectedChat(snapshot.entry)) showStoredSuggestions(snapshot.entry);
                }
            }
            for (const [key, ref] of next) {
                if (ref !== null && !previous.has(key)) {
                    sendStarted(ref, ownsInputSnapshot(key, ref));
                }
            }
            for (const [key, ref] of previous) {
                if (!next.has(key)) {
                    sendEnded(key, ref);
                }
            }
            // Opened while no send runs: request for the selected chat.
            if (!initialized) {
                initialized = true;
                if (next.size === 0) {
                    requestForSelectedChat();
                }
            }
        });
    });

    // Keep the rendered translator's 5,000-character bound. Number the lines so we can
    // reject a reordered answer, and leave asset lines for the provider's usual protection.
    function suggestionBatch(messages: string[]) {
        if (messages.length < 2) return;
        let batch = "";
        for (const [i, text] of messages.entries()) {
            if (!text.trim() || /[\r\n]/.test(text) || isProtectedTranslationLine(text)) return;
            batch += `${i ? "\n" : ""}[${i + 1}] ${text}`;
            if (batch.length > 5000) return;
        }
        return batch;
    }

    let translationRun = 0;
    /** The translate button was just turned on. Without that press, a text that was cut off is not requested again. */
    let translationPressed = false;
    const translateSuggest = async (toggle: boolean, messages: readonly string[] | undefined) => {
        const run = ++translationRun;
        const automatic = !translationPressed;
        translationPressed = false;
        const snapshot = [...(messages ?? [])];
        const ref = currentChatRef();
        const chatKey = ref ? chatKeyOf(ref) : null;
        const isCurrent = () => {
            const current = currentChatRef();
            return translationRun === run && (current ? chatKeyOf(current) : null) === chatKey;
        };
        suggestMessagesTranslated = [];
        if (!toggle || snapshot.length === 0 || chatKey === null) return;

        const batch = suggestionBatch(snapshot);
        if (batch) {
            const result = await translate(batch, false, undefined, undefined, automatic);
            if (!isCurrent()) return;
            const labels = result
                .trim()
                .split(/\r?\n/)
                .map((line, i) => {
                    const prefix = `[${i + 1}]`;
                    return line.startsWith(prefix) ? line.slice(prefix.length).trim() : "";
                });
            if (labels.length === snapshot.length && labels.every(Boolean)) {
                suggestMessagesTranslated = labels;
                return;
            }
        }

        // Never pair an ambiguous translated label with a send button.
        const translated: string[] = [];
        for (const message of snapshot) {
            const result = await translate(message, false, undefined, undefined, automatic);
            if (!isCurrent()) return;
            translated.push(result);
        }
        if (isCurrent()) suggestMessagesTranslated = translated;
    };

    onDestroy(() => {
        translationRun += 1;
        cancelSuggestionRequest();
        unsub();
        stopWithheldWatch();
    });

    $effect.pre(() => {
        // A reserved chat whose running reservation owns no input snapshot has nothing to prove its
        // suggestions still fit: they are cleared, also when the chat loads after the reservation
        // began (a background send can take its entry before the job has loaded that chat). A
        // reservation that owns a snapshot keeps them until its end, whichever chat is selected.
        for (const [key, ref] of sends) {
            if (ref === null || inputSnapshots.get(key)?.entry === ref) continue;
            if (findChat(ref)?.suggestMessages?.length) {
                untrack(() => setChatMeta(ref, { suggestMessages: [] }));
            }
        }
    });
    $effect.pre(() => {
        // A snapshot whose reservation ended while its chat was not loaded is compared when the chat
        // loads, and dropped when the chat is gone. Before the selection effect, which then shows
        // what is stored.
        for (const [key, snapshot] of inputSnapshots) {
            if (sends.get(key) === snapshot.entry) continue;
            if (chatEntry(snapshot.entry) && !findChat(snapshot.entry)) continue;
            untrack(() => settleInputSnapshot(key, snapshot));
        }
    });
    $effect.pre(() => {
        for (const [key, owner] of pendingChatOwners) {
            const [chaId, chatId] = key.split("\u0000");
            if (!chatEntry({ chaId, chatId }) || chatOwnerToken(chaId) !== owner) {
                pendingChatOwners.delete(key);
            }
        }
    });
    $effect.pre(() => {
        currentCharacter?.chaId;
        chatId = currentCharacter ? selectedChatId(currentCharacter.chaId) : null;
        const ref = currentChatRef();
        // The refusal line belongs to the chat it was recorded for: another selection drops it.
        untrack(() => {
            if (
                refusedChatRef !== null &&
                (refusedChatRef.chaId !== ref?.chaId || refusedChatRef.chatId !== ref?.chatId)
            )
                refusedChatRef = null;
        });
        const generating = generatingSelectedChat;
        if (progressChatRef && (!isSelectedChat(progressChatRef) || generating)) cancelSuggestionRequest();
        suggestMessages = selectedChat()?.suggestMessages;
        // The last lock can leave before the completed reply is loaded. Wait for the refresh
        // and any pending clear before consuming the deferred request.
        if (
            ref &&
            selectedChat() &&
            pendingChatOwners.get(chatKeyOf(ref)) === chatOwnerToken(ref.chaId) &&
            !generating &&
            !isChatBehind(ref) &&
            !awaitsClearSave(ref)
        ) {
            untrack(requestForSelectedChat);
        }
    });
    $effect.pre(() => {
        const chaId = currentCharacter?.chaId;
        const auto = chaId && chatId !== null ? chatAutoTranslate({ chaId, chatId }) : false;
        const source = `${chaId ?? ""}\n${chatId ?? ""}\n${auto}`;
        if (source !== toggleSource) {
            toggleSource = source;
            toggleTranslate = auto;
        }
    });
    $effect.pre(() => {
        // The toggle hides with the language: a translation left on sends nothing while it is Disabled.
        void translateSuggest(toggleTranslate && settings.memoryTranslateMedia.translator !== "", suggestMessages);
        return () => {
            translationRun += 1;
        };
    });

    function renderSuggestion(text: string) {
        // Track policy changes before the parser awaits, so the resolved suggestion renders again.
        void cssImportTrust.cssImportPolicyVersion;
        return ParseMarkdown(text, null, "normal", -1, {}, undefined, undefined, { mayLoad: mediaGate().mayLoad });
    }
</script>

<div class="chat-screen-content-width mx-4 mb-2 flex min-w-0 flex-col gap-2" {@attach keepClear}>
    {#if progress}
        <div class="flex self-start bg-textcolor2 p-2 rounded-lg items-center">
            <div class="loadmove mx-2"></div>
            <div>{language.creatingSuggestions}</div>
        </div>
    {:else if !sendingSelectedChat}
        <div class="flex gap-2">
            {#if settings.memoryTranslateMedia.translator !== ""}
                <button
                    class={"bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm " +
                        (toggleTranslate ? "text-green-500" : "text-textcolor")}
                    onclick={() => {
                        toggleTranslate = !toggleTranslate;
                        translationPressed = toggleTranslate;
                    }}
                >
                    <LanguagesIcon />
                </button>
            {/if}

            <button
                class="bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm text-textcolor"
                onclick={() => {
                    const ref = currentChatRef();
                    if (!ref) return;
                    const owner = chatOwnerToken(ref.chaId);
                    alertConfirm(language.askReRollAutoSuggestions).then((result) => {
                        // The character can be recreated under the same ids during the dialog.
                        if (result && isSelectedChat(ref) && chatOwnerToken(ref.chaId) === owner) {
                            cancelSuggestionRequest();
                            requestSuggestions(true);
                        }
                    });
                }}
            >
                <RefreshCcwIcon />
            </button>
        </div>
        {#if refusalLine !== null}
            <div class="self-start text-sm text-textcolor2">{refusalLine}</div>
        {:else}
            {#each suggestMessages ?? [] as suggest, i}
                {@const text =
                    settings.memoryTranslateMedia.translator !== "" &&
                    toggleTranslate &&
                    suggestMessagesTranslated &&
                    suggestMessagesTranslated.length > 0
                        ? (suggestMessagesTranslated[i] ?? suggest)
                        : suggest}
                <div class="flex w-full min-w-0 gap-1">
                    <button
                        class="suggestion-text min-w-0 flex-1 bg-textcolor2 hover:bg-darkbutton text-textcolor text-left font-normal wrap-anywhere py-2 px-4 rounded-sm"
                        onclick={async () => {
                            const question = confirmSend?.();
                            if (question && !(await question)) return;
                            suggestMessages = [];
                            messageInput(suggest);
                            send();
                        }}
                    >
                        {#await renderSuggestion(text) then md}
                            {@html md}
                        {/await}
                    </button>
                    <button
                        class="shrink-0 bg-textcolor2 hover:bg-darkbutton text-textcolor py-2 px-4 rounded-sm"
                        use:tooltip={language.insertSuggestionToInput}
                        aria-label={language.insertSuggestionToInput}
                        onclick={() => {
                            messageInput(suggest, true);
                        }}
                    >
                        <CornerDownLeft aria-hidden="true" />
                    </button>
                </div>
            {/each}
        {/if}
    {/if}
</div>

<style>
    .loadmove {
        animation: spin 1s linear infinite;
        border-radius: 50%;
        border: 0.4rem solid rgba(0, 0, 0, 0);
        width: 1rem;
        height: 1rem;
        border-top: 0.4rem solid var(--risu-theme-textcolor);
        border-left: 0.4rem solid var(--risu-theme-textcolor);
    }

    @keyframes spin {
        0% {
            transform: rotate(0deg);
        }
        100% {
            transform: rotate(360deg);
        }
    }
</style>
