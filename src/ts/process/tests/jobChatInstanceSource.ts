import { vi } from "vitest";
import type { JobChatInstanceSource } from "../../plugins/jobChatInstances";

/** Observe the job creator's side of the sandbox boundary across create, follow and replay. */
export async function installJobChatInstanceSource() {
    const jobs = new Set<string>();
    const bind = vi.fn((id: string) => {
        jobs.add(id);
        return true;
    });
    const ensure = vi.fn<JobChatInstanceSource["ensure"]>(() => ({ bind }));
    const wanted = vi.fn(() => true);
    const { provideJobChatInstances } = await import("../../plugins/jobChatInstances");
    provideJobChatInstances({ wanted, ensure, release: (id) => jobs.delete(id) });
    return { jobs, bind, ensure, wanted };
}
