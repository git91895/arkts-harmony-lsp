import { execFile } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";

// DevEco ships its Code Linter as a Node CLI (`plugins/codelinter/run/index.js`)
// covering the @performance, @security and @typescript-eslint rule sets that the
// compiler does not report. The server runs that CLI on the open file and maps
// its JSON report back to LSP diagnostics.

const CLI_RELATIVE = "plugins/codelinter/run/index.js";
const DEVECO_APP = "/Applications/DevEco-Studio.app/Contents";
const cache = new Map();

export function findCodeLinterCli() {
    const candidates = [
        process.env.DEVECO_CODELINTER_CLI,
        join(DEVECO_APP, CLI_RELATIVE),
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
        const key = `${filePath}:${hash(text)}`;
        const cached = cache.get(key);
        if (cached) {
            resolve(cached);
            return;
        }
        const report = join(tmpdir(), `arkts-codelinter-${process.pid}-${Date.now()}.json`);
        const config = findConfig(filePath);
        const args = ["-f", "json", "-o", report];
        if (config) {
            args.push("-c", config);
        }
        args.push(filePath);
        execFile(process.execPath, [cli, ...args], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (error) => {
            let diagnostics = [];
            if (existsSync(report)) {
                try {
                    diagnostics = parseReport(readFileSync(report, "utf8"), filePath);
                } catch {
                    diagnostics = [];
                }
                try {
                    unlinkSync(report);
                } catch {
                    // ignore
                }
            }
            if (!error || diagnostics.length > 0) {
                cache.set(key, diagnostics);
            }
            resolve(diagnostics);
        });
    });
}

function parseReport(text, filePath) {
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return [];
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
