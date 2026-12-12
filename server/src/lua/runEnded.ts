/** A Lua return or recoverable dispatch error cancels the handler's unfinished host calls. */
export class LuaRunEndedError extends DOMException {
    constructor() {
        super("The Lua run has ended", "AbortError");
    }
}
