import type { DraftJournal, JournalRemoval, JournalWrite } from "../draftJournal";

/** Submit a mutation batch without conflict drafts and return its per-entry outcomes. */
export async function writeEntries(journal: DraftJournal, items: JournalWrite[], removals: JournalRemoval[] = []) {
    return (await journal.write(items, removals, [])).writes;
}
