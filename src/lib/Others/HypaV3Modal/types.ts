import type { SerializableSummary } from "../../../../shared/memory.ts";

/**
 * The HypaV3 modal's view state, shared by the modal and its children. A summary index here
 * (`summaryIndex`, `requestedSearchFromIndex`, `currentSummaryIndex`, `selectedSummaries`,
 * `collapsedSummaries`) is a position in
 * the modal's copy of `hypaV3Data.summaries`, valid only until the copy changes; a state that must
 * outlive an await keeps the summary itself (`BulkResummaryTarget`). The other indices count search
 * results, a summary's covered messages, or its tags.
 */

export interface SummaryItemState {
    originalRef: HTMLTextAreaElement;
    translationRef: HTMLTextAreaElement;
    rerolledTranslationRef: HTMLTextAreaElement;
    chatMemoRefs: HTMLButtonElement[];
    hasPreview: () => boolean;
}

/** A rerolled text until it is applied or cancelled. The modal holds it, as its row can be hidden or rebuilt. */
export interface RerollPreview {
    status: "pending" | "failed" | "ready";
    text: string;
    request: AbortController;
    /** The covered messages it was asked for: those the chat still held. */
    chatMemos: (string | null)[];
    translating?: boolean;
    translation?: string;
    /** The editor draft of the text, once it was edited. */
    draftId?: number;
}

export interface ExpandedMessageState {
    summaryIndex: number;
    selectedChatMemo: string | null;
    isTranslating: boolean;
    translation: string | null;
    translationRef: HTMLTextAreaElement;
}

export interface SearchState {
    ref: HTMLInputElement;
    query: string;
    results: SearchResult[];
    currentResultIndex: number;
    requestedSearchFromIndex: number;
    isNavigating: boolean;
}

export type SearchResult = SummarySearchResult | ChatMemoSearchResult;

export interface SummarySearchResult {
    type: "summary";
    summaryIndex: number;
    start: number;
    end: number;
}

export interface ChatMemoSearchResult {
    type: "chatmemo";
    summaryIndex: number;
    memoIndex: number;
}

/** A summary a bulk resummary merges, as last resolved in the modal's copy. */
export interface BulkResummaryTarget {
    index: number;
    /** The copy's object (gone from it once the copy is replaced). */
    summary: SerializableSummary;
    /** Its text as the last request sent it. */
    text: string;
    /** Its identity (`summaryKey`), and whether no other summary had it at the selection. */
    key: string;
    unique: boolean;
}

export interface BulkResummaryState {
    isProcessing: boolean;
    result: string | null;
    /** The chat the selection was made in (`chatStatusKey`). */
    chatKey: string | null;
    /** In index order. Resolved again in the current copy before every use (`resolveBulkTargets`). */
    targets: BulkResummaryTarget[];
    mergedChatMemos: (string | null)[];
    isTranslating: boolean;
    translation: string | null;
}

// Category Management Types
export interface Category {
    id: string;
    name: string;
}

export interface CategoryManagerState {
    isOpen: boolean;
    editingCategory: Category | null;
    selectedCategoryFilter: string;
}

// Tag Management Types
export interface TagManagerState {
    isOpen: boolean;
    currentSummaryIndex: number;
    editingTag: string;
    editingTagIndex: number;
}

// Bulk Edit Types
export interface BulkEditState {
    isEnabled: boolean;
    selectedSummaries: Set<number>;
    selectedCategory: string;
    bulkSelectInput: string;
}

// Filter States
export interface FilterState {
    showImportantOnly: boolean;
    selectedCategoryFilter: string;
}

// UI States
export interface UIState {
    collapsedSummaries: Set<number>;
    dropdownOpen: boolean;
}
