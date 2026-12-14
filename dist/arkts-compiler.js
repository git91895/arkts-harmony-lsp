import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveOhpmFile } from "./harmony-project.js";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";

// Runs the real DevEco toolchain: the SDK ships `ohos-typescript` (Huawei's
// TypeScript fork) plus `ets-loader`, and the fork exposes the ArkTS linter that
// DevEco Studio itself uses. Calling it gives every official rule with the
// official message, position, and severity instead of a hand written subset.
//
// When the SDK or the compiler is missing, callers fall back to the tree-sitter
// based checks.

const DEFAULT_SDK_ROOTS = [
    "/Applications/DevEco-Studio.app/Contents/sdk/default",
];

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
let cachedOptions = null;
let componentFiles = null;
const programCache = new Map();
let documentsProvider = () => [];

export function setCompilerDocuments(provider) {
    documentsProvider = provider;
}

function sdkRoots() {
    const configured = process.env.OHOS_SDK_ROOT?.trim();
    return [
        configured,
        ...DEFAULT_SDK_ROOTS,
        join(homedir(), "OpenHarmony/Sdk"),
        join(homedir(), "Library/OpenHarmony/Sdk"),
    ].filter(Boolean);
}

function findCompiler() {
    if (cachedTs !== null) {
        return cachedTs;
    }
    for (const root of sdkRoots()) {
        const tsPath = join(root, "openharmony/ets/build-tools/ets-loader/node_modules/typescript");
        if (existsSync(join(tsPath, "lib/typescript.js"))) {
            try {
                const require = createRequire(import.meta.url);
                cachedTs = require(tsPath);
                cachedSdk = root;
                return cachedTs;
            } catch {
                cachedTs = false;
                return false;
            }
        }
    }
    cachedTs = false;
    return false;
}

function etsLibraryOptions(ts, sdk) {
    if (cachedOptions) {
        return cachedOptions;
    }
    let ets = undefined;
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
    const etsDir = join(sdk, "openharmony/ets");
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
        baseUrl: etsDir,
        // SDK module names use dots (@ohos.data.preferences), so the pattern
        // must match that, not a path segment.
        paths: {
            "@ohos.*": ["api/@ohos.*"],
            "@kit.*": ["kits/@kit.*"],
            "@arkts.*": ["arkts/@arkts.*"],
        },
        types: [],
        ets,
    };
    return cachedOptions;
}

function sdkComponentFiles(sdk) {
    if (componentFiles) {
        return componentFiles;
    }
    const dir = join(sdk, "openharmony/ets/component");
    componentFiles = existsSync(dir)
        ? readdirSync(dir).filter((name) => name.endsWith(".d.ts")).map((name) => join(dir, name))
        : [];
    return componentFiles;
}

export function compilerAvailable() {
    return Boolean(findCompiler());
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
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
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
    const options = etsLibraryOptions(ts, sdk);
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
    programCache.set(filePath, { program });
    return program;
}

function isExplicitAny(sourceFile, start, length) {
    const text = sourceFile.text.slice(start, start + Math.max(length ?? 0, 1)).trim();
    return text === "any" || text === "unknown";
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
    if (!ts || !cachedSdk || !document.uri.startsWith("file://")) {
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
    let program;
    try {
        program = buildProgram(ts, filePath, cachedSdk, options.projectProgram !== false, options.openDocuments ?? [], options.reuse === true);
    } catch {
        return [];
    }
    const built = program.getProgram();
    const sourceFile = built.getSourceFile(filePath);
    if (!sourceFile) {
        return [];
    }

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
        for (const diagnostic of built.getSemanticDiagnostics(sourceFile)) {
            if (!IGNORED_CODES.has(diagnostic.code)) {
                push(diagnostic, severityOf(diagnostic));
            }
        }
        for (const diagnostic of built.getSyntacticDiagnostics(sourceFile)) {
            push(diagnostic, severityOf(diagnostic));
        }
        const linter = ts.ArkTSLinter_1_1.runArkTSLinter(program, undefined, undefined, "ArkTS_1_1");
        for (const diagnostic of linter) {
            if (!diagnostic.file || diagnostic.file.fileName !== filePath) {
                continue;
            }
            // The linter also flags values whose type became `any` because a
            // module could not be resolved (ohpm packages, missing build context).
            // Only keep the explicit `any` / `unknown` annotations.
            if (diagnostic.code === 8 && !isExplicitAny(sourceFile, diagnostic.start, diagnostic.length)) {
                continue;
            }
            push(diagnostic, severityOf(diagnostic));
        }
    } catch {
        return diagnostics;
    }
    return diagnostics;
}

export function clearCompilerCaches() {
    programCache.clear();
    cachedOptions = null;
    componentFiles = null;
}
