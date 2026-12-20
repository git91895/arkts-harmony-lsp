import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "arkts-progress-"));
mkdirSync(join(root, "entry/src/main/ets"), { recursive: true });
writeFileSync(join(root, "build-profile.json5"), "{}");
writeFileSync(join(root, "oh-package.json5"), "{}");
writeFileSync(join(root, "entry/src/main/ets/Index.ets"), "export const value = 1;\n");

const cliPath = fileURLToPath(new URL("../bin/cli.js", import.meta.url));
const server = spawn(process.execPath, [cliPath, "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
server.stderr.on("data", (chunk) => process.stderr.write(chunk));

let buffer = Buffer.alloc(0);
let nextId = 1;
const pending = new Map();
const progress = [];
const creates = [];

function send(message) {
    const payload = JSON.stringify(message);
    server.stdin.write(`Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
}

function request(method, params, timeoutMs = 10_000) {
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`timed out waiting for ${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        send({ jsonrpc: "2.0", id, method, params });
    });
}

function onMessage(message) {
    if (message.id !== undefined && message.method) {
        if (message.method === "window/workDoneProgress/create") {
            creates.push(message.params?.token);
        }
        send({ jsonrpc: "2.0", id: message.id, result: null });
        return;
    }
    if (message.id !== undefined) {
        const entry = pending.get(message.id);
        if (entry) {
            pending.delete(message.id);
            clearTimeout(entry.timer);
            entry.resolve(message);
        }
        return;
    }
    if (message.method === "$/progress") {
        progress.push(message.params);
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
        onMessage(JSON.parse(payload));
    }
});

const timeout = setTimeout(() => {
    server.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
    console.error("progress check failed: timed out");
    process.exit(1);
}, 20_000);

try {
    const initialized = await request("initialize", {
        processId: process.pid,
        rootUri: pathToFileURL(root).toString(),
        capabilities: { window: { workDoneProgress: true } },
        initializationOptions: {
            arkts: {
                compilerDiagnostics: false,
                codeLinter: false,
                projectDiagnostics: true,
            },
        },
    });
    assert.equal(initialized.error, undefined);
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    const started = Date.now();
    while (Date.now() - started < 8_000) {
        const titles = progress
            .filter((item) => item?.value?.kind === "begin")
            .map((item) => item.value.title);
        if (titles.includes("Indexing HarmonyOS SDK")
            && titles.includes("Refreshing dependency map")
            && titles.includes("ArkTS project diagnostics")) {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const titles = progress.filter((item) => item?.value?.kind === "begin").map((item) => item.value.title);
    assert.ok(creates.length > 0, "server should create a workDoneProgress token");
    assert.ok(titles.includes("Indexing HarmonyOS SDK"), `missing SDK progress: ${titles.join(", ")}`);
    assert.ok(titles.includes("Refreshing dependency map"), `missing dependency map progress: ${titles.join(", ")}`);
    assert.ok(titles.includes("ArkTS project diagnostics"), `missing project diagnostics progress: ${titles.join(", ")}`);
    assert.ok(progress.some((item) => item?.value?.kind === "end"), "progress should finish with an end event");
    await request("shutdown", null);
    send({ jsonrpc: "2.0", method: "exit" });
    console.log("progress checks passed");
} finally {
    clearTimeout(timeout);
    server.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
}
