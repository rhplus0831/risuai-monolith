<script module lang="ts">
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
     * The chats (by key) whose stored suggestions `settleInputSnapshot` cleared and whose write may
     * still be queued. The save's acknowledgement moves the chat's held revision, which a request
     * fences its answer on, so the answer of a request started before it would be dropped. A request
     * that follows such a clear waits for the acknowledgement (`awaitsClearSave`). Module state: the
     * instance that wrote the clear may be destroyed before it is saved.
     */
    const unsavedClears = new Set<string>();

    const chatKeyOf = (ref: ChatRef) => `${ref.chaId}\u0000${ref.chatId}`;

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
     * The inputs of `ref`'s suggestion prompt as one string, or null when they cannot be read without
     * a request: the chat is not loaded, its held rows are not the transcript's last ten, its card
     * or its binding does not resolve, or a preset is gone. Everything is resolved for `ref`, never
     * for the selected chat. It holds the last ten held rows (id, role, text), the effective
     * character's name, the persona's name, the bound ids, the bound prompt preset's suggestion
     * prompt, and the model a `submodel` request of the bound model preset runs on (the slot's
     * resolution with its whole profile, which carries the provider's request model, and the
     * descriptor's id). Read untracked by its callers.
     */
    function suggestionInputs(ref: ChatRef): string | null {
        try {
            const chat = findChat(ref);
            if (!chat) return null;
            const window = chatWindow(ref);
            if (window && (window.hasNewer || (chat.message.length < 10 && window.startIndex > 0))) return null;
            const character = resolvedEffectiveCharacterNow(ref).character;
            if (!character) return null;
            const binding = chatBinding(ref);
            if (!binding?.ok) return null;
            const ids = chatContextIds(binding.ids);
            const prompt = readPresetFieldOf(ids, "autoSuggestPrompt");
            if (typeof prompt !== "string") return null;
            return JSON.stringify({
                messages: chat.message.slice(-10).map(({ chatId, role, data }) => ({ chatId, role, data })),
                character: character.name,
                user: getUserName(ref),
                ids,
                prompt,
                slot: resolveModelSlot("submodel", ids),
                model: getModelInfoForMode("submodel", ids).id,
            });
        } catch {
            return null;
        }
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
    import {
        selectedCharacter,
        type AnyClientCharacter,
        type ClientCharacter,
    } from "src/ts/storage/characterStore.svelte";
    import { requestChatData } from "src/ts/process/request/request";
    import { type OpenAIChat } from "../../ts/process/index.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import { translate } from "src/ts/translator/translator";
    import { chatAutoTranslate } from "src/ts/translator/chatTranslation.svelte";
    import { CopyIcon, LanguagesIcon, RefreshCcwIcon } from "@lucide/svelte";
    import { alertConfirm } from "src/ts/alert";
    import { language } from "src/lang";
    import { onDestroy, untrack } from "svelte";
    import { SvelteSet } from "svelte/reactivity";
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
    import { defaultAutoSuggestPrompt } from "../../ts/storage/defaultPrompts.js";
    import { auxRequestRefusal, onWithheldChange } from "src/ts/plugins/devicePlugins";

    const subModel = $derived(getModelInfoForMode("submodel").id);
    const currentCharacter = $derived(selectedCharacter());
    interface Props {
        send: () => any;
        messageInput: (string: string) => any;
    }

    let { send, messageInput }: Props = $props();
    let suggestMessages: readonly string[] = $state(selectedChat()?.suggestMessages);
    let suggestMessagesTranslated: string[] = $state();
    /** Whether the suggestions show translated: the chat's `autoTranslate` until clicked. */
    let toggleTranslate: boolean = $state(false);
    /** The chat and flag `toggleTranslate` was last started from: a change of either starts it again. */
    let toggleSource: string | null = null;
    let progress: boolean = $state();
    /** The chat a running request is for (by id), or null. */
    let progressChatRef: ChatRef | null = null;
    let abortController: AbortController | undefined;
    let suggestionRequestId = 0;
    let chatId: string | null = $state(null);
    /** This tab's sends (`localSends`), as the subscription below last saw them. */
    let sends: ReadonlyMap<string, ChatRef | null> = $state.raw(new Map());
    /** The chats whose request waits: for the chat's selection, or for the save of a clear (`awaitsClearSave`). */
    const pendingChatKeys = new SvelteSet<string>();
    /** The chat whose last suggestion request was refused for a withheld plugin, or null. */
    let refusedChatRef: ChatRef | null = $state.raw(null);
    /** Bumped when the withheld plugins change: `auxRequestRefusal` reads module state Svelte does not track. */
    let withheldRevision = $state(0);
    const stopWithheldWatch = onWithheldChange(() => {
        withheldRevision += 1;
    });
    /** The refusal line: shown while the selected chat is the refused one and the refusal still holds. */
    const refusalLine = $derived.by(() => {
        void withheldRevision;
        if (refusedChatRef === null || !isSelectedChat(refusedChatRef)) return null;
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

    const cancelSuggestionRequest = () => {
        suggestionRequestId += 1;
        progress = false;
        progressChatRef = null;
        abortController?.abort();
        abortController = undefined;
    };

    const updateSuggestions = () => {
        if (currentCharacter !== undefined) {
            if (progressChatRef !== null && !isSelectedChat(progressChatRef)) {
                cancelSuggestionRequest();
            }
            suggestMessages = selectedChat()?.suggestMessages;
        }
    };

    const requestSuggestions = async () => {
        if (
            sendingSelectedChat ||
            currentCharacter === undefined ||
            (suggestMessages && suggestMessages.length > 0) ||
            progress
        ) {
            return;
        }

        const requestCharId = currentCharacter.chaId;
        const currentChar: AnyClientCharacter = currentCharacter;
        if (!currentChar) {
            return;
        }
        const requestChatId = selectedChatId(currentChar.chaId);
        const currentChat =
            requestChatId === null ? undefined : findChat({ chaId: currentChar.chaId, chatId: requestChatId });
        if (!currentChat) {
            return;
        }
        // The chat the suggestions are for, captured before the request.
        const requestChatRef = { chaId: currentChar.chaId, chatId: currentChat.id };
        // Refused while a plugin these requests need is withheld here: show why instead of requesting.
        refusedChatRef = null;
        if (auxRequestRefusal() !== null) {
            refusedChatRef = requestChatRef;
            return;
        }
        const owner = chatOwnerToken(requestCharId);
        const requestId = ++suggestionRequestId;
        const requestController = new AbortController();
        abortController = requestController;
        progress = true;
        progressChatRef = requestChatRef;
        const release = pinChat(requestChatRef);
        const stillCurrentRequest = () =>
            !requestController.signal.aborted &&
            suggestionRequestId === requestId &&
            chatOwnerToken(requestCharId) === owner &&
            selectedCharacter()?.chaId === requestCharId &&
            selectedChatId(requestCharId) === requestChatId;
        try {
            let messages = findChat(requestChatRef)?.message;
            if (!messages) return;
            let transcriptRevision = heldChatRevision(requestChatRef);
            let transcriptTail = messages.at(-1)?.chatId;
            const window = chatWindow(requestChatRef);
            const localWork = () => chatHasUnackedWork(requestChatRef) || isChatStreamedHere(requestChatRef);
            if (window && (window.hasNewer || (messages.length < 10 && window.startIndex > 0))) {
                let detached: typeof messages | undefined;
                if (!localWork()) {
                    attempts: for (let attempt = 0; attempt < 3; attempt++) {
                        let revision: string | undefined;
                        let beforeIndex: number | undefined;
                        let rows: typeof messages = [];
                        while (true) {
                            const page = await readDetachedChatRows(
                                requestChatRef,
                                { limit: 10 - rows.length, beforeIndex },
                                requestController.signal,
                            );
                            if (!stillCurrentRequest() || sendingSelectedChat) return;
                            if (page.status === "gone" || page.status === "cancelled") return;
                            if (page.status !== "ok" || localWork()) break attempts;
                            if (revision !== undefined && page.revision !== revision) continue attempts;
                            revision = page.revision;
                            rows = [...page.messages, ...rows];
                            if (rows.length >= 10 || page.startIndex === 0) {
                                detached = rows;
                                break attempts;
                            }
                            if (!page.messages.length || (beforeIndex !== undefined && page.startIndex >= beforeIndex))
                                break attempts;
                            beforeIndex = page.startIndex;
                        }
                    }
                }
                if (detached) messages = detached;
                else {
                    const loaded = await ensureFullChatLoaded(requestChatRef);
                    if (!stillCurrentRequest() || sendingSelectedChat || !loaded) return;
                    messages = loaded.message;
                    transcriptRevision = heldChatRevision(requestChatRef);
                    transcriptTail = messages.at(-1)?.chatId;
                }
            }
            const sameTranscript = () =>
                heldChatRevision(requestChatRef) === transcriptRevision &&
                findChat(requestChatRef)?.message.at(-1)?.chatId === transcriptTail;
            // The prompt names the character of the card this chat uses: a chat pinned to a character
            // version has its snapshot's name. A snapshot that is gone or unreadable asks nothing.
            // Only a pinned chat whose snapshot is not loaded waits here.
            const soon = resolveEffectiveCharacterSoon(requestChatRef);
            const requestChar = (soon instanceof Promise ? await soon.catch(() => null) : soon)?.character;
            if (!requestChar) return;
            if (!stillCurrentRequest() || sendingSelectedChat || !sameTranscript()) return;
            const lastMessages = messages.slice(Math.max(messages.length - 10, 0));
            if (lastMessages.length === 0) return;
            const prompt =
                activePreset.autoSuggestPrompt && activePreset.autoSuggestPrompt.length > 0
                    ? activePreset.autoSuggestPrompt
                    : defaultAutoSuggestPrompt;
            let promptbody: OpenAIChat[] = [
                {
                    role: "system",
                    content: replacePlaceholders(prompt, requestChar.name),
                },
                {
                    role: "user",
                    content: lastMessages
                        .map((b) => (b.role === "char" ? requestChar.name : getUserName()) + ":" + b.data)
                        .reduce((a, b) => a + "," + b),
                },
            ];

            if (subModel === "textgen_webui" || subModel === "mancer" || subModel.startsWith("local_")) {
                promptbody = [
                    {
                        role: "system",
                        content: replacePlaceholders(activePreset.autoSuggestPrompt, requestChar.name),
                    },
                    ...lastMessages.map(({ role, data }) => ({
                        role: role === "user" ? ("user" as const) : ("assistant" as const),
                        content: data,
                    })),
                ];
            }

            const rq2 = await requestChatData(
                {
                    formated: promptbody,
                    bias: {},
                    currentChar: requestChar as ClientCharacter,
                    chatRef: requestChatRef,
                    chatOwner: owner,
                },
                "submodel",
                requestController.signal,
            );
            const currentTargetChat = findChat(requestChatRef);
            if (
                rq2.type !== "fail" &&
                rq2.type !== "streaming" &&
                rq2.type !== "multiline" &&
                progress &&
                stillCurrentRequest() &&
                sameTranscript() &&
                currentTargetChat
            ) {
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
            if (suggestionRequestId === requestId) {
                progress = false;
                progressChatRef = null;
                abortController = undefined;
            }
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
        pendingChatKeys.delete(chatKeyOf(ref));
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
     * Requests suggestions for the selected chat. While a clear of its stored suggestions waits for
     * its save, the chat is queued instead, and the selection effect requests once the save is
     * acknowledged: the answer of a request started before would be dropped (`unsavedClears`).
     */
    const requestForSelectedChat = () => {
        const ref = currentChatRef();
        if (ref && awaitsClearSave(ref)) {
            pendingChatKeys.add(chatKeyOf(ref));
        } else {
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
            pendingChatKeys.add(chatKeyOf(ref));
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

    let translationRun = 0;
    const translateSuggest = async (toggle: boolean, messages: readonly string[] | undefined) => {
        const run = ++translationRun;
        const snapshot = [...(messages ?? [])];
        const ref = currentChatRef();
        const chatKey = ref ? chatKeyOf(ref) : null;
        const isCurrent = () => {
            const current = currentChatRef();
            return translationRun === run && (current ? chatKeyOf(current) : null) === chatKey;
        };
        suggestMessagesTranslated = [];
        if (!toggle || snapshot.length === 0 || chatKey === null) return;

        const translated: string[] = [];
        for (const message of snapshot) {
            const result = await translate(message, false);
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
        for (const key of pendingChatKeys) {
            const [chaId, chatId] = key.split("\u0000");
            if (!chatEntry({ chaId, chatId })) {
                pendingChatKeys.delete(key);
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
        updateSuggestions();
        // Wait for the selected chat to load, and for the save of a clear of its stored suggestions,
        // before consuming its deferred request.
        if (ref && selectedChat() && pendingChatKeys.has(chatKeyOf(ref)) && !awaitsClearSave(ref)) {
            pendingChatKeys.delete(chatKeyOf(ref));
            untrack(requestSuggestions);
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
        void translateSuggest(toggleTranslate, suggestMessages);
        return () => {
            translationRun += 1;
        };
    });

    function renderSuggestion(text: string) {
        // Track policy changes before the parser awaits, so the resolved suggestion renders again.
        void cssImportTrust.cssImportPolicyVersion;
        return ParseMarkdown(text);
    }
</script>

<div class="chat-screen-content-width ml-4 flex flex-wrap">
    {#if progress}
        <div class="flex bg-textcolor2 p-2 rounded-lg items-center">
            <div class="loadmove mx-2"></div>
            <div>{language.creatingSuggestions}</div>
        </div>
    {:else if !sendingSelectedChat}
        {#if settings.memoryTranslateMedia.translator !== ""}
            <div class="flex mr-2 mb-2">
                <button
                    class={"bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm " +
                        (toggleTranslate ? "text-green-500" : "text-textcolor")}
                    onclick={() => {
                        toggleTranslate = !toggleTranslate;
                    }}
                >
                    <LanguagesIcon />
                </button>
            </div>
        {/if}

        <div class="flex mr-2 mb-2">
            <button
                class="bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm text-textcolor"
                onclick={() => {
                    const ref = currentChatRef();
                    if (!ref) return;
                    alertConfirm(language.askReRollAutoSuggestions).then((result) => {
                        if (result && isSelectedChat(ref)) {
                            suggestMessages = [];
                            cancelSuggestionRequest();
                            requestSuggestions();
                        }
                    });
                }}
            >
                <RefreshCcwIcon />
            </button>
        </div>
        {#if refusalLine !== null}
            <div class="mr-2 mb-2 self-center text-sm text-textcolor2">{refusalLine}</div>
        {:else}
            {#each suggestMessages ?? [] as suggest, i}
                {@const text =
                    settings.memoryTranslateMedia.translator !== "" &&
                    toggleTranslate &&
                    suggestMessagesTranslated &&
                    suggestMessagesTranslated.length > 0
                        ? (suggestMessagesTranslated[i] ?? suggest)
                        : suggest}
                <div class="flex mr-2 mb-2">
                    <button
                        class="bg-textcolor2 hover:bg-darkbutton text-textcolor font-bold py-2 px-4 rounded-sm"
                        onclick={() => {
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
                        class="bg-textcolor2 hover:bg-darkbutton text-textcolor font-bold py-2 px-4 rounded-sm ml-1"
                        onclick={() => {
                            messageInput(suggest);
                        }}
                    >
                        <CopyIcon />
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
