<script lang="ts">
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { getStorageController } from "./storageContext";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { scanDataHealth, repairDataHealth } from "src/ts/storage/dataHealthClient";
    import { flushResources } from "src/ts/storage/resourceSync.svelte";
    import type { DataHealthRepairAction, DataHealthReport } from "../../../../../shared/dataHealth.ts";

    const controller = getStorageController();
    let busy = $state(false);
    const disabled = $derived(busy || controller.busy || controller.running);
    let report = $state<DataHealthReport | null>(null);
    let selected = $state<DataHealthRepairAction[]>([]);
    let snapshotId = $state<string | null>(null);
    const copy = $derived(language.storagePage.health);

    async function scan() {
        busy = true;
        try {
            report = await scanDataHealth();
            selected = [];
        } catch (error) {
            alertError(String(error));
        } finally {
            busy = false;
        }
    }

    async function repair() {
        if (!report || !selected.length) return;
        const epoch = report.epoch;
        const actions = [...selected];
        busy = true;
        try {
            if (!(await alertConfirm(copy.confirm))) return;
            await flushResources();
            const result = await repairDataHealth({ actions }, epoch);
            snapshotId = result.snapshotId;
            report = result.report;
            selected = [];
            if (result.rescanError) {
                alertError(
                    copy.rescanFailed.replace(/\{(id|error)\}/g, (_, key: string) =>
                        key === "id" ? result.snapshotId : result.rescanError!,
                    ),
                );
            }
        } catch (error) {
            alertError(String(error));
        } finally {
            busy = false;
        }
    }
</script>

<div class="mt-2 flex min-w-0 flex-col gap-3 text-sm text-textcolor" aria-busy={busy}>
    <p class="text-textcolor2">{copy.description}</p>
    <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" {disabled} onclick={scan}>{busy ? copy.working : copy.scan}</Button>
        {#if report}
            <span class="rounded-md border border-darkborderc px-2 py-1" role="status">
                {report.integrity === "ok" ? copy.integrityOk : copy.integrityError}
            </span>
        {/if}
    </div>
    {#if report}
        {#if report.totalFindings === 0}
            <p role="status">{copy.healthy}</p>
        {/if}
        <ul class="flex flex-col gap-2">
            {#each report.categories as category (category.code)}
                <li class="rounded-md border border-darkborderc bg-darkbg p-3">
                    <div class="flex flex-wrap items-center gap-2">
                        {#if category.repairAction}
                            <input
                                type="checkbox"
                                aria-label={copy.categories[category.code]}
                                {disabled}
                                checked={selected.includes(category.repairAction)}
                                onchange={(event) => {
                                    const action = category.repairAction!;
                                    selected = event.currentTarget.checked
                                        ? [...new Set([...selected, action])]
                                        : selected.filter((value) => value !== action);
                                }}
                            />
                        {/if}
                        <span>{copy.categories[category.code]}</span>
                        <span class="text-textcolor2">{copy[category.severity]} · {category.count}</span>
                        {#if !category.repairAction}<span class="text-xs text-textcolor2">{copy.manual}</span>{/if}
                    </div>
                    <details class="mt-2">
                        <summary class="cursor-pointer text-textcolor2">{copy.samples}</summary>
                        <ul class="mt-2 flex flex-col gap-1 text-xs">
                            {#each report.findings
                                .filter((finding) => finding.code === category.code)
                                .slice(0, 10) as finding}
                                <li class="wrap-anywhere">
                                    {finding.kind} / {finding.id}{finding.characterId
                                        ? ` / ${finding.characterId}`
                                        : ""}: {finding.detail}
                                </li>
                            {/each}
                        </ul>
                    </details>
                </li>
            {/each}
        </ul>
        {#if report.truncated}<p class="text-xs text-textcolor2">{copy.truncated}</p>{/if}
        <Button size="sm" disabled={disabled || selected.length === 0} onclick={repair}>{copy.repair}</Button>
    {/if}
    {#if snapshotId}<p class="wrap-anywhere" role="status">{copy.snapshotCreated.replace("{id}", snapshotId)}</p>{/if}
</div>
