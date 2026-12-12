import { expect } from "../fixtures";
import { cleanupCharacter, type Session } from "../multiClient";

/** Run in order because character deletes share the order revision. Report every failure
 * without throwing over the test or setup error already leaving its try block. */
export async function cleanupFixture(...steps: (() => void | Promise<void>)[]) {
    const failures: unknown[] = [];
    for (const step of steps) {
        try {
            await step();
        } catch (error) {
            failures.push(error);
        }
    }
    expect.soft(failures, "Fixture cleanup failed").toEqual([]);
}

/** An interrupted seed can have committed even though the client never saw its answer. */
export async function cleanupSeedCharacter(client: Session, chaId: string, seeded: boolean) {
    if (!seeded) {
        const character = await client.api(`/api/resources/characters/${chaId}`);
        if (character.status === 404) return;
        expect(character.status, JSON.stringify(character.body)).toBe(200);
    }
    await cleanupCharacter(client, chaId);
}
