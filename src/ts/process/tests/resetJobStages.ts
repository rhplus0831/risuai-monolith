import { get } from "svelte/store";
import { dropJobStage, jobRetries, jobStages } from "../jobStages";

export function resetJobStages(): void {
    for (const id of get(jobStages).keys()) dropJobStage(id);
    for (const id of get(jobRetries).keys()) dropJobStage(id);
}
