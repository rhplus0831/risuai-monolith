import { expect, it } from "vitest";
import { decideRecordRecovery } from "../recoveryDecisions";
import type { RecordLayerValues } from "../draftJournal";

it("recognizes a sent update with reordered keys before replaying newer intent on its revision", () => {
    const sent: RecordLayerValues["sent"] = {
        op: "update",
        baseRevision: "base",
        text: '{"a":1,"b":2}',
        dispatched: true,
        inDoubt: true,
    };
    const server = { revision: "advanced", text: '{"b":2,"a":1}' };
    const layers = { sent: { version: 1, value: sent } };
    expect(decideRecordRecovery(layers, server)).toEqual({ action: "satisfied" });

    const latest: RecordLayerValues["latest"] = { op: "update", baseRevision: server.revision, text: '{"a":3,"b":2}' };
    expect(decideRecordRecovery({ ...layers, latest: { version: 2, value: latest } }, server)).toEqual({
        action: "replay",
        text: latest.text,
    });
});
