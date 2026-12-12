import { expect } from "vitest";
import { llmSecretSiblings, secretSpec } from "../../../shared/llmSecrets.ts";
import type { ResourceBatchOp } from "../../../shared/resources.ts";
import { SECTION_FIELDS, type SectionKind } from "../../../shared/sections.ts";

type SettingsSection = Exclude<SectionKind, "llmSecrets">;
type Result = { status: number; body: unknown };
type SettingsClient = {
    single(section: SettingsSection): Promise<{ data: Record<string, unknown>; revision: string }>;
    batch(body: { ops: ResourceBatchOp[] }): Promise<Result>;
    api(path: string, init: RequestInit): Promise<Result>;
};

/** Write readable settings in one batch, then each credential with the latest secrets revision. */
export function settingsWriter(
    { single, batch, api }: SettingsClient,
    sections: Readonly<Record<string, SettingsSection>>,
) {
    return async function patchSettings(fields: Record<string, unknown>) {
        const bySection = new Map<SettingsSection, Record<string, unknown>>();
        for (const [key, value] of Object.entries(fields)) {
            const section = sections[key];
            expect(section, `the setting ${key} has a known section`).toBeDefined();
            bySection.set(section, { ...(bySection.get(section) ?? {}), [key]: value });
        }
        const spec = secretSpec("secrets");
        const credentials: [string, unknown][] = [];
        const ops: ResourceBatchOp[] = [];
        for (const [section, patch] of bySection) {
            const current = await single(section);
            let data = { ...current.data, ...patch };
            if (section === "secrets") {
                for (const [field, value] of Object.entries(patch)) {
                    const leaf = spec.nested[field];
                    if (spec.flat.includes(field)) credentials.push([field, value]);
                    else if (leaf && value && typeof value === "object" && leaf in value) {
                        credentials.push([`${field}/${leaf}`, (value as Record<string, unknown>)[leaf]]);
                    }
                }
                data = llmSecretSiblings(data, SECTION_FIELDS.secrets, "secrets");
            }
            ops.push({ kind: section, id: "main", baseRevision: current.revision, data });
        }
        const res = await batch({ ops });
        expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
        for (const [secretPath, value] of credentials) {
            const current = await single("secrets");
            const put = await api(`/api/secrets/${secretPath}`, {
                method: "PUT",
                body: JSON.stringify({ value, baseRevision: current.revision }),
            });
            expect(put.status, `${secretPath}: ${JSON.stringify(put.body).slice(0, 300)}`).toBe(200);
        }
    };
}

/** Bind chat `k` to the same preset and persona IDs the job will send. */
export function boundChatBatch(seed: {
    chaId: string;
    character: Record<string, unknown>;
    binding: { presetId: string; modelPresetId: string; personaId: string };
    messages: Record<string, unknown>[];
    chat?: Record<string, unknown>;
}) {
    return {
        ops: [{ kind: "characters", id: seed.chaId, baseRevision: null, data: seed.character }],
        chats: [
            {
                characterId: seed.chaId,
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: "k",
                            name: "K",
                            fmIndex: -1,
                            modelPresetId: seed.binding.modelPresetId,
                            promptPresetId: seed.binding.presetId,
                            bindedPersona: seed.binding.personaId,
                            message: seed.messages,
                            ...seed.chat,
                        },
                    },
                ],
            },
        ],
    };
}
