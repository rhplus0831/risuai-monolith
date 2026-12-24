// @vitest-environment node
// Seeded sequences of user actions against the listening test server, each request judged by the written rules.
// Without a variable it runs the pinned seeds. DYNAMIC_SEED=4711 runs one seed, DYNAMIC_SEEDS=4000-4199 a range,
// DYNAMIC_CASE=<absolute path> a stored failure. DYNAMIC_TIER=2 lets a seed draw the second tier's actions too, which
// makes it another sequence. DYNAMIC_LAYOUT=shipped runs the same sequences with the `dynamic` card before the last
// message, where the app's Insert action puts it, and DYNAMIC_MESSAGES=1 also rewrites and deletes messages of the chat
// in between. DYNAMIC_CAP=0 leaves failures as long as they are, for a run that expects many. Failures
// and a summary named after the run go to DYNAMIC_OUT. Start it with
//   DYNAMIC_SEED=4711 pnpm --silent test:agent --force --no-rerun server/src/tests/promptRunner.dynamicSweep.test.ts
import path from "node:path";
import { afterAll, it } from "vitest";
// The generator comes first: fast-check keeps the timers it finds when it loads.
import { BOTH_TIERS, layoutOf, selectionOf, sequenceOf, withMessageEdits } from "./dynamicDevice/generator.ts";
import {
    buildArtifact,
    createSummary,
    currentCommit,
    describeFailure,
    outputDirectory,
    readCase,
    summaryName,
    writeJson,
} from "./dynamicDevice/artifact.ts";
import { executeWith, runCase } from "./dynamicDevice/shrink.ts";
import { runSequence } from "./dynamicDevice/driver.ts";
import { judge } from "./dynamicDevice/judge.ts";
import type { Sequence } from "./dynamicDevice/types.ts";

const selection = selectionOf(process.env);
const out = outputDirectory(process.env);
const execute = executeWith(runSequence, judge);
const summary = createSummary();
const { DYNAMIC_CAP } = process.env;
const options = DYNAMIC_CAP ? { cap: Number(DYNAMIC_CAP) } : undefined;
const tiers = process.env.DYNAMIC_TIER === "2" ? BOTH_TIERS : undefined;

const layout = layoutOf(process.env);
const seeded = (seed: number): Sequence => {
    const { world, actions } = sequenceOf(seed, tiers);
    const sequence = { world: layout === "front" ? world : { layout, ...world }, actions };
    return process.env.DYNAMIC_MESSAGES === "1" ? withMessageEdits(sequence, seed) : sequence;
};

async function check(seed: number, sequence: Sequence, name: string, options?: Parameters<typeof runCase>[2]) {
    const result = await runCase(sequence, execute, options);
    summary.add(result);
    if (!result.failure) return;
    const file = path.join(out, `${name}.json`);
    const artifact = buildArtifact(result.failure, { seed, commit: currentCommit(), file });
    writeJson(file, artifact);
    summary.fail(file);
    throw new Error(describeFailure(artifact));
}

if ("casePath" in selection) {
    // A stored case is already short, and it has to fail for a known defect too.
    it(`stored case ${path.basename(selection.casePath)}`, async () => {
        const { seed, sequence } = readCase(selection.casePath);
        await check(seed, sequence, `rerun-${path.basename(selection.casePath, ".json")}`, { known: [], cap: 0 });
    });
} else {
    it.each(selection.seeds)("seed %i", (seed) => check(seed, seeded(seed), `seed-${seed}`, options));
}

afterAll(() => writeJson(path.join(out, summaryName(process.env)), summary.result()));
