<script lang="ts">
    import { CHARACTER_TTS_CREDENTIAL_TYPES } from "../../../shared/llm/credentialSlots.ts";
    import { auxSecretSet } from "src/ts/storage/auxSecrets";
    import { auxFetchJson } from "src/ts/network/auxFetch";
    import { chatMemoryAlgorithm } from "../../../shared/chatMemory.ts";
    import {
        activeChatList,
        chatCharacterVersionId,
        chatList,
        currentChatRef,
        selectedChat,
        setChatMeta,
    } from "src/ts/storage/chatStore.svelte";
    import { selectedCharacter, characterList, findCharacter } from "src/ts/storage/characterStore.svelte";
    import {
        activateCharacterVersion,
        chatFollowsHead,
        chatVersionPin,
        deleteCharacterVersion,
        effectiveCharacterState,
        extractVersionAsCharacter,
    } from "src/ts/storage/characterVersions.svelte";
    import type { CharacterVersionOrphanedOverrides } from "../../../shared/characterVersions.ts";
    import { SvelteSet } from "svelte/reactivity";
    import CharacterVersionMergeDialog from "../Others/CharacterVersionMergeDialog.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { language } from "../../lang";
    import { countTokens, tokenCountInput, type TokenCountInput } from "../../ts/tokenizer";
    import { createTokenCountField } from "src/ts/tokenCountField";
    import { saveImage as saveAsset } from "../../ts/storage/database.svelte";
    import { setCurrentChatMeta } from "../../ts/storage/chatEdits";
    import { onDestroy, untrack } from "svelte";
    import { characterAssetNames, matchingAssetIndices } from "src/ts/assetList";
    import { CharConfigSubMenu, hypaV3ModalOpen } from "../../ts/stores.svelte";
    import { STRUCTURED_MEMORY_ALGORITHM } from "../../../shared/structuredMemory.ts";
    import { characterCardVersion, VOICEVOX_CONFIG_DEFAULTS } from "../../../shared/characters.ts";
    import { callsGreetingIndex, renumberGreetingLines } from "../../../shared/greetings.ts";
    import {
        PlusIcon,
        SmileIcon,
        TrashIcon,
        UserIcon,
        ActivityIcon,
        BookIcon,
        Braces,
        Volume2Icon,
        DownloadIcon,
        HardDriveUploadIcon,
        Share2Icon,
        ImageIcon,
        ImageOffIcon,
        ArrowUp,
        ArrowDown,
    } from "@lucide/svelte";
    import Check from "../UI/GUI/CheckInput.svelte";
    import {
        addCharEmotion,
        addingEmotion,
        getCharImage,
        rmCharEmotion,
        selectCharImg,
        removeChar,
        changeCharImage,
    } from "../../ts/characters";
    import LoreBook from "./LoreBook/LoreBookSetting.svelte";
    import { alertConfirm, alertError, alertInput, alertNormal, alertSelect } from "../../ts/alert";
    import {
        ASSET_LIST_PAGE,
        assetExtension,
        getAuthorNoteDefaultText,
        selectMultipleFileHandles,
        selectSingleFile,
    } from "../../ts/util";
    import Help from "../Others/Help.svelte";
    import { exportChar } from "src/ts/characterCards";
    import { globalFetch } from "src/ts/globalApi.svelte";
    import { translationSettingsItems } from "src/ts/setting/translationSettingsData";
    import {
        getElevenTTSVoices,
        getWebSpeechTTSVoices,
        getVOICEVOXVoices,
        oaiVoices,
        getNovelAIVoices,
    } from "src/ts/process/tts";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import LazyFileSrc from "../UI/GUI/LazyFileSrc.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import RegexList from "./Scripts/RegexList.svelte";
    import TriggerList from "./Scripts/TriggerList.svelte";
    import OnboardingEditor from "./OnboardingEditor.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import { updateInlayScreen } from "src/ts/process/inlayScreen";
    import { registerOnnxModel } from "src/ts/process/transformers";
    import { savePickedFiles } from "src/ts/storage/assetQueue";
    import MultiLangInput from "../UI/GUI/MultiLangInput.svelte";
    import { applyModule } from "src/ts/process/modules";
    import { exportRegex, importRegex } from "src/ts/process/regexFiles";
    import { updateCharacter } from "src/ts/storage/characterStore.svelte";
    import { recordValueIdentity } from "src/ts/storage/records.svelte";
    import { addModule } from "src/ts/storage/collectionStore.svelte";
    import SliderInput from "../UI/GUI/SliderInput.svelte";
    import Toggles from "./Toggles.svelte";
    import { convertCharacterToModule } from "src/ts/interchangeability";

    /**
     * The editor of the selected character, its tabs picked by `CharConfigSubMenu`. A
     * `private`-licensed card hides its card fields and the other tabs (the `licensed` guards);
     * `customNotificationMessage` (the character's completion text for Web Push) sits outside those guards,
     * since it is local and never in a card.
     *
     * The additional assets and the emotion image table page by `ASSET_LIST_PAGE`, reset per character; only the
     * assets have a search. A rename writes nothing once its index is past the list's end. The asset pickers save the
     * picked `File`s with `savePickedFiles` (`src/ts/storage/assetQueue.ts`) and, once all are saved, append every row
     * in one write to the list as it then is; a failed save alerts and adds none. `addCharEmotion`
     * (`src/ts/characters.ts`), `src/lib/Setting/Pages/Module/ModuleMenu.svelte`, and
     * `src/lib/ChatScreens/AssetInput.svelte` add assets the same way.
     *
     * Bias and alternate greeting rows are keyed by entry and write to the entry's current position, or nowhere once
     * it is gone: Chrome fires `change` on an edited control that a deletion or a move takes out of the DOM.
     *
     * Character versions: the editor always edits the head record. A notice above the tabs says so
     * when the open chat is pinned to a stored snapshot, or that the snapshot it names was deleted.
     * The share tab opens the merge dialog with this character as the source and lists the stored
     * snapshots newest first, each with the number of the character's chats (trashed ones included)
     * that name it, and offers cloning it out as a new character, making it the head card again, and
     * deleting it (not while a chat names it). Each action re-reads the character by id after its
     * awaits, and a row's buttons wait while one of its actions runs.
     */

    const currentCharacter = $derived.by(() => {
        const character = selectedCharacter();
        return character?.type === "character" ? character : undefined;
    });
    const currentChat = $derived(selectedChat());

    function setVoicevoxScale(key: keyof typeof VOICEVOX_CONFIG_DEFAULTS, value: number) {
        if (currentCharacter && Number.isFinite(value)) currentCharacter.voicevoxConfig[key] = value;
    }

    function resetNonFiniteVoicevoxScale(key: keyof typeof VOICEVOX_CONFIG_DEFAULTS, value: number) {
        if (currentCharacter && !Number.isFinite(value)) {
            currentCharacter.voicevoxConfig[key] = VOICEVOX_CONFIG_DEFAULTS[key];
        }
    }

    /**
     * Whether a voice's text goes to a translator first, and to which: `synthesize` in `src/ts/process/tts.ts`
     * decides by the same settings. The legacy "none" translator returns the text unchanged.
     */
    function ttsTextLine(voiceLanguage: string) {
        const { translator, translatorType } = settings.memoryTranslateMedia;
        if (voiceLanguage === "en" || translatorType === "none") return language.ttsTextAsIs;
        if (translator === "") return language.ttsTextTranslationOff;
        const types = translationSettingsItems.find((item) => item.id === "lang.translatorType");
        const type = types?.options?.selectOptions?.find((option) => option.value === translatorType);
        return language.ttsTextTranslated(type?.label ?? translatorType);
    }

    // Popup editors of chat fields belong to the chat they opened on.
    const chatContext = $derived.by(() => {
        const ref = currentChatRef();
        return ref ? `${ref.chaId}\u0000${ref.chatId}` : null;
    });
    const versionStrings = language.characterVersions;
    /** The open chat's pin to a stored snapshot of this character, for the notice above the tabs. */
    const openChatPin = $derived.by(() => {
        const ref = currentChatRef();
        if (!ref || !currentCharacter || ref.chaId !== currentCharacter.chaId) {
            return undefined;
        }
        const versionId = chatVersionPin(ref);
        if (versionId === undefined) {
            return undefined;
        }
        const meta = currentCharacter.versions?.find((version) => version.id === versionId);
        const gone = meta === undefined || effectiveCharacterState(ref).state === "missing";
        return { label: meta?.label ?? "", gone };
    });
    /** Stored snapshots, newest first. */
    const versionRows = $derived([...(currentCharacter?.versions ?? [])].reverse());
    /** How many of the character's chats, trashed ones included, name each snapshot. */
    const versionChatCounts = $derived.by(() => {
        const counts = new Map<string, number>();
        const chaId = currentCharacter?.chaId;
        if (chaId === undefined) {
            return counts;
        }
        for (const entry of chatList(chaId)) {
            const versionId = chatCharacterVersionId({ chaId, chatId: entry.id });
            if (versionId !== undefined) {
                counts.set(versionId, (counts.get(versionId) ?? 0) + 1);
            }
        }
        return counts;
    });
    /** Snapshots with an action running, by `${chaId}\u0000${versionId}`. */
    const busyVersions = new SvelteSet<string>();
    let mergeSourceId = $state<string | null>(null);

    function versionKey(chaId: string, versionId: string) {
        return `${chaId}\u0000${versionId}`;
    }

    /** The character `chaId` as stored now, when it is still a character that lists `versionId`. */
    function versionOwner(chaId: string, versionId: string) {
        const head = findCharacter(chaId);
        if (head?.type !== "character" || head.trashTime) {
            return undefined;
        }
        const meta = head.versions?.find((version) => version.id === versionId);
        return meta ? { head, meta } : undefined;
    }

    async function runVersionAction(chaId: string, versionId: string, action: () => Promise<void>) {
        const key = versionKey(chaId, versionId);
        if (busyVersions.has(key)) {
            return;
        }
        busyVersions.add(key);
        try {
            await action();
        } catch (error) {
            console.error("[CharacterVersions]", error);
            alertError(versionStrings.requestFailed);
        } finally {
            busyVersions.delete(key);
        }
    }

    function orphanedChatsText(chats: CharacterVersionOrphanedOverrides["chats"]): string {
        return [
            versionStrings.orphanedChats,
            ...chats.map((chat) => `${chat.name}: ${chat.entries.map((entry) => entry.name).join(", ")}`),
            "",
            versionStrings.pruneQuestion,
        ].join("\n");
    }

    function cloneVersion(chaId: string, versionId: string) {
        return runVersionAction(chaId, versionId, async () => {
            if (!versionOwner(chaId, versionId)) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            const created = await extractVersionAsCharacter(chaId, versionId);
            if (created === null) {
                alertError(versionStrings.versionDeleted);
            }
        });
    }

    function activateVersion(chaId: string, versionId: string) {
        return runVersionAction(chaId, versionId, async () => {
            const asked = versionOwner(chaId, versionId);
            if (!asked) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            const choice = await alertSelect(
                [versionStrings.activateKeepChats, versionStrings.activateMoveChats],
                versionStrings.activateAsk(asked.meta.label),
            );
            if (choice !== "0" && choice !== "1") {
                return;
            }
            const pinUnpinnedChats = choice === "0";
            const named = versionOwner(chaId, versionId);
            if (!named) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            const own = characterCardVersion(named.head).trim();
            const input = await alertInput(
                versionStrings.activateLabel,
                undefined,
                own || `v${(named.head.versions?.length ?? 0) + 1}`,
            );
            const snapshotLabel = typeof input === "string" ? input.trim() : "";
            if (snapshotLabel === "") {
                return;
            }
            if (!versionOwner(chaId, versionId)) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            const request = { characterId: chaId, versionId, snapshotLabel, pinUnpinnedChats };
            let answer = await activateCharacterVersion(request);
            let changed = false;
            while ("error" in answer && answer.error === "chatLoreOverrideOrphaned") {
                const message = orphanedChatsText(answer.chats);
                if (!(await alertConfirm(changed ? `${versionStrings.pruneChanged}\n\n${message}` : message))) {
                    return;
                }
                if (!versionOwner(chaId, versionId)) {
                    alertError(versionStrings.versionDeleted);
                    return;
                }
                answer = await activateCharacterVersion({ ...request, pruneToken: answer.pruneToken });
                changed = true;
            }
            if ("error" in answer) {
                alertError(
                    answer.error === "stale"
                        ? versionStrings.stale
                        : answer.error === "generating"
                          ? versionStrings.generating
                          : answer.error === "groupArchived"
                            ? versionStrings.groupArchived
                            : answer.error === "characterVersionGone"
                              ? versionStrings.versionDeleted
                              : versionStrings.requestFailed,
                );
            }
        });
    }

    function deleteVersion(chaId: string, versionId: string) {
        return runVersionAction(chaId, versionId, async () => {
            const asked = versionOwner(chaId, versionId);
            if (!asked) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            if (!(await alertConfirm(versionStrings.deleteConfirm(asked.meta.label)))) {
                return;
            }
            if (!versionOwner(chaId, versionId)) {
                alertError(versionStrings.versionDeleted);
                return;
            }
            const answer = await deleteCharacterVersion({ characterId: chaId, versionId });
            if ("error" in answer) {
                alertError(
                    answer.error === "versionInUse"
                        ? versionStrings.versionInUse(answer.chatCount)
                        : answer.error === "stale"
                          ? versionStrings.stale
                          : versionStrings.versionDeleted,
                );
            }
        });
    }

    let iconRemoveMode = $state(false);
    let viewSubMenu = $state(0);
    let iconButtonSize = window.innerWidth > 360 ? (24 as const) : (20 as const);
    let tokens = $state({
        desc: 0,
        firstMsg: 0,
        localNote: 0,
        charaNote: 0,
    });

    function tokenField(key: "desc" | "firstMsg" | "localNote") {
        return createTokenCountField<TokenCountInput>({
            count: async (input, signal) => {
                if ("error" in input) throw input.error;
                return countTokens(input.expanded, undefined, signal);
            },
            apply: (count) => (tokens[key] = count),
            same: (a, b) => !("error" in a) && !("error" in b) && a.expanded === b.expanded && a.scope === b.scope,
        });
    }
    const descriptionTokens = tokenField("desc");
    const firstMessageTokens = tokenField("firstMsg");
    const localNoteTokens = tokenField("localNote");

    onDestroy(() => {
        descriptionTokens.dispose();
        firstMessageTokens.dispose();
        localNoteTokens.dispose();
    });

    // Search and paging reset per character; each query starts at the first page of matches.
    const assetsOwnerId = $derived(currentCharacter?.chaId);
    let assetQuery = $derived.by(() => {
        assetsOwnerId;
        clearRenameHold();
        return "";
    });
    let shownAssets = $derived.by(() => {
        assetsOwnerId;
        assetQuery;
        return ASSET_LIST_PAGE;
    });
    // The asset list is immutable: every edit replaces it. The list this component's own rename made
    // keeps the matches, so a row stays visible while its name is being edited; any other new list
    // (an addition, a deletion, another tab's copy) matches again.
    let renamedList: unknown = null;
    let previousMatches: { owner: unknown; query: string; indices: number[] } | null = null;

    function clearRenameHold() {
        previousMatches = null;
        renamedList = null;
    }

    function setAssetQuery(query: string) {
        if (query !== assetQuery) clearRenameHold();
        assetQuery = query;
    }

    const matchedAssets = $derived.by(() => {
        const ownerId = assetsOwnerId;
        const query = assetQuery.trim().toLowerCase();
        const list = currentCharacter?.additionalAssets;
        const length = list?.length ?? 0;
        if (!query) return null;
        const previous = previousMatches;
        if (previous && list === renamedList && previous.owner === ownerId && previous.query === query) {
            return previous.indices;
        }
        const indices = length ? untrack(() => matchingAssetIndices(characterAssetNames(ownerId, list), query)) : [];
        previousMatches = { owner: ownerId, query, indices };
        return indices;
    });

    // A local rename copies its tuple; any other replacement must release the old row's typing focus.
    function guardNameFocus(node: HTMLElement, context: { owner: unknown; row: unknown; local: () => boolean }) {
        return {
            update(next: typeof context) {
                if (context.owner !== next.owner || (context.row !== next.row && !next.local())) {
                    const input = node.querySelector("input");
                    if (input === document.activeElement) input?.blur();
                }
                context = next;
            },
        };
    }

    function renameAsset(index: number, name: string) {
        if (!currentCharacter) return;
        const list = currentCharacter.additionalAssets;
        if (!list?.[index]) return;
        currentCharacter.additionalAssets = list.map((asset, i) => {
            if (i !== index) return asset;
            const renamed: [string, string, string] = [...asset];
            renamed[0] = name;
            return renamed;
        });
        // The stored list (adoption may store another array than the one assigned).
        renamedList = untrack(() => currentCharacter.additionalAssets);
    }

    let renamedEmotionList: unknown = null;

    function renameEmotion(index: number, name: string) {
        if (!currentCharacter) return;
        const list = currentCharacter.emotionImages;
        if (!list?.[index]) return;
        currentCharacter.emotionImages = list.map((emotion, i) => {
            if (i !== index) return emotion;
            const renamed: [string, string] = [...emotion];
            renamed[0] = name;
            return renamed;
        });
        renamedEmotionList = untrack(() => currentCharacter.emotionImages);
    }
    const assetCount = $derived(matchedAssets?.length ?? currentCharacter?.additionalAssets?.length ?? 0);
    const assetIndices = $derived(
        matchedAssets?.slice(0, shownAssets) ??
            Array.from({ length: Math.min(shownAssets, assetCount) }, (_, index) => index),
    );
    // The emotion list pages the same way, reset per character; rows read the live list by index.
    let shownEmotions = $derived.by(() => {
        assetsOwnerId;
        return ASSET_LIST_PAGE;
    });
    const emotionCount = $derived(currentCharacter?.emotionImages?.length ?? 0);
    const emotionIndices = $derived(Array.from({ length: Math.min(shownEmotions, emotionCount) }, (_, index) => index));
    const licensed = $derived(currentCharacter?.license);
    // A private head shows only tab 0 (local controls) and tab 6 (remove), retaining the last requested tab.
    const shownTab = $derived(licensed === "private" && $CharConfigSubMenu !== 6 ? 0 : $CharConfigSubMenu);

    // Track each field's text and CBS dependencies separately. A private card still shows the local note.
    $effect.pre(() => {
        if (shownTab !== 0) return;
        if (currentCharacter && licensed !== "private")
            descriptionTokens.update(tokenCountInput(currentCharacter.desc));
        else descriptionTokens.reset();
    });
    $effect.pre(() => {
        if (shownTab !== 0) return;
        if (currentCharacter && licensed !== "private")
            firstMessageTokens.update(tokenCountInput(currentCharacter.firstMessage));
        else firstMessageTokens.reset();
    });
    $effect.pre(() => {
        if (shownTab === 0) localNoteTokens.update(tokenCountInput(currentChat?.note ?? ""));
    });

    $effect.pre(() => {
        if (currentCharacter?.ttsMode === "novelai" && currentCharacter.naittsConfig === undefined) {
            currentCharacter.naittsConfig = {
                customvoice: false,
                voice: "Aini",
                version: "v2",
            };
        }
    });
    $effect.pre(() => {
        if (currentCharacter?.ttsMode === "gptsovits" && currentCharacter.gptSoVitsConfig === undefined) {
            currentCharacter.gptSoVitsConfig = {
                url: "",
                use_auto_path: false,
                ref_audio_path: "",
                use_long_audio: false,
                ref_audio_data: {
                    fileName: "",
                    assetId: "",
                },
                volume: 1.0,
                text_lang: "auto",
                text: "en",
                use_prompt: false,
                prompt_lang: "en",
                top_p: 1,
                temperature: 0.7,
                speed: 1,
                top_k: 5,
                text_split_method: "cut0",
            };
        }
    });

    let fishSpeechModels: {
        _id: string;
        title: string;
        description: string;
    }[] = $state([]);

    $effect.pre(() => {
        if (currentCharacter?.ttsMode === "fishspeech" && currentCharacter.fishSpeechConfig === undefined) {
            currentCharacter.fishSpeechConfig = {
                model: {
                    _id: "",
                    title: "",
                    description: "",
                },
                chunk_length: 200,
                normalize: false,
            };
        }
    });

    const ttsCredentials = $derived(
        (settings.credentials ?? []).filter((entry) => CHARACTER_TTS_CREDENTIAL_TYPES.includes(entry.type)),
    );

    const boundTtsCredential = $derived(
        settings.credentials?.find((entry) => entry.id === currentCharacter?.oaiTTSConfig?.credentialId),
    );

    $effect.pre(() => {
        if (currentCharacter?.ttsMode === "openai" && currentCharacter.oaiTTSConfig === undefined) {
            currentCharacter.oaiTTSConfig = {
                enabled: false,
                format: "mp3",
            };
        }
    });

    async function getFishSpeechModels() {
        try {
            const url = "https://api.fish.audio/model?self=true";
            const res = auxSecretSet("fishSpeechKey")
                ? await auxFetchJson("fishspeech-models", url, { method: "GET" })
                : await globalFetch(url, { method: "GET" });
            const data = res.ok ? res.data : {};

            if (Array.isArray(data.items)) {
                fishSpeechModels = data.items.map((item) => ({
                    _id: item._id || "",
                    title: item.title || "",
                    description: item.description || "",
                }));
            } else {
                console.error("Expected an array of items, but received:", data.items);
                fishSpeechModels = [];
            }
        } catch (error) {
            console.error("Error fetching fish speech models:", error);
            fishSpeechModels = [];
        }
    }

    // A malformed entry that is not an object has no identity and is keyed by its position.
    const biasRowKeys = $derived(
        (currentCharacter?.bias ?? []).map((bias: unknown, i) =>
            bias !== null && typeof bias === "object" ? recordValueIdentity(bias) : i,
        ),
    );

    /** The live bias entry of a row, undefined once it is gone. */
    function biasOfRow(rowKey: symbol | number) {
        const index = biasRowKeys.indexOf(rowKey);
        return index === -1 ? undefined : currentCharacter.bias[index];
    }

    function setBias<F extends 0 | 1>(rowKey: symbol | number, field: F, value: [string, number][F]) {
        const bias = biasOfRow(rowKey);
        if (bias) bias[field] = value;
    }

    /** The names of lore entries tied to a greeting by its number. The greeting of an `unused` one is deleted. */
    type GreetingLore = { following: string[]; unused: string[] };

    // Greetings are strings that may repeat, so their rows carry keys of their own. The keys are derived from the
    // list's length: a list changed from outside never renders with a row that has no key.
    let nextGreetingRowKey = 0;
    let greetingRows: { owner: string | undefined; keys: number[] } = { owner: undefined, keys: [] };
    let greetingRowKeys = $derived.by(() => {
        const owner = currentCharacter?.chaId;
        const length = currentCharacter?.alternateGreetings?.length ?? 0;
        const keys = owner === greetingRows.owner ? greetingRows.keys.slice(0, length) : [];
        while (keys.length < length) keys.push(nextGreetingRowKey++);
        greetingRows = { owner, keys };
        return keys;
    });

    /**
     * Records the row order of a local move or deletion, in the same task as the list write, and renumbers the chats
     * that follow this card and the card's lore, so that each keeps its greeting. The server takes no edit of a chat
     * in the trash. Returns all lore that follows a greeting once one of its numbers changed: the next press of an
     * arrow may reach another entry.
     */
    function setGreetingRowKeys(keys: number[]): GreetingLore {
        const chaId = currentCharacter.chaId;
        for (const { id, fmIndex } of activeChatList(chaId)) {
            const rowKey = greetingRowKeys[fmIndex];
            const ref = { chaId, chatId: id };
            if (rowKey === undefined || !chatFollowsHead(ref)) continue;
            try {
                // A deleted greeting leaves -1, the first message. An unchanged number is not written.
                setChatMeta(ref, { fmIndex: keys.indexOf(rowKey) });
            } catch (error) {
                // A chat with a refused edit takes no other while it generates. The rest still follow.
                console.error(error);
            }
        }
        const lore: GreetingLore = { following: [], unused: [] };
        let changed = false;
        for (const entry of currentCharacter.globalLore ?? []) {
            const numbers: number[] = [];
            const content = renumberGreetingLines(entry.content ?? "", (number) => {
                const rowKey = greetingRowKeys[number - 1];
                if (rowKey === undefined) return number;
                // -1 for a deleted greeting: no chat has it, so the entry stays off.
                numbers.push(keys.indexOf(rowKey) + 1 || -1);
                return numbers.at(-1)!;
            });
            if (numbers.length === 0) continue;
            const name = entry.comment || entry.key || language.loreBulk.unnamedEntry;
            lore[numbers.includes(-1) ? "unused" : "following"].push(name);
            if (content === entry.content) continue;
            entry.content = content;
            changed = true;
        }
        greetingRows = { owner: chaId, keys };
        greetingRowKeys = keys;
        return changed ? lore : { following: [], unused: [] };
    }

    // What the notice has named since the editor opened: a greeting often moves by several presses in a row.
    const noticedGreetingUses = new Set<string>();

    /** Names, once each, the lore that follows its greeting and the texts whose numbers only the author can check. */
    function noticeGreetingUses({ following, unused }: GreetingLore) {
        const card = currentCharacter;
        const texts: [string, unknown][] = [
            [language.firstMessage, card.firstMessage],
            [language.altGreet, card.alternateGreetings],
            [language.description, card.desc],
            [language.additionalText, card.additionalText],
            [language.personality, card.personality],
            [language.scenario, card.scenario],
            [language.exampleMessage, card.exampleMessage],
            [language.systemPrompt, card.systemPrompt],
            [language.replaceGlobalNote, card.replaceGlobalNote],
            [language.depthPrompt, card.depth_prompt],
            [language.loreBook, card.globalLore],
            [language.regexScript, card.customscript],
            [language.triggerScript, card.triggerscript],
            [language.backgroundHTML, card.backgroundHTML],
        ];
        const calling = texts
            .filter(([, text]) => callsGreetingIndex(JSON.stringify(text) ?? ""))
            .map(([label]) => label);
        const fresh = (use: string, names: string[]) =>
            names.filter((name) => {
                const key = JSON.stringify([card.chaId, use, name]);
                return !noticedGreetingUses.has(key) && noticedGreetingUses.add(key);
            });
        const brief = (names: string[]) =>
            names.length <= 5
                ? names.join(", ")
                : `${names.slice(0, 5).join(", ")} ${language.altGreetNumbersMore(names.length - 5)}`;
        const uses = [
            brief(fresh("following", following)),
            brief(fresh("unused", unused)),
            fresh("text", calling).join(", "),
        ] as const;
        if (uses.some(Boolean)) alertNormal(language.altGreetNumbersNotice(...uses));
    }

    function setAlternateGreeting(rowKey: number, value: string) {
        const index = greetingRowKeys.indexOf(rowKey);
        if (index !== -1) currentCharacter.alternateGreetings[index] = value;
    }

    function moveAlternateGreeting(rowKey: number, offset: -1 | 1) {
        const index = greetingRowKeys.indexOf(rowKey);
        const target = index + offset;
        if (index === -1 || target < 0 || target >= greetingRowKeys.length) return;
        const keys = [...greetingRowKeys];
        keys[index] = keys[target];
        keys[target] = rowKey;
        const lore = setGreetingRowKeys(keys);
        let alternateGreetings = currentCharacter.alternateGreetings;
        let temp = alternateGreetings[index];
        alternateGreetings[index] = alternateGreetings[target];
        alternateGreetings[target] = temp;
        currentCharacter.alternateGreetings = alternateGreetings;
        noticeGreetingUses(lore);
    }

    async function removeAlternateGreeting(rowKey: number) {
        const chaId = currentCharacter.chaId;
        const greeting = currentCharacter.alternateGreetings[greetingRowKeys.indexOf(rowKey)];
        if (greeting && !(await alertConfirm(language.altGreetRemoveConfirm))) return;
        // While it asked, the character or its list may have changed: only the greeting asked about is deleted.
        const index = greetingRowKeys.indexOf(rowKey);
        const character = selectedCharacter();
        if (index === -1 || character?.chaId !== chaId || character.type !== "character") return;
        if (character.alternateGreetings[index] !== greeting) return;
        const lore = setGreetingRowKeys(greetingRowKeys.filter((key) => key !== rowKey));
        let alternateGreetings = character.alternateGreetings;
        alternateGreetings.splice(index, 1);
        character.alternateGreetings = alternateGreetings;
        noticeGreetingUses(lore);
    }
</script>

{#if currentCharacter}
    {#if openChatPin}
        <div
            class="mb-2 rounded-md border border-darkborderc bg-darkbutton p-2 text-sm"
            class:text-textcolor={!openChatPin.gone}
            class:text-draculared={openChatPin.gone}
            role="status"
            data-char-config-version-notice
        >
            {openChatPin.gone ? versionStrings.pinnedGoneNotice : versionStrings.pinnedNotice(openChatPin.label)}
        </div>
    {/if}
    {#if licensed === "private"}
        <div
            class="flex mb-2 risu-charconfig-tabs"
            class:gap-2={iconButtonSize === 24}
            class:gap-1={iconButtonSize < 24}
        >
            <button
                class={shownTab === 0 ? "text-textcolor " : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 0;
                }}
            >
                <UserIcon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 6 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 6;
                }}
            >
                <Share2Icon size={iconButtonSize} />
            </button>
        </div>
    {:else}
        <div
            class="flex mb-2 risu-charconfig-tabs"
            class:gap-2={iconButtonSize === 24}
            class:gap-1={iconButtonSize < 24}
        >
            <button
                class={shownTab === 0 ? "text-textcolor " : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 0;
                }}
            >
                <UserIcon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 1 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 1;
                }}
            >
                <SmileIcon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 3 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 3;
                }}
            >
                <BookIcon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 5 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 5;
                }}
            >
                <Volume2Icon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 4 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 4;
                }}
            >
                <Braces size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 2 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 2;
                }}
            >
                <ActivityIcon size={iconButtonSize} />
            </button>
            <button
                class={shownTab === 6 ? "text-textcolor" : "text-textcolor2"}
                onclick={() => {
                    $CharConfigSubMenu = 6;
                }}
            >
                <Share2Icon size={iconButtonSize} />
            </button>
        </div>
    {/if}

    {#if shownTab === 0}
        {#if licensed !== "private"}
            <TextInput size="xl" marginBottom placeholder="Character Name" bind:value={currentCharacter.name} />
            <span class="text-textcolor">{language.description} <Help key="charDesc" /></span>
            <TextAreaInput
                popupEditorContext={currentCharacter.chaId}
                margin="both"
                autocomplete="off"
                bind:value={currentCharacter.desc}
            ></TextAreaInput>
            <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.desc} {language.tokens}</span>
            <span class="text-textcolor">{language.firstMessage} <Help key="charFirstMessage" /></span>
            <TextAreaInput
                popupEditorContext={currentCharacter.chaId}
                margin="both"
                autocomplete="off"
                bind:value={currentCharacter.firstMessage}
            ></TextAreaInput>
            <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.firstMsg} {language.tokens}</span>
        {/if}
        <!-- Local to this server, never in a card, so a private card shows it too. -->
        <span class="text-textcolor">{language.customNotificationMessage} <Help key="customNotificationMessage" /></span
        >
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.customNotificationMessage}
        />
        <!-- The answers to `RemoteMediaBanner`, local as well. -->
        {@const { allowed = [], refused = [] } = currentCharacter.remoteMedia ?? {}}
        {#if allowed.length + refused.length > 0}
            <span class="text-textcolor">{language.remoteMedia.listTitle}</span>
            <p class="text-sm text-textcolor2">{language.remoteMedia.listHelp}</p>
            <ul class="mt-2 mb-6 space-y-2">
                {#each [...allowed, ...refused] as server (server)}
                    <li class="flex items-center gap-2 text-sm">
                        <span class="min-w-0 flex-1 break-all">{server}</span>
                        <span class="text-textcolor2">
                            {allowed.includes(server) ? language.remoteMedia.allowed : language.remoteMedia.blocked}
                        </span>
                        <Button
                            size="sm"
                            styled="outlined"
                            onclick={() => {
                                // Leaves out `quiet`, so a card that was told to stop asking starts again.
                                const others = (servers: string[]) => servers.filter((other) => other !== server);
                                currentCharacter.remoteMedia = { allowed: others(allowed), refused: others(refused) };
                            }}>{language.remoteMedia.remove}</Button
                        >
                    </li>
                {/each}
            </ul>
        {/if}
        <!-- The chat's fields wait while the selected chat loads. -->
        {#if currentChat}
            <span class="text-textcolor">{language.authorNote} <Help key="chatNote" /></span>
            <TextAreaInput
                popupEditorContext={chatContext}
                margin="both"
                autocomplete="off"
                bind:value={() => currentChat.note, (note) => setCurrentChatMeta({ note })}
                placeholder={getAuthorNoteDefaultText()}
            />
            <span class="text-textcolor2 mb-6 text-sm risu-token-count">{tokens.localNote} {language.tokens}</span>
        {/if}

        <Toggles chatRef={currentChatRef()} />
    {:else if shownTab === 1}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.characterDisplay}</h2>

        <div class="flex w-full rounded-md border border-selected mb-4 risu-seg risu-seg-wrap">
            <button
                onclick={() => {
                    viewSubMenu = 0;
                }}
                class="p-2 flex-1"
                class:bg-selected={viewSubMenu === 0}
            >
                <span>{language.charIcon}</span>
            </button>
            <button
                onclick={() => {
                    viewSubMenu = 1;
                }}
                class="p2 flex-1 border-r border-l border-selected"
                class:bg-selected={viewSubMenu === 1}
            >
                <span>{language.viewScreen}</span>
            </button>
            <button
                onclick={() => {
                    viewSubMenu = 2;
                }}
                class="p-2 flex-1"
                class:bg-selected={viewSubMenu === 2}
            >
                <span>{language.additionalAssets}</span>
            </button>
        </div>

        {#if viewSubMenu === 0}
            <div class="p-2 border-darkborderc border rounded-md flex flex-wrap gap-2 risu-panel">
                {#if currentCharacter.image !== "" && currentCharacter.image}
                    <button
                        onclick={() => {
                            if (currentCharacter.image !== "" && currentCharacter.image && iconRemoveMode) {
                                currentCharacter.image = "";
                                if (currentCharacter.ccAssets && currentCharacter.ccAssets.length > 0) {
                                    changeCharImage(currentCharacter.chaId, 0);
                                }
                                iconRemoveMode = false;
                            }
                        }}
                    >
                        {#await getCharImage(currentCharacter.image, currentCharacter.largePortrait ? "lgcss" : "css", 512)}
                            <div
                                class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow risu-icon-tile"
                                class:ring-red-500={iconRemoveMode}
                            ></div>
                        {:then im}
                            <div
                                class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer ring-3 transition-shadow risu-icon-tile"
                                class:ring-red-500={iconRemoveMode}
                                style={im}
                            ></div>
                        {/await}
                    </button>
                {/if}
                {#if currentCharacter.ccAssets}
                    {#each currentCharacter.ccAssets as assets, i}
                        <button
                            onclick={async () => {
                                if (!iconRemoveMode) {
                                    changeCharImage(currentCharacter.chaId, i);
                                } else {
                                    currentCharacter.ccAssets = currentCharacter.ccAssets.filter(
                                        (_, index) => index !== i,
                                    );
                                    iconRemoveMode = false;
                                }
                            }}
                        >
                            {#await getCharImage(assets.uri, currentCharacter.largePortrait ? "lgcss" : "css", 512)}
                                <div
                                    class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow risu-icon-tile"
                                    class:ring-red-500={iconRemoveMode}
                                    class:ring-3={iconRemoveMode}
                                ></div>
                            {:then im}
                                <div
                                    class="rounded-md h-24 w-24 shadow-lg bg-textcolor2 cursor-pointer hover:ring-3 transition-shadow risu-icon-tile"
                                    style={im}
                                    class:ring-red-500={iconRemoveMode}
                                    class:ring-3={iconRemoveMode}
                                ></div>
                            {/await}
                        </button>
                    {/each}
                {/if}
                <button
                    onclick={async () => {
                        await selectCharImg(currentCharacter.chaId);
                    }}
                >
                    <div
                        class="rounded-md h-24 w-24 cursor-pointer border-darkborderc border border-dashed flex justify-center items-center hover:border-blue-500 risu-icon-add"
                        style={currentCharacter.largePortrait ? "height: 10.66rem;" : ""}
                    >
                        <PlusIcon />
                    </div>
                </button>
            </div>
            <div class="flex w-full items-end justify-end mt-2 risu-icon-row">
                <button
                    class={iconRemoveMode ? "text-red-500" : "text-textcolor2 hover:text-textcolor"}
                    onclick={() => {
                        iconRemoveMode = !iconRemoveMode;
                    }}
                >
                    <TrashIcon size="18" />
                </button>
            </div>

            {#if currentCharacter.image !== ""}
                <div class="flex items-center mt-4">
                    <Check bind:check={currentCharacter.largePortrait} name={language.largePortrait} />
                </div>
            {/if}
        {:else if viewSubMenu === 1}
            <!-- svelte-ignore block_empty -->

            <SelectInput
                className="mb-2"
                bind:value={
                    () => currentCharacter.viewScreen,
                    (viewScreen) => updateInlayScreen(currentCharacter, { viewScreen })
                }
            >
                <OptionInput value="none">{language.none}</OptionInput>
                <OptionInput value="emotion">{language.emotionImage}</OptionInput>
                <OptionInput value="imggen">{language.imageGeneration}</OptionInput>
            </SelectInput>

            {#if currentCharacter.viewScreen === "emotion"}
                <span class="text-textcolor mt-6">{language.emotionImage} <Help key="emotion" /></span>
                <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>

                <div class="w-full max-w-full border border-selected p-2 rounded-md risu-panel">
                    <table class="w-full max-w-full tabler">
                        <tbody>
                            <tr>
                                <th class="font-medium w-1/3">{language.image}</th>
                                <th class="font-medium w-1/2">{language.emotion}</th>
                                <th class="font-medium"></th>
                            </tr>
                            {#if currentCharacter.emotionImages.length === 0}
                                <tr>
                                    <td colspan="3">{language.noImages}</td>
                                </tr>
                            {:else}
                                {#each emotionIndices as index}
                                    <tr>
                                        <td class="font-medium truncate w-1/3">
                                            {#if settings.ui.hideAllImages}
                                                <img src="/none.webp" alt="img" class="w-full" />
                                            {:else}
                                                <LazyFileSrc
                                                    path={currentCharacter.emotionImages[index][1]}
                                                    thumbnailSize={256}
                                                >
                                                    {#snippet children(src)}
                                                        <img {src} alt="img" class="w-full" />
                                                    {/snippet}
                                                </LazyFileSrc>
                                            {/if}
                                        </td>
                                        <td
                                            class="font-medium truncate w-1/2"
                                            use:guardNameFocus={{
                                                owner: assetsOwnerId,
                                                row: currentCharacter.emotionImages[index],
                                                local: () => currentCharacter.emotionImages === renamedEmotionList,
                                            }}
                                        >
                                            <TextInput
                                                marginBottom
                                                size="lg"
                                                value={currentCharacter.emotionImages[index][0]}
                                                oninput={(event) => renameEmotion(index, event.currentTarget.value)}
                                            />
                                        </td>
                                        <td>
                                            <button
                                                class="font-medium cursor-pointer hover:text-green-500"
                                                onclick={() => {
                                                    rmCharEmotion(currentCharacter.chaId, index);
                                                }}><TrashIcon /></button
                                            >
                                        </td>
                                    </tr>
                                {/each}
                                {#if emotionCount > shownEmotions}
                                    <tr>
                                        <td colspan="3">
                                            <Button
                                                className="w-full mt-2"
                                                onclick={() => (shownEmotions += ASSET_LIST_PAGE)}
                                            >
                                                {language.loadMore}
                                            </Button>
                                        </td>
                                    </tr>
                                {/if}
                            {/if}
                        </tbody>
                    </table>
                </div>

                <div class="text-textcolor2 hover:text-textcolor mt-2 flex risu-icon-row">
                    {#if !$addingEmotion}
                        <button
                            class="cursor-pointer hover:text-green-500"
                            onclick={() => {
                                addCharEmotion(currentCharacter.chaId);
                            }}
                        >
                            <PlusIcon />
                        </button>
                    {:else}
                        <span>Loading...</span>
                    {/if}
                </div>

                {#if currentCharacter.inlayViewScreen}
                    <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
                    <TextAreaInput
                        popupEditorContext={currentCharacter.chaId}
                        bind:value={currentCharacter.newGenData.emotionInstructions}
                    />
                {/if}

                <CheckInput
                    bind:check={
                        () => currentCharacter.inlayViewScreen,
                        (inlayViewScreen) => updateInlayScreen(currentCharacter, { inlayViewScreen })
                    }
                    name={language.inlayViewScreen}
                    onChange={() => {
                        if (currentCharacter.inlayViewScreen && currentCharacter.additionalAssets === undefined) {
                            currentCharacter.additionalAssets = [];
                        } else if (
                            !currentCharacter.inlayViewScreen &&
                            (currentCharacter.additionalAssets?.length ?? 0) === 0
                        ) {
                            currentCharacter.additionalAssets = undefined;
                        }
                    }}
                />
            {/if}
            {#if currentCharacter.viewScreen === "imggen"}
                <span class="text-textcolor mt-6">{language.imageGeneration} <Help key="imggen" /></span>
                <span class="text-textcolor2 text-xs">{language.emotionWarn}</span>

                <span class="text-textcolor mt-2">{language.imgGenPrompt}</span>
                <TextAreaInput
                    popupEditorContext={currentCharacter.chaId}
                    bind:value={currentCharacter.newGenData.prompt}
                />
                <span class="text-textcolor mt-2">{language.imgGenNegatives}</span>
                <TextAreaInput
                    popupEditorContext={currentCharacter.chaId}
                    bind:value={currentCharacter.newGenData.negative}
                />
                <span class="text-textcolor mt-2">{language.imgGenInstructions}</span>
                <TextAreaInput
                    popupEditorContext={currentCharacter.chaId}
                    bind:value={currentCharacter.newGenData.instructions}
                />

                <CheckInput
                    bind:check={
                        () => currentCharacter.inlayViewScreen,
                        (inlayViewScreen) => updateInlayScreen(currentCharacter, { inlayViewScreen })
                    }
                    name={language.inlayViewScreen}
                />
            {/if}
        {:else if viewSubMenu === 2}
            {#if settings.memoryTranslateMedia.newImageHandlingBeta}
                <CheckInput bind:check={currentCharacter.prebuiltAssetCommand} name={language.insertAssetPrompt} />

                <span class="text-textcolor mt-2">{language.assetStyle}</span>
                <SelectInput className="mb-2" bind:value={currentCharacter.prebuiltAssetStyle}>
                    <OptionInput value="">{language.static}</OptionInput>
                    <OptionInput value="dynamic">{language.dynamic}</OptionInput>
                </SelectInput>
            {/if}
            <div class="w-full max-w-full border border-selected rounded-md p-2 mt-2 risu-panel">
                <table class="contain w-full max-w-full tabler mt-2">
                    <tbody>
                        <tr>
                            <th class="font-medium">{language.value}</th>
                            <th class="font-medium cursor-pointer w-10">
                                <button
                                    class="hover:text-green-500"
                                    onclick={async () => {
                                        // The character this was opened for, found again after each await.
                                        const chaId = currentCharacter.chaId;
                                        const target = () => {
                                            const found = characterList().find((entry) => entry?.chaId === chaId);
                                            return found?.type === "character" ? found : undefined;
                                        };
                                        const da = await selectMultipleFileHandles([
                                            "png",
                                            "webp",
                                            "mp4",
                                            "mp3",
                                            "gif",
                                            "jpeg",
                                            "jpg",
                                            "ttf",
                                            "otf",
                                            "css",
                                            "webm",
                                            "woff",
                                            "woff2",
                                            "svg",
                                            "avif",
                                        ]);
                                        if (!target()) {
                                            return;
                                        }
                                        target().additionalAssets = target().additionalAssets ?? [];
                                        if (da.length === 0) {
                                            return;
                                        }
                                        const extensions = da.map((f) => f.name.split(".").pop().toLowerCase());
                                        let keys: string[];
                                        try {
                                            keys = await savePickedFiles(da, (f) =>
                                                f.name.split(".").pop().toLowerCase(),
                                            );
                                        } catch (error) {
                                            alertError(error);
                                            return;
                                        }
                                        const char = target();
                                        if (!char) {
                                            return;
                                        }
                                        // The list is immutable: appended to the latest one, replaced whole.
                                        char.additionalAssets = [
                                            ...(char.additionalAssets ?? []),
                                            ...da.map((f, i): [string, string, string] => [
                                                f.name,
                                                keys[i],
                                                extensions[i],
                                            ]),
                                        ];
                                    }}
                                >
                                    <PlusIcon />
                                </button>
                            </th>
                        </tr>
                        <tr>
                            <td colspan="2">
                                <TextInput
                                    fullwidth
                                    placeholder={language.search}
                                    bind:value={() => assetQuery, setAssetQuery}
                                />
                            </td>
                        </tr>
                        {#if matchedAssets?.length === 0}
                            <tr>
                                <td colspan="2" class="text-textcolor2">{language.noMatchingAssets}</td>
                            </tr>
                        {:else if !currentCharacter.additionalAssets || currentCharacter.additionalAssets.length === 0}
                            <tr>
                                <td class="text-textcolor2"> No Assets</td>
                            </tr>
                        {:else}
                            {#each assetIndices as index}
                                {@const assets = currentCharacter.additionalAssets[index]}
                                {@const extension = assetExtension(assets)}
                                <tr>
                                    <td
                                        class="font-medium truncate"
                                        use:guardNameFocus={{
                                            owner: assetsOwnerId,
                                            row: assets,
                                            local: () => currentCharacter.additionalAssets === renamedList,
                                        }}
                                    >
                                        {#if settings.ui.useAdditionalAssetsPreview && ["mp4", "mp3", "png", "webp", "jpeg", "jpg", "gif"].includes(extension)}
                                            <LazyFileSrc
                                                path={assets[1]}
                                                thumbnailSize={extension === "mp4" || extension === "mp3"
                                                    ? undefined
                                                    : 256}
                                            >
                                                {#snippet children(src)}
                                                    {#if extension === "mp4"}
                                                        <!-- svelte-ignore a11y_media_has_caption -->
                                                        <video controls class="mt-2 px-2 w-full m-1 rounded-md"
                                                            ><source {src} type="video/mp4" /></video
                                                        >
                                                    {:else if extension === "mp3"}
                                                        <audio
                                                            controls
                                                            class="mt-2 px-2 w-full h-16 m-1 rounded-md"
                                                            loop><source {src} type="audio/mpeg" /></audio
                                                        >
                                                    {:else}
                                                        <img {src} class="w-16 h-16 m-1 rounded-md" alt={assets[0]} />
                                                    {/if}
                                                {/snippet}
                                            </LazyFileSrc>
                                        {/if}
                                        <TextInput
                                            size="sm"
                                            marginBottom
                                            value={assets[0]}
                                            oninput={(event) => renameAsset(index, event.currentTarget.value)}
                                            placeholder="..."
                                        />
                                    </td>

                                    <th class="font-medium cursor-pointer w-10">
                                        <button
                                            class="hover:text-blue-500"
                                            onclick={() => {
                                                currentCharacter.additionalAssets =
                                                    currentCharacter.additionalAssets.filter((_, i) => i !== index);
                                            }}
                                        >
                                            <TrashIcon />
                                        </button>
                                        {#if settings.ui.useAdditionalAssetsPreview}
                                            <button
                                                class="hover:text-blue-500"
                                                class:text-textcolor2={currentCharacter.prebuiltAssetExclude?.includes?.(
                                                    assets[1],
                                                )}
                                                onclick={() => {
                                                    currentCharacter.prebuiltAssetExclude ??= [];
                                                    if (currentCharacter.prebuiltAssetExclude.includes(assets[1])) {
                                                        currentCharacter.prebuiltAssetExclude =
                                                            currentCharacter.prebuiltAssetExclude.filter(
                                                                (e) => e !== assets[1],
                                                            );
                                                    } else {
                                                        currentCharacter.prebuiltAssetExclude.push(assets[1]);
                                                    }
                                                }}
                                            >
                                                {#if currentCharacter?.prebuiltAssetExclude?.includes?.(assets[1])}
                                                    <ImageOffIcon />
                                                {:else}
                                                    <ImageIcon />
                                                {/if}
                                            </button>
                                        {/if}
                                    </th>
                                </tr>
                            {/each}
                            {#if assetCount > shownAssets}
                                <tr>
                                    <td colspan="2">
                                        <Button
                                            className="w-full mt-2"
                                            onclick={() => (shownAssets += ASSET_LIST_PAGE)}
                                        >
                                            {language.loadMore}
                                        </Button>
                                    </td>
                                </tr>
                            {/if}
                        {/if}
                    </tbody>
                </table>
            </div>
        {/if}
    {:else if shownTab === 3}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.loreBook} <Help key="lorebook" /></h2>
        <LoreBook />
    {:else if shownTab === 4}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.scripts}</h2>

        <span class="text-textcolor mt-2">{language.backgroundHTML} <Help key="backgroundHTML" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.backgroundHTML}
        ></TextAreaInput>

        <span class="text-textcolor mt-4">{language.regexScript} <Help key="regexScript" /></span>
        <RegexList bind:value={currentCharacter.customscript} popupEditorContext={currentCharacter.chaId} />
        <div class="text-textcolor2 mt-2 flex gap-2 risu-icon-row">
            <button
                class="font-medium cursor-pointer hover:text-green-500"
                onclick={() => {
                    let script = currentCharacter.customscript;
                    script.push({
                        comment: "",
                        in: "",
                        out: "",
                        type: "editinput",
                    });
                    currentCharacter.customscript = script;
                }}><PlusIcon /></button
            >
            <button
                class="font-medium cursor-pointer hover:text-green-500"
                onclick={() => {
                    exportRegex(currentCharacter.customscript);
                }}><DownloadIcon /></button
            >
            <button
                class="font-medium cursor-pointer hover:text-green-500"
                onclick={async () => {
                    const chaId = currentCharacter?.chaId;
                    if (!chaId) return;
                    const imported = await importRegex([]);
                    if (imported.length === 0) return;
                    const target = findCharacter(chaId);
                    if (target?.type !== "character" || target.trashTime) return;
                    const current = $state.snapshot(target.customscript ?? []);
                    updateCharacter(chaId, { customscript: [...current, ...imported] });
                }}><HardDriveUploadIcon /></button
            >
        </div>

        <span class="text-textcolor mt-4">{language.triggerScript} <Help key="triggerScript" /></span>
        <TriggerList
            bind:value={currentCharacter.triggerscript}
            lowLevelAble={currentCharacter.lowLevelAccess}
            popupEditorContext={currentCharacter.chaId}
        />

        <OnboardingEditor />
    {:else if shownTab === 6}
        <!-- Edit-protected characters only expose the remove button on tab 6. -->
        {#if licensed !== "private"}
            {#if currentCharacter.license !== "CC BY-NC-SA 4.0" && currentCharacter.license !== "CC BY-SA 4.0" && currentCharacter.license !== "CC BY-ND 4.0" && currentCharacter.license !== "CC BY-NC-ND 4.0"}
                <Button
                    size="sm"
                    onclick={async () => {
                        const res = await exportChar(currentCharacter.chaId);
                    }}
                    className="mt-2 risu-share-btn">{language.exportCharacter}</Button
                >
            {/if}

            <Button
                onclick={() => {
                    mergeSourceId = currentCharacter.chaId;
                }}
                className="mt-2 risu-share-btn"
                size="sm">{versionStrings.merge}</Button
            >
        {/if}

        <Button
            onclick={async () => {
                removeChar(currentCharacter.chaId, currentCharacter.name);
            }}
            className="mt-2 risu-share-btn risu-share-remove"
            size="sm">{language.removeCharacter}</Button
        >

        {#if licensed !== "private" && versionRows.length > 0}
            {@const chaId = currentCharacter.chaId}
            <h2 class="mt-6 mb-2 text-xl font-bold">{versionStrings.history}</h2>
            <div class="flex flex-col gap-2" data-char-config-version-history>
                {#each versionRows as version (version.id)}
                    {@const chatCount = versionChatCounts.get(version.id) ?? 0}
                    {@const busy = busyVersions.has(versionKey(chaId, version.id))}
                    <div
                        class="flex flex-col gap-1 rounded-md border border-darkborderc p-2"
                        data-char-config-version={version.id}
                    >
                        <div class="flex items-baseline gap-2">
                            <span class="grow truncate font-semibold text-textcolor">{version.label}</span>
                            {#if version.characterVersion}
                                <span class="shrink-0 text-sm text-textcolor2">{version.characterVersion}</span>
                            {/if}
                        </div>
                        <span class="text-xs text-textcolor2">
                            {new Date(version.createdAt).toLocaleString()} · {versionStrings.chatCount(chatCount)}
                        </span>
                        <div class="flex flex-wrap gap-2">
                            <Button size="sm" disabled={busy} onclick={() => cloneVersion(chaId, version.id)}
                                >{versionStrings.clone}</Button
                            >
                            <Button size="sm" disabled={busy} onclick={() => activateVersion(chaId, version.id)}
                                >{versionStrings.activate}</Button
                            >
                            <Button
                                size="sm"
                                styled="danger"
                                disabled={busy || chatCount > 0}
                                title={chatCount > 0 ? versionStrings.inUseHint(chatCount) : undefined}
                                onclick={() => deleteVersion(chaId, version.id)}>{versionStrings.delete}</Button
                            >
                        </div>
                        {#if chatCount > 0}
                            <span class="text-xs text-textcolor2">{versionStrings.inUseHint(chatCount)}</span>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    {:else if shownTab === 5}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">TTS</h2>
        <span class="text-textcolor">{language.provider}</span>
        <SelectInput
            className="mb-4 mt-2"
            bind:value={currentCharacter.ttsMode}
            onchange={(e) => {
                currentCharacter.ttsSpeech = "";
            }}
        >
            <OptionInput value="">{language.disabled}</OptionInput>
            <OptionInput value="elevenlab">ElevenLabs</OptionInput>
            <OptionInput value="webspeech">Web Speech</OptionInput>
            <OptionInput value="VOICEVOX">VOICEVOX</OptionInput>
            <OptionInput value="openai">OpenAI</OptionInput>
            <OptionInput value="novelai">NovelAI</OptionInput>
            <OptionInput value="huggingface">Huggingface</OptionInput>
            <OptionInput value="vits">VITS</OptionInput>
            <OptionInput value="gptsovits">GPT-SoVITS</OptionInput>
            <OptionInput value="fishspeech">fish-speech</OptionInput>
        </SelectInput>

        {#if currentCharacter.ttsMode === "webspeech"}
            {#if !globalThis.speechSynthesis}
                <span class="text-textcolor">Web Speech isn't supported in your browser or OS</span>
            {:else}
                <span class="text-textcolor">{language.Speech}</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.ttsSpeech}>
                    <OptionInput value="">Auto</OptionInput>
                    {#each getWebSpeechTTSVoices() as voice}
                        <OptionInput value={voice}>{voice}</OptionInput>
                    {/each}
                </SelectInput>
                {#if currentCharacter.ttsSpeech !== ""}
                    <span class="text-red-400 text-sm">{language.ttsAutoImportWarning}</span>
                {/if}
            {/if}
        {:else if currentCharacter.ttsMode === "elevenlab"}
            <span class="text-sm mb-2 text-textcolor2">{language.elevenLabsKeyLocationHint}</span>
            {#await getElevenTTSVoices() then voices}
                <span class="text-textcolor">{language.Speech}</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.ttsSpeech}>
                    <OptionInput value="">Unset</OptionInput>
                    {#each voices as voice}
                        <OptionInput value={voice.voice_id}>{voice.name}</OptionInput>
                    {/each}
                </SelectInput>
            {/await}
        {:else if currentCharacter.ttsMode === "VOICEVOX"}
            <span class="text-textcolor">Speaker</span>
            <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.voicevoxConfig.speaker}>
                {#await getVOICEVOXVoices() then voices}
                    {#each voices as voice}
                        <OptionInput
                            value={voice.list}
                            selected={currentCharacter.voicevoxConfig.speaker === voice.list}>{voice.name}</OptionInput
                        >
                    {/each}
                {:catch}
                    <!-- No options: the stored speaker stays selected. -->
                {/await}
            </SelectInput>
            {#if currentCharacter.voicevoxConfig.speaker}
                <span class="text=neutral-200">Style</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.ttsSpeech}>
                    {#each JSON.parse(currentCharacter.voicevoxConfig.speaker) as styles}
                        <OptionInput value={styles.id} selected={currentCharacter.ttsSpeech === styles.id}
                            >{styles.name}</OptionInput
                        >
                    {/each}
                </SelectInput>
            {/if}
            <span class="text-textcolor">Speed scale</span>
            <NumberInput
                size={"sm"}
                marginBottom
                bind:value={
                    () => currentCharacter.voicevoxConfig.SPEED_SCALE, (value) => setVoicevoxScale("SPEED_SCALE", value)
                }
                onChange={({ currentTarget }) =>
                    resetNonFiniteVoicevoxScale("SPEED_SCALE", currentTarget.valueAsNumber)}
            />

            <span class="text-textcolor">Pitch scale</span>
            <NumberInput
                size={"sm"}
                marginBottom
                bind:value={
                    () => currentCharacter.voicevoxConfig.PITCH_SCALE, (value) => setVoicevoxScale("PITCH_SCALE", value)
                }
                onChange={({ currentTarget }) =>
                    resetNonFiniteVoicevoxScale("PITCH_SCALE", currentTarget.valueAsNumber)}
            />

            <span class="text-textcolor">Volume scale</span>
            <NumberInput
                size={"sm"}
                marginBottom
                bind:value={
                    () => currentCharacter.voicevoxConfig.VOLUME_SCALE,
                    (value) => setVoicevoxScale("VOLUME_SCALE", value)
                }
                onChange={({ currentTarget }) =>
                    resetNonFiniteVoicevoxScale("VOLUME_SCALE", currentTarget.valueAsNumber)}
            />

            <span class="text-textcolor">Intonation scale</span>
            <NumberInput
                size={"sm"}
                marginBottom
                bind:value={
                    () => currentCharacter.voicevoxConfig.INTONATION_SCALE,
                    (value) => setVoicevoxScale("INTONATION_SCALE", value)
                }
                onChange={({ currentTarget }) =>
                    resetNonFiniteVoicevoxScale("INTONATION_SCALE", currentTarget.valueAsNumber)}
            />
            <span class="text-sm mb-2 text-textcolor2">{ttsTextLine("ja")}</span>
            <span class="text-sm mb-2 text-textcolor2"
                >To use VOICEVOX, you need to run a colab and put the localtunnel URL in "Settings → Voice & Emotion".
                https://colab.research.google.com/drive/1tyeXJSklNfjW-aZJAib1JfgOMFarAwze</span
            >
        {:else if currentCharacter.ttsMode === "novelai"}
            <span class="text-textcolor">Custom Voice Seed</span>
            <Check bind:check={currentCharacter.naittsConfig.customvoice} />
            {#if !currentCharacter.naittsConfig.customvoice}
                <span class="text-textcolor">Voice</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.naittsConfig.voice}>
                    {#await getNovelAIVoices() then voices}
                        {#each voices as voiceGroup}
                            <optgroup label={voiceGroup.gender} class="bg-darkbg appearance-none">
                                {#each voiceGroup.voices as voice}
                                    <OptionInput value={voice} selected={currentCharacter.naittsConfig.voice === voice}
                                        >{voice}</OptionInput
                                    >
                                {/each}
                            </optgroup>
                        {/each}
                    {/await}
                </SelectInput>
            {:else}
                <span class="text-textcolor">Voice</span>
                <TextInput size={"sm"} bind:value={currentCharacter.naittsConfig.voice} />
            {/if}
            <span class="text-textcolor">Version</span>
            <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.naittsConfig.version}>
                <OptionInput value="v1">v1</OptionInput>
                <OptionInput value="v2">v2</OptionInput>
            </SelectInput>
        {:else if currentCharacter.ttsMode === "openai"}
            <span class="text-textcolor">Voice</span>
            {#if !currentCharacter.oaiTTSConfig?.enabled}
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.oaiVoice}>
                    <OptionInput value="">Unset</OptionInput>
                    {#each oaiVoices as voice}
                        <OptionInput value={voice}>{voice}</OptionInput>
                    {/each}
                </SelectInput>
            {:else}
                <TextInput
                    className="mb-4 mt-2"
                    bind:value={currentCharacter.oaiTTSConfig.voice}
                    placeholder={currentCharacter.oaiVoice || "alloy"}
                />
            {/if}

            <span class="text-textcolor">Advanced (OpenAI-compatible endpoint)</span>
            <Check bind:check={currentCharacter.oaiTTSConfig.enabled} />

            {#if currentCharacter.oaiTTSConfig?.enabled}
                <span class="text-textcolor">Base URL</span>
                <TextInput
                    className="mb-4 mt-2"
                    bind:value={currentCharacter.oaiTTSConfig.baseURL}
                    placeholder="https://api.openai.com/v1"
                />

                <span class="text-textcolor">{language.apiKey}</span>
                <SelectInput
                    className="mb-4 mt-2"
                    bind:value={
                        () => currentCharacter.oaiTTSConfig.credentialId ?? "",
                        (value) => {
                            if (value) currentCharacter.oaiTTSConfig.credentialId = String(value);
                            else delete currentCharacter.oaiTTSConfig.credentialId;
                        }
                    }
                >
                    <OptionInput value="">{language.ttsGlobalOpenAIKey}</OptionInput>
                    {#each ttsCredentials as credential (credential.id)}
                        <OptionInput value={credential.id}
                            >{credential.name || language.sharedApiKeys.unnamedKey}</OptionInput
                        >
                    {/each}
                    {#if currentCharacter.oaiTTSConfig.credentialId && !ttsCredentials.some((entry) => entry.id === currentCharacter.oaiTTSConfig.credentialId)}
                        <OptionInput value={currentCharacter.oaiTTSConfig.credentialId} disabled selected>
                            {boundTtsCredential
                                ? boundTtsCredential.name || language.sharedApiKeys.unnamedKey
                                : language.sharedApiKeys.missingKey}
                        </OptionInput>
                    {/if}
                </SelectInput>

                <span class="text-textcolor">Model</span>
                <TextInput className="mb-4 mt-2" bind:value={currentCharacter.oaiTTSConfig.model} placeholder="tts-1" />

                <span class="text-textcolor">Response Format</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.oaiTTSConfig.format}>
                    <OptionInput value="mp3">mp3</OptionInput>
                    <OptionInput value="opus">opus</OptionInput>
                    <OptionInput value="aac">aac</OptionInput>
                    <OptionInput value="flac">flac</OptionInput>
                    <OptionInput value="wav">wav</OptionInput>
                    <OptionInput value="pcm">pcm</OptionInput>
                </SelectInput>
            {/if}
        {:else if currentCharacter.ttsMode === "huggingface"}
            <span class="text-textcolor">Model</span>
            <TextInput className="mb-4 mt-2" bind:value={currentCharacter.hfTTS.model} />

            <span class="text-textcolor">Language</span>
            <TextInput className="mb-4 mt-2" bind:value={currentCharacter.hfTTS.language} placeholder="en" />
            <span class="text-sm mb-2 text-textcolor2">{ttsTextLine(currentCharacter.hfTTS.language)}</span>
        {:else if currentCharacter.ttsMode === "vits"}
            {#if currentCharacter.vits}
                <span class="text-textcolor">{currentCharacter.vits.name ?? "Unnamed VitsModel"}</span>
            {:else}
                <span class="text-textcolor">No Model</span>
            {/if}
            <Button
                onclick={async () => {
                    // The character this was opened for, whatever is selected once the model is registered.
                    const chaId = currentCharacter.chaId;
                    const model = await registerOnnxModel();
                    const target = characterList().find((entry) => entry?.chaId === chaId);
                    if (model && target?.type === "character") {
                        target.vits = model;
                    }
                }}>{language.selectModel}</Button
            >
        {:else if currentCharacter.ttsMode === "gptsovits"}
            <span class="text-textcolor">Volume</span>
            <SliderInput
                min={0.0}
                max={1.0}
                step={0.01}
                fixed={2}
                bind:value={currentCharacter.gptSoVitsConfig.volume}
            />
            <span class="text-textcolor">URL</span>
            <TextInput className="mb-4 mt-2" bind:value={currentCharacter.gptSoVitsConfig.url} />

            <span class="text-textcolor">Use Auto Path</span>
            <Check bind:check={currentCharacter.gptSoVitsConfig.use_auto_path} />

            {#if !currentCharacter.gptSoVitsConfig.use_auto_path}
                <span class="text-textcolor"
                    >Reference Audio Path (e.g. C:/Users/user/Downloads/GPT-SoVITS-v2-240821)</span
                >
                <TextInput className="mb-4 mt-2" bind:value={currentCharacter.gptSoVitsConfig.ref_audio_path} />
            {/if}

            <span class="text-textcolor">Use Long Audio</span>
            <Check bind:check={currentCharacter.gptSoVitsConfig.use_long_audio} />

            <span class="text-textcolor">Reference Audio Data (3~10s audio file)</span>
            <Button
                onclick={async () => {
                    // The character this was opened for, whatever is selected once the audio is saved.
                    const chaId = currentCharacter.chaId;
                    const audio = await selectSingleFile(["wav", "ogg", "aac", "mp3"]);
                    if (!audio) {
                        return null;
                    }
                    const saveId = await saveAsset(audio.data);
                    const target = characterList().find((entry) => entry?.chaId === chaId);
                    if (target?.type !== "character") {
                        return null;
                    }
                    target.gptSoVitsConfig.ref_audio_data = {
                        fileName: audio.name,
                        assetId: saveId,
                    };
                }}
                className="h-10"
            >
                {#if currentCharacter.gptSoVitsConfig.ref_audio_data.assetId === "" || currentCharacter.gptSoVitsConfig.ref_audio_data.assetId === undefined}
                    {language.selectFile}
                {:else}
                    {currentCharacter.gptSoVitsConfig.ref_audio_data.fileName}
                {/if}
            </Button>
            <span class="text-textcolor">Text Language</span>
            <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.gptSoVitsConfig.text_lang}>
                <OptionInput value="auto">Multi-language Mixed</OptionInput>
                <OptionInput value="auto_yue">Multi-language Mixed (Cantonese)</OptionInput>
                <OptionInput value="en">English</OptionInput>
                <OptionInput value="zh">Chinese-English Mixed</OptionInput>
                <OptionInput value="ja">Japanese-English Mixed</OptionInput>
                <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
                <OptionInput value="ko">Korean-English Mixed</OptionInput>
                <OptionInput value="all_zh">Chinese</OptionInput>
                <OptionInput value="all_ja">Japanese</OptionInput>
                <OptionInput value="all_yue">Cantonese</OptionInput>
                <OptionInput value="all_ko">Korean</OptionInput>
            </SelectInput>

            {#if !currentCharacter.gptSoVitsConfig.use_long_audio}
                <span class="text-textcolor">Use Reference Audio Script</span>
                <Check bind:check={currentCharacter.gptSoVitsConfig.use_prompt} />
            {/if}

            {#if currentCharacter.gptSoVitsConfig.use_prompt && !currentCharacter.gptSoVitsConfig.use_long_audio}
                <span class="text-textcolor">Reference Audio Script</span>
                <TextAreaInput
                    popupEditorContext={currentCharacter.chaId}
                    className="mb-4 mt-2"
                    bind:value={currentCharacter.gptSoVitsConfig.prompt}
                />
            {/if}

            <span class="text-textcolor">Reference Audio Language</span>
            <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.gptSoVitsConfig.prompt_lang}>
                <OptionInput value="auto">Multi-language Mixed</OptionInput>
                <OptionInput value="auto_yue">Multi-language Mixed (Cantonese)</OptionInput>
                <OptionInput value="en">English</OptionInput>
                <OptionInput value="zh">Chinese-English Mixed</OptionInput>
                <OptionInput value="ja">Japanese-English Mixed</OptionInput>
                <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
                <OptionInput value="ko">Korean-English Mixed</OptionInput>
                <OptionInput value="all_zh">Chinese</OptionInput>
                <OptionInput value="all_ja">Japanese</OptionInput>
                <OptionInput value="all_yue">Cantonese</OptionInput>
                <OptionInput value="all_ko">Korean</OptionInput>
            </SelectInput>
            <span class="text-textcolor">Top P</span>
            <SliderInput
                min={0.0}
                max={1.0}
                step={0.05}
                fixed={2}
                bind:value={currentCharacter.gptSoVitsConfig.top_p}
            />

            <span class="text-textcolor">Temperature</span>
            <SliderInput
                min={0.0}
                max={1.0}
                step={0.05}
                fixed={2}
                bind:value={currentCharacter.gptSoVitsConfig.temperature}
            />

            <span class="text-textcolor">Speed</span>
            <SliderInput
                min={0.6}
                max={1.65}
                step={0.05}
                fixed={2}
                bind:value={currentCharacter.gptSoVitsConfig.speed}
            />

            <span class="text-textcolor">Top K</span>
            <SliderInput min={1} max={100} step={1} bind:value={currentCharacter.gptSoVitsConfig.top_k} />

            <span class="text-textcolor">Text Split Method</span>
            <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.gptSoVitsConfig.text_split_method}>
                <OptionInput value="cut0">Cut 0 (No splitting)</OptionInput>
                <OptionInput value="cut1">Cut 1 (Split every 4 sentences)</OptionInput>
                <OptionInput value="cut2">Cut 2 (Split every 50 characters)</OptionInput>
                <OptionInput value="cut3">Cut 3 (Split by Chinese periods)</OptionInput>
                <OptionInput value="cut4">Cut 4 (Split by English periods)</OptionInput>
                <OptionInput value="cut5">Cut 5 (Split by various punctuation marks)</OptionInput>
            </SelectInput>
        {:else if currentCharacter.ttsMode === "fishspeech"}
            {#await getFishSpeechModels()}
                <span class="text-textcolor">Loading...</span>
            {:then}
                <span class="text-textcolor">Model</span>
                <SelectInput className="mb-4 mt-2" bind:value={currentCharacter.fishSpeechConfig.model._id}>
                    <OptionInput value="">Not selected</OptionInput>
                    {#each fishSpeechModels as model}
                        <OptionInput value={model._id}>
                            <div class="flex items-center">
                                <span>{model.title}</span>
                                <span class="text-sm text-textcolor2">{model.description}</span>
                            </div>
                        </OptionInput>
                    {/each}
                </SelectInput>
            {:catch}
                <span class="text-textcolor">{language.modelFetchError}</span>
            {/await}

            <span class="text-textcolor">Chunk Length</span>
            <NumberInput className="mb-4 mt-2" bind:value={currentCharacter.fishSpeechConfig.chunk_length} />

            <span class="mt-2 text-textcolor">Normalize</span>
            <Check className="mb-4 mt-2" bind:check={currentCharacter.fishSpeechConfig.normalize} />
        {/if}
        {#if currentCharacter.ttsMode}
            <div class="flex items-center mt-2">
                <Check bind:check={currentCharacter.ttsReadOnlyQuoted} name={language.ttsReadOnlyQuoted} />
            </div>
        {/if}
    {:else if shownTab === 2}
        <h2 class="mb-2 text-2xl font-bold mt-2 risu-charconfig-title">{language.advancedSettings}</h2>
        <span class="text-textcolor mt-2">Bias <Help key="bias" /></span>
        <div class="w-full max-w-full border border-selected rounded-md p-2 mb-2 risu-panel">
            <table class="w-full max-w-full tabler mt-2">
                <tbody>
                    <tr>
                        <th class="font-medium w-1/2">Bias</th>
                        <th class="font-medium w-1/3">{language.value}</th>
                        <th>
                            <button
                                class="font-medium cursor-pointer hover:text-green-500"
                                onclick={() => {
                                    currentCharacter.bias.push(["", 0]);
                                }}><PlusIcon /></button
                            >
                        </th>
                    </tr>
                    {#if currentCharacter.bias.length === 0}
                        <tr>
                            <td colspan="3">{language.noBias}</td>
                        </tr>
                    {/if}
                    {#each biasRowKeys as rowKey (rowKey)}
                        <tr class="align-middle text-center">
                            <td class="font-medium truncate w-1/2">
                                <TextInput
                                    fullh
                                    fullwidth
                                    bind:value={() => biasOfRow(rowKey)?.[0], (value) => setBias(rowKey, 0, value)}
                                    placeholder="string"
                                />
                            </td>
                            <td class="font-medium truncate w-1/3">
                                <NumberInput
                                    fullh
                                    fullwidth
                                    bind:value={() => biasOfRow(rowKey)?.[1], (value) => setBias(rowKey, 1, value)}
                                    max={100}
                                    min={-100}
                                />
                            </td>
                            <td>
                                <button
                                    class="font-medium flex justify-center items-center w-full h-full cursor-pointer hover:text-green-500"
                                    onclick={() => {
                                        const index = biasRowKeys.indexOf(rowKey);
                                        if (index !== -1) currentCharacter.bias.splice(index, 1);
                                    }}><TrashIcon /></button
                                >
                            </td>
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>

        <span class="text-textcolor">{language.exampleMessage} <Help key="exampleMessage" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.exampleMessage}
        ></TextAreaInput>

        <span class="text-textcolor">{language.creatorNotes} <Help key="creatorQuotes" /></span>
        <MultiLangInput
            bind:value={currentCharacter.creatorNotes}
            popupEditorContext={currentCharacter.chaId}
            className="my-2"
            onInput={() => {
                currentCharacter.removedQuotes = false;
            }}
        ></MultiLangInput>

        <span class="text-textcolor">{language.systemPrompt} <Help key="systemPrompt" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.systemPrompt}
        ></TextAreaInput>

        <span class="text-textcolor">{language.replaceGlobalNote} <Help key="replaceGlobalNote" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.replaceGlobalNote}
        ></TextAreaInput>

        <span class="text-textcolor mt-2">{language.additionalText} <Help key="additionalText" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.additionalText}
        ></TextAreaInput>

        {#if settings.ui.showUnrecommended || currentCharacter.personality.length > 3}
            <span class="text-textcolor">{language.personality} <Help key="personality" unrecommended /></span>
            <TextAreaInput
                popupEditorContext={currentCharacter.chaId}
                margin="both"
                autocomplete="off"
                bind:value={currentCharacter.personality}
            ></TextAreaInput>
        {/if}
        {#if settings.ui.showUnrecommended || currentCharacter.scenario.length > 3}
            <span class="text-textcolor">{language.scenario} <Help key="scenario" unrecommended /></span>
            <TextAreaInput
                popupEditorContext={currentCharacter.chaId}
                margin="both"
                autocomplete="off"
                bind:value={currentCharacter.scenario}
            ></TextAreaInput>
        {/if}

        <span class="text-textcolor mt-2">{language.defaultVariables} <Help key="defaultVariables" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.defaultVariables}
        ></TextAreaInput>

        <span class="text-textcolor mt-2">{language.translatorNote} <Help key="translatorNote" /></span>
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={currentCharacter.translatorNote}
        ></TextAreaInput>

        <span class="text-textcolor mt-2"
            >{language.customPromptTemplateToggle} <Help key="customPromptTemplateToggle" /></span
        >
        <TextAreaInput
            popupEditorContext={currentCharacter.chaId}
            margin="both"
            autocomplete="off"
            bind:value={
                () =>
                    typeof currentCharacter.customModuleToggle === "string" ? currentCharacter.customModuleToggle : "",
                (value) => (currentCharacter.customModuleToggle = value)
            }
        ></TextAreaInput>

        <span class="text-textcolor">{language.creator}</span>
        <TextInput size="sm" autocomplete="off" bind:value={currentCharacter.additionalData.creator} />

        <span class="text-textcolor">{language.CharVersion}</span>
        <TextInput size="sm" bind:value={currentCharacter.additionalData.character_version} />

        <span class="text-textcolor">{language.nickname} <Help key="nickname" /></span>
        <TextInput size="sm" bind:value={currentCharacter.nickname} />

        <span class="text-textcolor">{language.depthPrompt}</span>
        <div class="flex justify-center items-center risu-field-row">
            <NumberInput size="sm" bind:value={currentCharacter.depth_prompt.depth} className="w-12" />
            <TextInput size="sm" bind:value={currentCharacter.depth_prompt.prompt} className="flex-1" />
        </div>

        <span class="text-textcolor mt-2">{language.altGreet}</span>
        <div class="w-full max-w-full border border-selected rounded-md p-2 risu-panel">
            <table class="contain w-full max-w-full tabler mt-2">
                <tbody>
                    <tr>
                        <th class="font-medium">{language.value}</th>
                        <th class="font-medium cursor-pointer w-8">
                            <button
                                class="hover:text-green-500"
                                onclick={() => {
                                    let alternateGreetings = currentCharacter.alternateGreetings;
                                    alternateGreetings.push("");
                                    currentCharacter.alternateGreetings = alternateGreetings;
                                }}
                            >
                                <PlusIcon />
                            </button>
                        </th>
                    </tr>
                    {#if currentCharacter.alternateGreetings.length === 0}
                        <tr>
                            <td colspan="3">{language.noData}</td>
                        </tr>
                    {/if}
                    {#each greetingRowKeys as rowKey, i (rowKey)}
                        <tr>
                            <td class="font-medium truncate">
                                <TextAreaInput
                                    popupEditorContext={`${currentCharacter.chaId}\u0000${rowKey}`}
                                    bind:value={
                                        () => currentCharacter.alternateGreetings[greetingRowKeys.indexOf(rowKey)],
                                        (value) => setAlternateGreeting(rowKey, value)
                                    }
                                    placeholder="..."
                                    fullwidth
                                />
                            </td>
                            <th class="font-medium cursor-pointer w-8">
                                <div class="flex flex-col items-center">
                                    <button
                                        class="hover:text-blue-500 p-1"
                                        onclick={() => moveAlternateGreeting(rowKey, -1)}
                                        disabled={i === 0}
                                    >
                                        <ArrowUp size={16} />
                                    </button>
                                    <button
                                        class="hover:text-blue-500 p-1"
                                        onclick={() => moveAlternateGreeting(rowKey, 1)}
                                        disabled={i === greetingRowKeys.length - 1}
                                    >
                                        <ArrowDown size={16} />
                                    </button>
                                    <button
                                        class="hover:text-red-500 p-1"
                                        onclick={() => removeAlternateGreeting(rowKey)}
                                    >
                                        <TrashIcon size={16} />
                                    </button>
                                </div>
                            </th>
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={currentCharacter.lowLevelAccess} name={language.lowLevelAccess} />
            <span> <Help key="lowLevelAccess" name={language.lowLevelAccess} /></span>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={currentCharacter.hideChatIcon} name={language.hideChatIcon} />
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={currentCharacter.utilityBot} name={language.utilityBot} />
            <span> <Help key="utilityBot" name={language.utilityBot} /></span>
        </div>

        <div class="flex items-center mt-4">
            <Check bind:check={currentCharacter.escapeOutput} name={language.escapeOutput} />
        </div>

        {#if chatMemoryAlgorithm(currentChat) === STRUCTURED_MEMORY_ALGORITHM}
            <Button
                onclick={() => {
                    $hypaV3ModalOpen = true;
                }}
                className="mt-4"
            >
                {language.structuredMemory.panel.title}
            </Button>
        {:else if chatMemoryAlgorithm(currentChat) === "hypaMemoryV3"}
            <Button
                onclick={() => {
                    $hypaV3ModalOpen = true;
                }}
                className="mt-4"
            >
                {language.hypaMemoryV3Modal}
            </Button>
        {/if}

        <Button onclick={applyModule} className="mt-4">
            {language.applyModule}
        </Button>

        <Button
            onclick={() => {
                try {
                    addModule(convertCharacterToModule(currentCharacter));
                } catch (error) {
                    alertError(error instanceof Error ? error : String(error));
                    return;
                }
                alertNormal(language.successfullyConverted);
            }}
            className="mt-4"
        >
            {language.convertToModule}
        </Button>
    {/if}
{/if}

{#if mergeSourceId !== null}
    <CharacterVersionMergeDialog
        sourceChaId={mergeSourceId}
        close={() => {
            mergeSourceId = null;
        }}
    />
{/if}

<style>
    .tabler {
        table-layout: fixed;
    }

    .tabler td {
        overflow: hidden;
        text-overflow: ellipsis;
    }
</style>
