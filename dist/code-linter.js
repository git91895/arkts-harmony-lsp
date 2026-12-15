import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { sdkRoot } from "./sdk-resolver.js";

// DevEco ships its Code Linter as a Node CLI (`plugins/codelinter/run/index.js`)
// covering the @performance, @security and @typescript-eslint rule sets that the
// compiler does not report. The server runs that CLI on the open file and maps
// its JSON report back to LSP diagnostics.

const CLI_RELATIVE = "plugins/codelinter/run/index.js";
const cache = new Map();

function devEcoRoots() {
    const roots = [];
    const configured = process.env.DEVECO_HOME?.trim();
    if (configured) {
        roots.push(configured);
    }
    // The SDK usually lives inside the DevEco installation: .../sdk/default.
    let current = sdkRoot();
    for (let depth = 0; current && depth < 4; depth += 1) {
        roots.push(current);
        const parent = dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    if (process.platform === "darwin") {
        roots.push("/Applications/DevEco-Studio.app/Contents");
    } else if (process.platform === "win32") {
        for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]) {
            if (base) {
                roots.push(join(base, "Huawei/DevEco Studio"));
            }
        }
        roots.push(join(homedir(), "AppData/Local/Huawei/DevEco Studio"));
    }
    return roots.filter(Boolean);
}

export function findCodeLinterCli() {
    const candidates = [
        process.env.DEVECO_CODELINTER_CLI,
        ...devEcoRoots().map((root) => join(root, CLI_RELATIVE)),
    ].filter(Boolean);
    for (const candidate of candidates) {
        if (candidate && existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

function findConfig(filePath) {
    let dir = dirname(filePath);
    for (let depth = 0; depth < 10; depth += 1) {
        const candidate = join(dir, "code-linter.json5");
        if (existsSync(candidate)) {
            return candidate;
        }
        const parent = dirname(dir);
        if (parent === dir || parent === homedir()) {
            break;
        }
        dir = parent;
    }
    return null;
}

function hash(text) {
    let value = 0;
    for (let index = 0; index < text.length; index += 1) {
        value = ((value << 5) - value + text.charCodeAt(index)) | 0;
    }
    return `${text.length}:${value}`;
}

function stamp(file) {
    try {
        return String(statSync(file).mtimeMs);
    } catch {
        return "0";
    }
}

function cacheSet(key, diagnostics) {
    if (cache.size >= 256) {
        cache.delete(cache.keys().next().value);
    }
    cache.set(key, diagnostics);
}

function severityOf(name) {
    switch (String(name).toLowerCase()) {
        case "error":
            return DiagnosticSeverity.Error;
        case "warn":
        case "warning":
            return DiagnosticSeverity.Warning;
        case "suggestion":
        case "info":
            return DiagnosticSeverity.Information;
        default:
            return DiagnosticSeverity.Warning;
    }
}

export function codeLinterAvailable() {
    return Boolean(findCodeLinterCli());
}

export function collectCodeLinterDiagnostics(document, options = {}) {
    return new Promise((resolve) => {
        const cli = findCodeLinterCli();
        if (!cli || !document.uri.startsWith("file://")) {
            resolve([]);
            return;
        }
        let filePath;
        try {
            filePath = fileURLToPath(document.uri);
        } catch {
            resolve([]);
            return;
        }
        if (!existsSync(filePath)) {
            resolve([]);
            return;
        }
        const text = document.getText();
        const config = findConfig(filePath);
        const key = `${filePath}:${hash(text)}:${cli}:${stamp(cli)}:${config ?? ""}:${config ? stamp(config) : "none"}`;
        const cached = cache.get(key);
        if (cached) {
            cache.delete(key);
            cache.set(key, cached);
            resolve(cached);
            return;
        }
        // Unique per invocation: save-all launches several lints in the same tick.
        let reportDirectory;
        try {
            reportDirectory = mkdtempSync(join(tmpdir(), "arkts-codelinter-"));
        } catch {
            resolve([]);
            return;
        }
        try {
            chmodSync(reportDirectory, 0o700);
        } catch {
            // best effort on platforms with limited chmod support
        }
        const report = join(reportDirectory, "report.json");
        const args = ["-f", "json", "-o", report];
        if (config) {
            args.push("-c", config);
        }
        args.push(filePath);
        const onDone = (error) => {
            let diagnostics = [];
            let reportParsed = false;
            if (existsSync(report)) {
                try {
                    const parsed = parseReport(readFileSync(report, "utf8"), filePath);
                    if (parsed) {
                        diagnostics = parsed;
                        reportParsed = true;
                    }
                } catch {
                    diagnostics = [];
                }
            }
            try {
                rmSync(reportDirectory, { recursive: true, force: true });
            } catch {
                // ignore cleanup failures
            }
            // The CLI can exit non-zero while still writing a complete report
            // (ESLint-style tools do this when findings exist). Cache a valid
            // report even when the process reported an error.
            if (!error || reportParsed) {
                cacheSet(key, diagnostics);
            }
            resolve(diagnostics);
        };
        try {
            execFile(process.execPath, [cli, ...args], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, onDone);
        } catch {
            try {
                rmSync(reportDirectory, { recursive: true, force: true });
            } catch {
                // ignore cleanup failures
            }
            resolve([]);
        }
    });
}

function parseReport(text, filePath) {
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return null;
    }
    const entries = Array.isArray(data) ? data : [data];
    const diagnostics = [];
    for (const entry of entries) {
        if (!entry || (entry.filePath && entry.filePath !== filePath)) {
            continue;
        }
        for (const message of entry.messages ?? []) {
            const line = Math.max(0, Number(message.line ?? 1) - 1);
            const character = Math.max(0, Number(message.column ?? 1) - 1);
            diagnostics.push({
                severity: severityOf(message.severity),
                range: {
                    start: { line, character },
                    end: { line, character: character + 1 },
                },
                message: String(message.message ?? "").trim(),
                code: message.rule,
                source: "codelinter",
            });
        }
    }
    return diagnostics;
}

export function clearCodeLinterCache() {
    cache.clear();
}
