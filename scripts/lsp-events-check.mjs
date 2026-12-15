import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Exercises the stateful LSP paths that the module-level tests do not cover:
// settings changes that must reschedule compiler work, and watched-file events
// that must re-run the compiler after build-profile.json5 changes.

const serverPath = fileURLToPath(new URL("../bin/cli.js", import.meta.url));

class LspClient {
    constructor() {
        this.process = spawn(process.execPath, [serverPath, "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
        this.buffer = Buffer.alloc(0);
        this.nextId = 1;
        this.pending = new Map();
        this.latest = new Map();
        this.waiters = [];
        this.exited = false;
        this.process.stderr.on("data", (chunk) => process.stderr.write(chunk));
        this.process.stdout.on("data", (chunk) => this.onData(chunk));
        this.process.on("exit", () => {
            this.exited = true;
            for (const entry of this.pending.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error("language server exited while waiting for a response"));
            }
            this.pending.clear();
            for (const waiter of this.waiters.splice(0)) {
                clearTimeout(waiter.timer);
                waiter.reject(new Error("language server exited while waiting for diagnostics"));
            }
        });
    }

    send(message) {
        const payload = JSON.stringify(message);
        this.process.stdin.write(`Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
    }

    request(method, params, timeoutMs = 10_000) {
        const id = this.nextId;
        this.nextId += 1;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this.pending.delete(id)) {
                    reject(new Error(`timed out waiting for ${method}`));
                }
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.send({ jsonrpc: "2.0", id, method, params });
        });
    }

    onMessage(message) {
        if (message.id !== undefined && message.method) {
            this.send({ jsonrpc: "2.0", id: message.id, result: null });
            return;
        }
        if (message.id !== undefined) {
            const entry = this.pending.get(message.id);
            if (entry) {
                this.pending.delete(message.id);
                clearTimeout(entry.timer);
                entry.resolve(message);
            }
            return;
        }
        if (message.method === "textDocument/publishDiagnostics") {
            const { uri, diagnostics } = message.params;
            this.latest.set(uri, diagnostics ?? []);
            for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
                const waiter = this.waiters[index];
                if (waiter.uri === uri && waiter.predicate(this.latest.get(uri))) {
                    this.waiters.splice(index, 1);
                    clearTimeout(waiter.timer);
                    waiter.resolve(this.latest.get(uri));
                }
            }
        }
    }

    onData(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (true) {
            const headerEnd = this.buffer.indexOf("\r\n\r\n");
            if (headerEnd < 0) {
                return;
            }
            const match = /Content-Length:\s*(\d+)/iu.exec(this.buffer.subarray(0, headerEnd).toString());
            if (!match) {
                this.buffer = this.buffer.subarray(headerEnd + 4);
                continue;
            }
            const length = Number(match[1]);
            if (this.buffer.length < headerEnd + 4 + length) {
                return;
            }
            const payload = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
            this.buffer = this.buffer.subarray(headerEnd + 4 + length);
            this.onMessage(JSON.parse(payload));
        }
    }

    waitForDiagnostics(uri, predicate, timeoutMs = 15_000) {
        if (predicate(this.latest.get(uri) ?? [])) {
            return Promise.resolve(this.latest.get(uri));
        }
        return new Promise((resolve, reject) => {
            const waiter = {
                uri,
                predicate,
                resolve,
                reject,
                timer: setTimeout(() => {
                    const index = this.waiters.indexOf(waiter);
                    if (index >= 0) {
                        this.waiters.splice(index, 1);
                    }
                    reject(new Error(`timed out waiting for diagnostics on ${uri}`));
                }, timeoutMs),
            };
            this.waiters.push(waiter);
        });
    }

    open(uri, text) {
        this.send({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: { textDocument: { uri, languageId: "arkts", version: 1, text } },
        });
    }

    async initialize(root, settings) {
        const response = await this.request("initialize", {
            processId: process.pid,
            rootUri: pathToFileURL(root).toString(),
            capabilities: {},
            initializationOptions: { arkts: settings },
        });
        assert.equal(response.error, undefined, `initialize failed: ${JSON.stringify(response.error)}`);
        this.send({ jsonrpc: "2.0", method: "initialized", params: {} });
    }

    async shutdown() {
        await this.request("shutdown", null);
        this.send({ jsonrpc: "2.0", method: "exit" });
        if (!this.exited) {
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 5_000);
                this.process.once("exit", () => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
    }

    kill() {
        this.process.kill("SIGKILL");
    }
}

function tempProject(version) {
    const root = mkdtempSync(join(tmpdir(), "arkts-lsp-events-"));
    mkdirSync(join(root, "entry/src/main/ets/pages"), { recursive: true });
    writeFileSync(join(root, "build-profile.json5"), JSON.stringify({
        app: { products: [{ name: "default", compatibleSdkVersion: "6.0.2(22)", arkTSVersion: version }] },
    }));
    return root;
}

async function settingsChangeScenario() {
    const root = tempProject("1.1");
    const file = join(root, "entry/src/main/ets/pages/Any.ets");
    const text = "let untyped;\n";
    writeFileSync(file, text);
    const uri = pathToFileURL(file).toString();
    const client = new LspClient();
    try {
        await client.initialize(root, {
            compilerDiagnostics: true,
            codeLinter: false,
            projectDiagnostics: false,
            compilerReportImplicitAny: false,
        });
        client.open(uri, text);
        await client.waitForDiagnostics(uri, () => true);
        // The initial compile used reportImplicitAny=false, so this rule must
        // only appear after the settings notification forces a new compile.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        assert.ok(
            !(client.latest.get(uri) ?? []).some((item) => String(item.message).includes("arkts-no-any-unknown")),
            "implicit any was reported before compilerReportImplicitAny was enabled",
        );
        client.send({
            jsonrpc: "2.0",
            method: "workspace/didChangeConfiguration",
            params: {
                settings: {
                    arkts: {
                        compilerDiagnostics: true,
                        codeLinter: false,
                        projectDiagnostics: false,
                        compilerReportImplicitAny: true,
                    },
                },
            },
        });
        const diagnostics = await client.waitForDiagnostics(uri, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-any-unknown")));
        assert.ok(diagnostics.some((item) => String(item.message).includes("arkts-no-any-unknown")));
        await client.shutdown();
    } finally {
        client.kill();
        rmSync(root, { recursive: true, force: true });
    }
}

async function watchedProfileScenario() {
    const root = tempProject("1.0");
    const profile = join(root, "build-profile.json5");
    const file = join(root, "entry/src/main/ets/pages/Call.ets");
    const text = "function f(): void {}\nf.call(null);\n";
    writeFileSync(file, text);
    const uri = pathToFileURL(file).toString();
    const client = new LspClient();
    try {
        await client.initialize(root, {
            compilerDiagnostics: true,
            codeLinter: false,
            projectDiagnostics: false,
        });
        client.open(uri, text);
        await client.waitForDiagnostics(uri, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-func-apply-bind-call")));
        writeFileSync(profile, JSON.stringify({
            app: { products: [{ name: "default", compatibleSdkVersion: "6.0.2(22)", arkTSVersion: "1.1" }] },
        }));
        client.send({
            jsonrpc: "2.0",
            method: "workspace/didChangeWatchedFiles",
            params: { changes: [{ uri: pathToFileURL(profile).toString(), type: 2 }] },
        });
        const diagnostics = await client.waitForDiagnostics(uri, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-func-apply-call")));
        assert.ok(diagnostics.some((item) => String(item.message).includes("arkts-no-func-apply-call")));
        assert.ok(!diagnostics.some((item) => String(item.message).includes("arkts-no-func-apply-bind-call")));
        await client.shutdown();
    } finally {
        client.kill();
        rmSync(root, { recursive: true, force: true });
    }
}

async function watchedSourceKeepsOtherDiagnosticsScenario() {
    const root = tempProject("1.1");
    const pages = join(root, "entry/src/main/ets/pages");
    const fileA = join(pages, "A.ets");
    const fileB = join(pages, "B.ets");
    const textA = "function a(): void {\n  var value = 1;\n}\n";
    const textB = "function b(): void {\n  var value = 1;\n}\n";
    writeFileSync(fileA, textA);
    writeFileSync(fileB, textB);
    const uriA = pathToFileURL(fileA).toString();
    const uriB = pathToFileURL(fileB).toString();
    const client = new LspClient();
    try {
        await client.initialize(root, {
            compilerDiagnostics: true,
            codeLinter: false,
            projectDiagnostics: false,
        });
        client.open(uriA, textA);
        client.open(uriB, textB);
        await client.waitForDiagnostics(uriA, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-var")));
        await client.waitForDiagnostics(uriB, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-var")));
        client.latest.delete(uriB);
        client.send({
            jsonrpc: "2.0",
            method: "workspace/didChangeWatchedFiles",
            params: { changes: [{ uri: uriA, type: 2 }] },
        });
        const diagnostics = await client.waitForDiagnostics(uriB, (items) =>
            items.some((item) => String(item.message).includes("arkts-no-var")));
        assert.ok(
            diagnostics.some((item) => String(item.message).includes("arkts-no-var")),
            "a source watcher event must not blank another open file's compiler diagnostics",
        );
        await client.shutdown();
    } finally {
        client.kill();
        rmSync(root, { recursive: true, force: true });
    }
}

await settingsChangeScenario();
await watchedProfileScenario();
await watchedSourceKeepsOtherDiagnosticsScenario();
console.log("LSP event checks passed");
