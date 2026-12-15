import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveOhpmFile } from "./harmony-project.js";
import { normalizeSdkRoot, sdkRootCandidates } from "./sdk-resolver.js";
import { arkTSVersion, compatibleSdkVersion, compatibleSdkVersionStage } from "./project-config.js";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";

// Runs the real DevEco toolchain: the SDK ships `ohos-typescript` (Huawei's
// TypeScript fork) plus `ets-loader`, and the fork exposes the ArkTS linter that
// DevEco Studio itself uses. Calling it gives every official rule with the
// official message, position, and severity instead of a hand written subset.
//
// When the SDK or the compiler is missing, callers fall back to the tree-sitter
// based checks.

const IGNORED_CODES = new Set([
    1219, // decorators are experimental
    2307, // cannot find module (ohpm packages are resolved by the server, not by tsc)
    2348, // ETS component call typing without the full build setup
    2688, // cannot find type definition file
    2693, // unknown compiler option
    2792, // cannot find module under node resolution
]);

let cachedTs = null;
let cachedSdk = null;
let cachedBundled = false;
let probedMode;
let cachedOptions = null;
let componentFiles = null;
const programCache = new Map();
let documentsProvider = () => [];

export function setCompilerDocuments(provider) {
    documentsProvider = provider;
}

function findCompiler() {
    if (cachedTs) {
        return cachedTs;
    }
    if (process.env.ARKTS_FORCE_BUNDLED_COMPILER !== "1") {
        for (const candidate of sdkRootCandidates()) {
            const root = normalizeSdkRoot(candidate);
            if (!root) {
                continue;
            }
            const tsPath = join(root, "openharmony/ets/build-tools/ets-loader/node_modules/typescript");
            if (!existsSync(join(tsPath, "lib/typescript.js"))) {
                continue;
            }
            try {
                const require = createRequire(import.meta.url);
                cachedTs = require(tsPath);
                cachedSdk = root;
                cachedBundled = false;
                return cachedTs;
            } catch {
                // Try the next SDK candidate instead of caching a broken path.
                continue;
            }
        }
    }
    // No usable SDK: fall back to the official ohos-typescript package so the
    // same ArkTS linter rules are available without a DevEco installation.
    try {
        const require = createRequire(import.meta.url);
        cachedTs = require("ohos-typescript");
        cachedSdk = null;
        cachedBundled = true;
        return cachedTs;
    } catch {
        return false;
    }
}

export function usingBundledCompiler() {
    if (cachedTs) {
        return cachedBundled;
    }
    return probeCompilerMode() === "bundled";
}

function probeCompilerMode() {
    if (probedMode !== undefined) {
        return probedMode;
    }
    const require = createRequire(import.meta.url);
    if (process.env.ARKTS_FORCE_BUNDLED_COMPILER !== "1") {
        for (const candidate of sdkRootCandidates()) {
            const root = normalizeSdkRoot(candidate);
            if (!root) {
                continue;
            }
            const tsPath = join(root, "openharmony/ets/build-tools/ets-loader/node_modules/typescript");
            if (!existsSync(join(tsPath, "lib/typescript.js"))) {
                continue;
            }
            try {
                // Resolve without executing the 40 MB compiler in the server
                // thread; the worker still loads and runs it.
                require.resolve(tsPath);
                probedMode = "sdk";
                return probedMode;
            } catch {
                // Broken SDK install: try the next candidate.
            }
        }
    }
    try {
        require.resolve("ohos-typescript");
        probedMode = "bundled";
        return probedMode;
    } catch {
        probedMode = null;
        return probedMode;
    }
}

function bundledEtsOptions() {
    try {
        return JSON.parse(readFileSync(new URL("./ets-options.json", import.meta.url), "utf8"));
    } catch {
        return undefined;
    }
}

function etsLibraryOptions(ts, sdk) {
    if (cachedOptions) {
        return cachedOptions;
    }
    let ets;
    if (sdk) {
        const configPath = join(sdk, "openharmony/ets/build-tools/ets-loader/tsconfig.json");
        if (existsSync(configPath)) {
            try {
                const text = readFileSync(configPath, "utf8")
                    .replace(/\/\*[\s\S]*?\*\//gu, "")
                    .replace(/\/\/[^\n]*/gu, "");
                ets = JSON.parse(text).compilerOptions?.ets;
            } catch {
                ets = undefined;
            }
        }
    } else {
        ets = bundledEtsOptions();
    }
    // Mirrors the flags the ETS build uses (ets-loader/tsconfig.json): no
    // `strict`, `noImplicitAny: false`, target es2021. Running stricter than the
    // build would report errors DevEco never shows.
    cachedOptions = {
        target: ts.ScriptTarget.ES2021,
        module: ts.ModuleKind.ES2020,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        noImplicitAny: false,
        alwaysStrict: true,
        strictNullChecks: false,
        noUnusedLocals: false,
        noUnusedParameters: false,
        noEmit: true,
        skipLibCheck: true,
        experimentalDecorators: true,
        types: [],
        ets,
    };
    if (sdk) {
        const etsDir = join(sdk, "openharmony/ets");
        cachedOptions.baseUrl = etsDir;
        // SDK module names use dots (@ohos.data.preferences), so the pattern
        // must match that, not a path segment.
        cachedOptions.paths = {
            "@ohos.*": ["api/@ohos.*"],
            "@kit.*": ["kits/@kit.*"],
            "@arkts.*": ["arkts/@arkts.*"],
        };
    }
    return cachedOptions;
}

function sdkComponentFiles(sdk) {
    if (componentFiles) {
        return componentFiles;
    }
    if (!sdk) {
        componentFiles = [];
        return componentFiles;
    }
    const dir = join(sdk, "openharmony/ets/component");
    componentFiles = existsSync(dir)
        ? readdirSync(dir).filter((name) => name.endsWith(".d.ts")).map((name) => join(dir, name))
        : [];
    return componentFiles;
}

export function compilerAvailable() {
    return probeCompilerMode() !== null;
}

function sourceVersion(text) {
    let hash = 0;
    for (let index = 0; index < text.length; index += 1) {
        hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
    }
    return `${text.length}:${hash}`;
}

function openDocumentsByPath(extraDocuments = []) {
    const map = new Map();
    for (const entry of extraDocuments) {
        try {
            map.set(fileURLToPath(entry.uri), entry.text);
        } catch {
            continue;
        }
    }
    for (const document of documentsProvider()) {
        if (!document.uri.startsWith("file://")) {
            continue;
        }
        try {
            map.set(fileURLToPath(document.uri), document.getText());
        } catch {
            continue;
        }
    }
    return map;
}

function createHost(ts, options, extraDocuments = []) {
    const host = ts.createCompilerHost(options, true);
    const open = openDocumentsByPath(extraDocuments);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
        const text = open.get(fileName);
        const sourceFile = original(fileName, languageVersion, onError, shouldCreateNewSourceFile);
        if (sourceFile && text !== undefined) {
            // The options argument is what enables the fork's ETS parser (struct
            // and component children); without it `Column() {` is a syntax error.
            const fresh = ts.createSourceFile(fileName, text, languageVersion, true, sourceFile.scriptKind, options);
            fresh.version = sourceVersion(text);
            return fresh;
        }
        if (sourceFile) {
            sourceFile.version = sourceVersion(sourceFile.text);
        }
        return sourceFile;
    };
    host.readFile = (fileName) => open.get(fileName) ?? ts.sys.readFile(fileName);
    host.fileExists = (fileName) => open.has(fileName) || ts.sys.fileExists(fileName);
    // tsc does not know about `oh_modules`; resolve those packages through the
    // server's own ohpm resolver so their types are available.
    host.resolveModuleNames = (moduleNames, containingFile) => moduleNames.map((name) => {
        const resolved = ts.resolveModuleName(name, containingFile, options, host).resolvedModule;
        if (resolved) {
            return resolved;
        }
        const file = resolveOhpmFile(containingFile, name);
        if (!file) {
            return undefined;
        }
        return {
            resolvedFileName: file,
            isExternalLibraryImport: true,
            extension: file.endsWith(".ets") ? ts.Extension.Ets : ts.Extension.Dts,
        };
    });
    return host;
}

const projectSourcesCache = new Map();

function moduleRootOf(filePath) {
    let dir = dirname(filePath);
    for (let depth = 0; depth < 8; depth += 1) {
        if (existsSync(join(dir, "oh-package.json5")) || existsSync(join(dir, "module.json5"))) {
            return dir;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function projectSources(filePath, cap = 200) {
    const root = moduleRootOf(filePath);
    if (!root) {
        return [];
    }
    const cached = projectSourcesCache.get(root);
    const now = Date.now();
    if (cached && now - cached.at < 30_000) {
        return cached.files;
    }
    const files = [];
    const walk = (dir) => {
        if (files.length >= cap) {
            return;
        }
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (files.length >= cap) {
                return;
            }
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name !== "build" && entry.name !== "oh_modules" && !entry.name.startsWith(".")) {
                    walk(full);
                }
            } else if (entry.name.endsWith(".ets")) {
                files.push(full);
            }
        }
    };
    const etsDir = join(root, "src/main/ets");
    if (existsSync(etsDir)) {
        walk(etsDir);
    }
    projectSourcesCache.set(root, { at: now, files });
    return files;
}

function buildProgram(ts, filePath, sdk, includeProject, extraDocuments = [], reuse = false) {
    const options = { ...etsLibraryOptions(ts, sdk) };
    const sdkVersion = compatibleSdkVersion(filePath);
    if (sdkVersion !== null) {
        options.compatibleSdkVersion = sdkVersion;
        const stage = compatibleSdkVersionStage(filePath);
        if (stage) {
            options.compatibleSdkVersionStage = stage;
        }
    }
    const roots = [filePath, ...sdkComponentFiles(sdk)];
    if (includeProject && process.env.ARKTS_PROJECT_PROGRAM !== "0") {
        for (const extra of projectSources(filePath)) {
            if (extra !== filePath) {
                roots.push(extra);
            }
        }
    }
    const host = createHost(ts, options, extraDocuments);
    const previous = reuse ? programCache.get(filePath)?.program : undefined;
    // Reuse is off by default: with unchanged content the builder program
    // returned an empty diagnostic set, and rebuilding costs about the same.
    const program = ts.createEmitAndSemanticDiagnosticsBuilderProgram(roots, options, host, previous);
    if (reuse) {
        programCache.set(filePath, { program });
    }
    return program;
}

function isExplicitAny(sourceFile, start, length) {
    const text = sourceFile.text.slice(start, start + Math.max(length ?? 0, 1)).trim();
    return /^(?:any|unknown)\b/u.test(text);
}

function toRange(ts, sourceFile, start, length) {
    const from = sourceFile.getLineAndCharacterOfPosition(start);
    const to = sourceFile.getLineAndCharacterOfPosition(start + Math.max(length, 0));
    return {
        start: { line: from.line, character: from.character },
        end: { line: to.line, character: to.character },
    };
}

export function collectCompilerDiagnostics(document, maxProblems = 200, options = {}) {
    const ts = findCompiler();
    if (!ts || (!cachedSdk && !cachedBundled) || !document.uri.startsWith("file://")) {
        return [];
    }
    if (!/\.(ets|ts)$/u.test(document.uri)) {
        return [];
    }
    const filePath = fileURLToPath(document.uri);
    const text = document.getText();
    if (text.length > 400_000 || !existsSync(filePath)) {
        return [];
    }
    const program = buildProgram(ts, filePath, cachedSdk, options.projectProgram !== false, options.openDocuments ?? [], options.reuse === true);
    const built = program.getProgram();
    const sourceFile = built.getSourceFile(filePath);
    if (!sourceFile) {
        return [];
    }
    const ignoredCodes = Array.isArray(options.ignoredCodes)
        ? new Set(options.ignoredCodes.map((code) => Number(code)))
        : IGNORED_CODES;
    const reportImplicitAny = options.reportImplicitAny === true;

    const diagnostics = [];
    const push = (diagnostic, severity) => {
        if (diagnostics.length >= maxProblems || diagnostic.start === undefined) {
            return;
        }
        const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
        diagnostics.push({
            severity,
            range: toRange(ts, sourceFile, diagnostic.start, diagnostic.length ?? 0),
            message,
            code: String(diagnostic.code),
            source: "arkts-compiler",
        });
    };
    try {
        const severityOf = (diagnostic) => {
            if (diagnostic.category === ts.DiagnosticCategory.Error) {
                return DiagnosticSeverity.Error;
            }
            if (diagnostic.category === ts.DiagnosticCategory.Warning) {
                return DiagnosticSeverity.Warning;
            }
            if (diagnostic.category === ts.DiagnosticCategory.Message) {
                return DiagnosticSeverity.Information;
            }
            return DiagnosticSeverity.Hint;
        };
        // Without the SDK declarations the TypeScript program cannot resolve
        // ArkUI components or @ohos modules, so semantic errors would be mostly
        // noise. Keep the official linter rules and syntax diagnostics instead;
        // the built-in light type checks still run for local types.
        if (!cachedBundled) {
            for (const diagnostic of built.getSemanticDiagnostics(sourceFile)) {
                if (!ignoredCodes.has(diagnostic.code)) {
                    push(diagnostic, severityOf(diagnostic));
                }
            }
        }
        for (const diagnostic of built.getSyntacticDiagnostics(sourceFile)) {
            push(diagnostic, severityOf(diagnostic));
        }
        const version = arkTSVersion(filePath) ?? "1.1";
        const linterApi = version === "1.0" ? ts.ArkTSLinter_1_0 : ts.ArkTSLinter_1_1;
        const linter = linterApi.runArkTSLinter(program, undefined, undefined, version);
        for (const diagnostic of linter) {
            if (!diagnostic.file || diagnostic.file.fileName !== filePath) {
                continue;
            }
            // The linter also flags values whose type became `any` because a
            // module could not be resolved (ohpm packages, missing build context).
            // Only keep the explicit `any` / `unknown` annotations.
            if (!reportImplicitAny) {
                const isAnyUnknown = diagnostic.code === 8
                    || /\(arkts-no-any-unknown\)\s*$/u.test(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
                if (isAnyUnknown && !isExplicitAny(sourceFile, diagnostic.start, diagnostic.length)) {
                    continue;
                }
            }
            push(diagnostic, severityOf(diagnostic));
        }
    } catch (error) {
        // Let the worker report the failure so the server keeps the last good
        // result instead of publishing an empty diagnostic list.
        throw error;
    }
    return diagnostics;
}

export function clearCompilerCaches() {
    programCache.clear();
    cachedOptions = null;
    componentFiles = null;
}
