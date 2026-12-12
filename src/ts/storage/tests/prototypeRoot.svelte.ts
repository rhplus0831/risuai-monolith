// The projection binding tests install candidate accessors on a raw object before assigning it
// to `db`, so reads and writes reach those accessors through Svelte's proxy.
export const prototypeRoot = $state({ db: {} as any });
