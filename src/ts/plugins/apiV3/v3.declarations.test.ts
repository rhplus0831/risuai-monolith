import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { colorSchemeList } from "src/ts/gui/colorscheme";
import type { RisuPlugin } from "../plugins.svelte";
import { SandboxHost } from "./factory";
import { createPluginInstanceRecord, makeRisuaiAPIV3 } from "./v3.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async () => ""),
    risuChatParser: (text: string) => text,
}));
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({ hasPermissionGrant: () => true }),
);

const declarationPath = resolve("src/ts/plugins/apiV3/risuai.d.ts");
const probePath = resolve("summaries-type-probe.ts");
const options: ts.CompilerOptions = { lib: ["lib.es5.d.ts"], strictNullChecks: true, types: [] };
const host = ts.createCompilerHost(options);
const readFile = host.readFile.bind(host);
host.readFile = (path) =>
    path === probePath
        ? `declare const api: RisuaiPluginAPI;
           async function readPreview() {
               const db = await api.getDatabase(["characters"], { chats: "summaries" });
               return db!.characters![0].chatSummaries[0];
           }`
        : readFile(path);
const program = ts.createProgram([declarationPath, probePath], options, host);
const declaration = program.getSourceFile(declarationPath)!;
const checker = program.getTypeChecker();

function declaredInterface(name: string) {
    const node = declaration.statements.find((node) => ts.isInterfaceDeclaration(node) && node.name.text === name);
    expect(node, `risuai.d.ts declares ${name}`).toBeDefined();
    return checker.getTypeAtLocation(node!);
}

const memberType = (member: ts.Symbol) => checker.getTypeOfSymbolAtLocation(member, declaration);
const isMethod = (member: ts.Symbol) => memberType(member).getCallSignatures().length > 0;

function expectMethods(type: ts.Type, names: string[], label: string) {
    const members = type.getProperties();
    expect
        .soft(
            members
                .filter(isMethod)
                .map((member) => member.name)
                .sort(),
            `${label} methods`,
        )
        .toEqual(names.sort());
}

function guestHelpers(iframe: HTMLIFrameElement, api: ReturnType<typeof makeRisuaiAPIV3>) {
    const host = new SandboxHost(api);
    host.run(iframe, "");
    const script = new DOMParser().parseFromString(iframe.srcdoc, "text/html").querySelector("script")!;
    host.terminate();
    const guest = ts.createSourceFile("guest.js", script.textContent!, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const helpers: string[] = [];
    // The proxy cache uses dynamic keys for host properties and aliases. Literal keys are guest helpers.
    function visit(node: ts.Node) {
        if (ts.isCallExpression(node) && node.expression.getText(guest) === "propertyCache.set") {
            const [key] = node.arguments;
            if (key && ts.isStringLiteral(key)) helpers.push(key.text);
        }
        ts.forEachChild(node, visit);
    }
    visit(guest);
    return helpers;
}

function remoteMethods(instance: object) {
    expect(instance).toHaveProperty("__classType", "REMOTE_REQUIRED");
    const names = new Set<string>();
    // CALL_INSTANCE stops before the built-in prototypes and excludes constructor.
    // The marker above and the guest proxy's release() belong to the reference protocol.
    for (let owner = instance; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner)) {
        for (const key of Object.getOwnPropertyNames(owner)) {
            if (key !== "constructor" && typeof Reflect.get(instance, key) === "function") names.add(key);
        }
    }
    return [...names];
}

describe("plugin v3 declarations", () => {
    const plugin: RisuPlugin = {
        name: "declaration-probe",
        version: "3.0",
        script: "",
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
    };
    let iframe: HTMLIFrameElement;
    let instance: ReturnType<typeof createPluginInstanceRecord>;
    let api: ReturnType<typeof makeRisuaiAPIV3>;

    beforeEach(() => {
        iframe = document.createElement("iframe");
        instance = createPluginInstanceRecord();
        api = makeRisuaiAPIV3(iframe, plugin, plugin, instance);
    });

    afterEach(async () => {
        for (const cleanup of instance.unloadCallbacks.splice(0)) await cleanup();
    });

    it("infers an optional string preview from the getDatabase summaries overload", () => {
        const probe = program.getSourceFile(probePath)!;
        expect(program.getSemanticDiagnostics(probe)).toEqual([]);
        const readPreview = probe.statements.find(ts.isFunctionDeclaration)!;
        const signature = checker.getSignatureFromDeclaration(readPreview)!;
        const summary = checker.getAwaitedType(checker.getReturnTypeOfSignature(signature));
        const preview = summary?.getProperty("lastMessagePreview");
        expect(preview, "the summaries overload exposes lastMessagePreview").toBeDefined();
        expect(preview!.flags & ts.SymbolFlags.Optional).toBe(ts.SymbolFlags.Optional);
        expect(checker.typeToString(memberType(preview!))).toBe("string | undefined");
    });

    it("documents every color scheme the host accepts", () => {
        const method = declaredInterface("RisuaiPluginAPI").getProperty("changeColorScheme")!;
        const docs = ts.displayPartsToString(method.getDocumentationComment(checker));
        expect(docs.match(/[\w-]+/g)).toEqual(expect.arrayContaining([...colorSchemeList, "custom"]));
    });

    it("matches the guest root methods and initialized properties", () => {
        const aliases = api._getAliases();
        // The two startup RPCs and the flat storage alias targets are bridge implementation details.
        const internal = new Set([
            "_getPropertiesForInitialization",
            "_getAliases",
            ...Object.values(aliases).flatMap((methods) => Object.values(methods)),
        ]);
        const exported = Object.keys(api).filter(
            (key) => !internal.has(key) && typeof Reflect.get(api, key) === "function",
        );
        const root = declaredInterface("RisuaiPluginAPI");
        expectMethods(root, [...exported, ...guestHelpers(iframe, api)], "RisuaiPluginAPI");
        expect(
            root
                .getProperties()
                .filter((member) => !isMethod(member))
                .map((member) => member.name)
                .sort(),
        ).toEqual([...api._getPropertiesForInitialization().list, ...Object.keys(aliases)].sort());
    });

    it("matches the storage alias methods and their callable host targets", () => {
        const root = declaredInterface("RisuaiPluginAPI");
        for (const [name, methods] of Object.entries(api._getAliases())) {
            for (const [method, target] of Object.entries(methods)) {
                expect(
                    Object.hasOwn(api, target) && typeof Reflect.get(api, target) === "function",
                    `${name}.${method} target`,
                ).toBe(true);
            }
            const member = root.getProperty(name);
            expect(member, `RisuaiPluginAPI.${name}`).toBeDefined();
            expectMethods(memberType(member!), Object.keys(methods), name);
        }
    });

    it("matches the remote storage, DOM and mutation wrapper methods", async () => {
        const root = (await api.getRootDocument())!;
        const element = root.createElement("div");
        const body = root.querySelector("body")!;
        type Mutations = Parameters<Parameters<typeof api.createMutationObserver>[0]>[0];
        let observer!: ReturnType<typeof api.createMutationObserver>;
        const mutations = new Promise<Mutations>((resolve) => {
            observer = api.createMutationObserver(resolve);
        });
        body.appendChild(element);
        try {
            observer.observe(element, { childList: true });
            element.appendChild(root.createElement("span"));
            const records = await mutations;
            const wrappers = {
                SafeDocument: root,
                SafeElement: element,
                SafeClassArray: records,
                SafeMutationRecord: records.at(0),
                SafeMutationObserver: observer,
                SafeLocalPluginStorage: api.getLocalPluginStorage(),
            };
            for (const [name, wrapper] of Object.entries(wrappers)) {
                expectMethods(declaredInterface(name), remoteMethods(wrapper), name);
            }
        } finally {
            observer.disconnect();
            element.remove();
        }
    });
});
