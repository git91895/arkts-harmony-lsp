import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { compilerAvailable, usingBundledCompiler } from "../dist/arkts-compiler.js";
import { requestCompilerDiagnostics, stopCompilerWorker } from "../dist/compiler-client.js";

if (!compilerAvailable()) {
    console.log("SKIP: no official ohos-typescript compiler available (neither the SDK nor the bundled npm package).");
    if (process.env.REQUIRE_COMPILER === "1") {
        console.error("REQUIRE_COMPILER=1 was set, so a missing compiler is a failure.");
        process.exit(1);
    }
    process.exit(0);
}
const bundled = usingBundledCompiler();
const require = createRequire(import.meta.url);
assert.equal(
    Object.keys(require.cache).filter((key) => /(?:ohos-typescript|typescript[\\/]lib[\\/]typescript\.js)/u.test(key)).length,
    0,
    "compilerAvailable() must not load TypeScript in the server thread",
);

const root = mkdtempSync(join(tmpdir(), "arkts-compiler-"));
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(pages, { recursive: true });
const file = join(pages, "Index.ets");
const text = `@Entry
@Component
struct Index {
  build() {
    Column() {
      Text(this.title)
    }
  }
}

function helper(): void {
  var value = 1;
}
`;
writeFileSync(file, text);

let projectSequence = 0;
async function lint(version, source, options = {}) {
    projectSequence += 1;
    const directory = join(root, `${version}-${projectSequence}`);
    const pageDirectory = join(directory, "entry/src/main/ets/pages");
    mkdirSync(pageDirectory, { recursive: true });
    writeFileSync(join(directory, "build-profile.json5"), JSON.stringify({
        app: { products: [{ name: "default", compatibleSdkVersion: "4.1.0(11)", arkTSVersion: version }] },
        modules: [],
    }));
    const path = join(pageDirectory, "Call.ets");
    writeFileSync(path, source);
    const document = TextDocument.create("file://" + path, "arkts", 1, source);
    return requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text: source }], ...options });
}

async function diagnose(name, source, options = {}) {
    const directory = join(root, name);
    const pageDirectory = join(directory, "entry/src/main/ets/pages");
    mkdirSync(pageDirectory, { recursive: true });
    const path = join(pageDirectory, "Check.ets");
    writeFileSync(path, source);
    const document = TextDocument.create("file://" + path, "arkts", 1, source);
    return requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text: source }], ...options });
}

try {
    const document = TextDocument.create("file://" + file, "arkts", 1, text);
    const diagnostics = await requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text }] });
    assert.ok(
        diagnostics.some((item) => item.message.includes("arkts-no-var")),
        `expected the official ArkTS linter diagnostic, got ${JSON.stringify(diagnostics.map((item) => item.message))}`,
    );
    if (!bundled) {
        assert.ok(diagnostics.some((item) => item.code === "2339"), "expected the SDK TypeScript property error");
    }

    // A timed-out worker must be recycled; the next request must not stay wedged.
    const timedOut = await requestCompilerDiagnostics(document, { timeoutMs: 1, openDocuments: [{ uri: document.uri, text }] });
    assert.deepEqual(timedOut, []);
    const recovered = await requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text }] });
    assert.ok(
        recovered.some((item) => item.message.includes("arkts-no-var")),
        "worker did not recover after a timeout",
    );

    // A timeout must not discard requests that are queued behind the stuck one.
    const timedOutFirst = requestCompilerDiagnostics(document, { timeoutMs: 1, openDocuments: [{ uri: document.uri, text }] });
    const queuedSecond = requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text }] });
    const [firstResult, secondResult] = await Promise.all([timedOutFirst, queuedSecond]);
    assert.deepEqual(firstResult, []);
    assert.ok(
        secondResult.some((item) => item.message.includes("arkts-no-var")),
        "a queued request was lost when the active request timed out",
    );

    // The project's arkTSVersion selects the official 1.0/1.1 linter, exactly as
    // DevEco does. Both the SDK compiler and the bundled compiler follow it.
    const call = "function f(): void {}\nf.call(null);\n";
    const old = await lint("1.0", call);
    assert.ok(old.some((item) => item.message.includes("arkts-no-func-apply-bind-call")), "ArkTS 1.0 rules were not selected");
    const current = await lint("1.1", call);
    assert.ok(current.some((item) => item.message.includes("arkts-no-func-apply-call")), "ArkTS 1.1 rules were not selected");
    assert.ok(!current.some((item) => item.message.includes("arkts-no-func-apply-bind-call")), "ArkTS 1.0 rule leaked into 1.1");

    const anySource = "let typed: any;\nlet untyped;\n";
    const defaultAny = await diagnose("any-default", anySource);
    const defaultAnyRules = defaultAny.filter((item) => item.message.includes("arkts-no-any-unknown"));
    assert.equal(defaultAnyRules.length, 1, "explicit any must be reported, implicit any must stay hidden by default");
    const allAny = await diagnose("any-all", anySource, { reportImplicitAny: true });
    assert.equal(
        allAny.filter((item) => item.message.includes("arkts-no-any-unknown")).length,
        2,
        "reportImplicitAny did not enable implicit any",
    );
    for (const version of ["1.0", "1.1"]) {
        const defaultRules = await lint(version, anySource);
        assert.equal(
            defaultRules.filter((item) => item.message.includes("arkts-no-any-unknown")).length,
            1,
            `ArkTS ${version}: explicit any must be reported and implicit any must stay hidden by default`,
        );
        const allRules = await lint(version, anySource, { reportImplicitAny: true });
        assert.equal(
            allRules.filter((item) => item.message.includes("arkts-no-any-unknown")).length,
            2,
            `ArkTS ${version}: reportImplicitAny did not enable implicit any`,
        );
    }

    if (!bundled) {
        const typeError = "const value: number = 'x';\n";
        const withDefaultCodes = await diagnose("codes-default", typeError);
        assert.ok(withDefaultCodes.some((item) => item.code === "2322"), "default semantic diagnostics missing");
        const withFilteredCodes = await diagnose("codes-filtered", typeError, { ignoredCodes: [2322] });
        assert.ok(!withFilteredCodes.some((item) => item.code === "2322"), "ignoredCodes did not filter the semantic error");
    }

    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
        const project = join(root, "unreadable-project");
        const ets = join(project, "entry/src/main/ets");
        const pages = join(ets, "pages");
        mkdirSync(pages, { recursive: true });
        writeFileSync(join(project, "entry/oh-package.json5"), "{}");
        const source = "function f(): void {\n  var value = 1;\n}\n";
        const path = join(pages, "Index.ets");
        writeFileSync(path, source);
        const locked = join(ets, "locked");
        mkdirSync(locked);
        chmodSync(locked, 0o000);
        try {
            const document = TextDocument.create("file://" + path, "arkts", 1, source);
            const diagnostics = await requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text: source }] });
            assert.ok(
                diagnostics.some((item) => item.message.includes("arkts-no-var")),
                "an unreadable project subdirectory must not turn the whole compile into an empty result",
            );
        } finally {
            chmodSync(locked, 0o755);
        }
    }

    console.log(`compiler worker checks passed (${bundled ? "bundled ohos-typescript" : "local SDK compiler"})`);
} finally {
    stopCompilerWorker();
    rmSync(root, { recursive: true, force: true });
}
