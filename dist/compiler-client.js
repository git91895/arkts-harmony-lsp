import { Worker } from "node:worker_threads";

let worker = null;
let sequence = 0;
const pending = new Map();

function failPending() {
    for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve([]);
    }
    pending.clear();
}

function ensureWorker() {
    if (worker) {
        return worker;
    }
    // Do not inherit `--input-type` or other eval-only flags from the host process.
    worker = new Worker(new URL("./compiler-worker.js", import.meta.url), { execArgv: [] });
    worker.on("message", (message) => {
        const entry = pending.get(message.id);
        if (!entry) {
            return;
        }
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error && process.env.ARKTS_COMPILER_DEBUG) {
            console.error("[compiler-client] worker check failed:", message.error);
        }
        entry.resolve(message.diagnostics ?? []);
    });
    worker.on("error", (error) => {
        if (process.env.ARKTS_COMPILER_DEBUG) {
            console.error("[compiler-client] worker error", error);
        }
        failPending();
        worker = null;
    });
    worker.on("exit", () => {
        failPending();
        worker = null;
    });
    return worker;
}

export function requestCompilerDiagnostics(document, options = {}) {
    return new Promise((resolve) => {
        let instance;
        try {
            instance = ensureWorker();
        } catch {
            resolve([]);
            return;
        }
        const id = ++sequence;
        const timer = setTimeout(() => {
            pending.delete(id);
            resolve([]);
        }, options.timeoutMs ?? 20_000);
        pending.set(id, { resolve, timer });
        instance.postMessage({
            id,
            uri: document.uri,
            text: document.getText(),
            version: document.version,
            maxProblems: options.maxProblems ?? 100,
            openDocuments: options.openDocuments ?? [],
            options: { projectProgram: options.projectProgram !== false },
        });
    });
}

export function stopCompilerWorker() {
    if (worker) {
        worker.terminate();
        worker = null;
        failPending();
    }
}
