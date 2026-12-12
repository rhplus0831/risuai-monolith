/** A successful Lua return cancels any host calls the script left running. */
export class LuaRunEndedError extends DOMException {
    constructor() {
        super("The Lua run has ended", "AbortError");
    }
}
