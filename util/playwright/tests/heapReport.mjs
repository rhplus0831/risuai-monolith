// The browser driver runs this in a separate process so snapshot analysis has its own heap.
// Count the synthetic card markers in retained lore strings and in serialized boot records.
// Only the counts cross the process boundary. A short label alone is not a retained payload.
import { heapReport, loadSnapshot, retainers } from "../../heap/snapshot.mjs";

const [file, ...markers] = process.argv.slice(2);
const snapshot = loadSnapshot(file);
const report = heapReport(snapshot);
const characterTexts = markers.map(() => 0);
if (markers.length) {
    const { reachable } = retainers(snapshot);
    for (let n = 0; n < snapshot.count; n++) {
        if (snapshot.type(n) !== "string" || snapshot.size(n) < 1024 || !reachable(n)) continue;
        const text = snapshot.name(n);
        for (const [index, marker] of markers.entries()) {
            if (text.includes(marker)) characterTexts[index]++;
        }
    }
}
console.log(JSON.stringify({ ...report, characterTexts }));
