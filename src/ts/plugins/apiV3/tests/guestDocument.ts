/**
 * A script element as far as the sandbox srcdoc's own scripts use one. As in a browser, a change of the
 * nonce attribute reaches the property, and a change of the property leaves the attribute as it was.
 */
export class GuestScript {
    nonce = "";
    textContent = "";
    isConnected = false;
    #nonceAttribute: string | null = null;
    getAttribute(name: string) {
        return name === "nonce" ? this.#nonceAttribute : null;
    }
    setAttribute(name: string, value: string) {
        if (name === "nonce") this.#nonceAttribute = this.nonce = value;
    }
    removeAttribute(name: string) {
        if (name !== "nonce") return;
        this.#nonceAttribute = null;
        this.nonce = "";
    }
    remove() {
        this.isConnected = false;
    }
}

/** The srcdoc's scripts in document order, as the HTML parser cuts them. */
export function srcdocScripts(html: string): { nonce: string; code: string }[] {
    return [...html.matchAll(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/gi)].map(([, nonce, code]) => ({
        nonce,
        code,
    }));
}

/**
 * The iframe document for tests that evaluate the srcdoc's scripts over a fake window. An appended
 * script behaves as in a browser under the sandbox's CSP: it runs only with the srcdoc's nonce,
 * synchronously inside `appendChild` with `document.currentScript` set, and a parse or runtime error
 * goes to `errors` (the iframe's console) instead of the caller. `evaluate` runs code with the fake
 * window and the given document in scope.
 */
export function createGuestDocument(evaluate: (code: string, document: object) => void) {
    /** Every script that was ever attached, whether or not it still is. */
    const scripts: GuestScript[] = [];
    const errors: unknown[] = [];
    let policyNonce: string | undefined;
    const document = {
        currentScript: null as GuestScript | null,
        querySelector: () => null,
        querySelectorAll: (selector: string) =>
            selector === "script" ? scripts.filter((script) => script.isConnected) : [],
        createElement: () => new GuestScript(),
        body: {
            appendChild(script: GuestScript) {
                scripts.push(script);
                script.isConnected = true;
                if (script.nonce !== policyNonce) return script;
                try {
                    execute(script);
                } catch (error) {
                    errors.push(error);
                }
                return script;
            },
        },
    };
    function execute(script: GuestScript) {
        const previous = document.currentScript;
        document.currentScript = script;
        try {
            evaluate(script.textContent, document);
        } finally {
            document.currentScript = previous;
        }
    }
    /** Runs a script of the srcdoc itself. Its error reaches the test: nothing should break there. */
    const runParsed = ({ nonce, code }: { nonce: string; code: string }) => {
        policyNonce = nonce;
        const script = new GuestScript();
        script.setAttribute("nonce", nonce);
        script.textContent = code;
        script.isConnected = true;
        scripts.push(script);
        execute(script);
    };
    return { document, scripts, errors, runParsed };
}
