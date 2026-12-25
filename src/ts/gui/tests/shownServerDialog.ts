/** The shadow root of `askAboutServers` is closed to the page. A test that imports this file first keeps a way in. */
const roots: ShadowRoot[] = [];
const attachShadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    roots.push(root);
    return root;
};

export function shownServerDialog(): HTMLDialogElement | undefined {
    return roots.find((root) => root.isConnected)?.querySelector("dialog") ?? undefined;
}
