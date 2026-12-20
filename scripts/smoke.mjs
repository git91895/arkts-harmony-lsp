import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// End-to-end smoke test: starts the real LSP process over stdio, opens a file,
// waits for diagnostics, and shuts the server down. The compiler and Code
// Linter are disabled so this runs on a clean machine without DevEco Studio.

const root = mkdtempSync(join(tmpdir(), "arkts-lsp-smoke-"));
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(pages, { recursive: true });
writeFileSync(join(root, "build-profile.json5"), "{}");
writeFileSync(join(root, "oh-package.json5"), "{}");
writeFileSync(join(pages, "Index.ets"), "function helper(): void {\n  var value = 1;\n}\n");
const source = "function helper(): void {\n  var value = 1;\n}\n";
const uri = pathToFileURL(join(pages, "Index.ets")).toString();
const cliPath = fileURLToPath(new URL("../bin/cli.js", import.meta.url));

const server = spawn(process.execPath, [cliPath, "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
server.stderr.on("data", (chunk) => process.stderr.write(chunk));

let buffer = Buffer.alloc(0);
let initialized = false;
let diagnosticsReceived = false;
const requests = new Map();
let nextRequestId = 1;

const timeout = setTimeout(() => {
    console.error("smoke failed: timed out waiting for the language server");
    server.kill("SIGKILL");
    process.exit(1);
}, 15_000);

function send(message) {
    const payload = JSON.stringify(message);
    server.stdin.write(`Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
}

function request(method, params) {
    const id = nextRequestId;
    nextRequestId += 1;
    return new Promise((resolve) => {
        requests.set(id, resolve);
        send({ jsonrpc: "2.0", id, method, params });
    });
}

function finish(code, error) {
    clearTimeout(timeout);
    if (error) {
        console.error(`smoke failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    server.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
    process.exit(code);
}

function handleMessage(message) {
    if (message.id !== undefined && message.method) {
        // The server only sends requests when the client advertises capabilities
        // (configuration, dynamic registration, etc.). Keep a benign fallback.
        send({ jsonrpc: "2.0", id: message.id, result: null });
        return;
    }
    if (message.id !== undefined) {
        const resolve = requests.get(message.id);
        if (resolve) {
            requests.delete(message.id);
            resolve(message);
        }
        return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
        if (message.params?.uri !== uri) {
            return;
        }
        const diagnostics = message.params.diagnostics ?? [];
        if (!diagnostics.some((item) => String(item.code ?? "").includes("arkts-no-var") || String(item.message ?? "").includes("arkts-no-var"))) {
            return;
        }
        diagnosticsReceived = true;
        void shutdown();
    }
}

async function shutdown() {
    try {
        const response = await request("shutdown", null);
        assert.equal(response.error, undefined, `shutdown failed: ${JSON.stringify(response.error)}`);
        send({ jsonrpc: "2.0", method: "exit" });
        const exitCode = await new Promise((resolve) => {
            server.once("exit", (code) => resolve(code));
            setTimeout(() => resolve(null), 5_000);
        });
        assert.equal(exitCode, 0, `server exited with ${exitCode}`);
        console.log("smoke ok: LSP initialize, didOpen diagnostics, shutdown");
        finish(0);
    } catch (error) {
        finish(1, error);
    }
}

server.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) {
            return;
        }
        const match = /Content-Length:\s*(\d+)/iu.exec(buffer.subarray(0, headerEnd).toString());
        if (!match) {
            buffer = buffer.subarray(headerEnd + 4);
            continue;
        }
        const length = Number(match[1]);
        if (buffer.length < headerEnd + 4 + length) {
            return;
        }
        const payload = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
        buffer = buffer.subarray(headerEnd + 4 + length);
        try {
            handleMessage(JSON.parse(payload));
        } catch (error) {
            finish(1, error);
            return;
        }
    }
});

server.once("error", (error) => finish(1, error));
server.once("exit", (code) => {
    if (!diagnosticsReceived) {
        finish(1, `server exited before publishing diagnostics (code ${code})`);
    }
});

void request("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(root).toString(),
    capabilities: {},
    clientInfo: { name: "arkts-lsp-smoke" },
    initializationOptions: {
        arkts: {
            compilerDiagnostics: true,
            codeLinter: false,
            projectDiagnostics: false,
        },
    },
}).then((response) => {
    if (response.error) {
        finish(1, `initialize failed: ${JSON.stringify(response.error)}`);
        return;
    }
    const capabilities = response.result?.capabilities ?? {};
    assert.equal(capabilities.renameProvider?.prepareProvider, true);
    assert.equal(capabilities.completionProvider?.resolveProvider, true);
    initialized = true;
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "arkts", version: 1, text: source } },
    });
});
