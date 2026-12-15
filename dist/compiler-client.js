import { Worker } from "node:worker_threads";

let worker = null;
let sequence = 0;
const pending = new Map();

function clearEntryTimer(entry) {
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
}

function notifyFailure(entry) {
    try {
        entry.onFailure?.();
    } catch {
        // A callback failure must not prevent worker cleanup.
    }
}

function failPending(notify = false) {
    for (const entry of pending.values()) {
        clearEntryTimer(entry);
        if (notify) {
            notifyFailure(entry);
        }
        entry.resolve([]);
    }
    pending.clear();
}

function dispatch(instance, entry) {
    try {
        instance.postMessage(entry.message);
    } catch {
        pending.delete(entry.id);
        clearEntryTimer(entry);
        notifyFailure(entry);
        entry.resolve([]);
    }
}

function armTimer(instance, entry) {
    clearEntryTimer(entry);
    entry.timer = setTimeout(() => {
        if (worker !== instance) {
            return;
        }
        if (!pending.delete(entry.id)) {
            return;
        }
        clearEntryTimer(entry);
        notifyFailure(entry);
        entry.resolve([]);
        // The worker handles messages serially. A hung compile therefore blocks
        // every queued document, so recycle it and re-send those requests instead
        // of resolving them with an empty result.
        const remaining = [...pending.values()];
        for (const pendingEntry of remaining) {
            clearEntryTimer(pendingEntry);
        }
        worker = null;
        void instance.terminate().catch(() => undefined);
        if (remaining.length === 0) {
            return;
        }
        let next;
        try {
            next = ensureWorker();
        } catch {
            for (const pendingEntry of remaining) {
                pending.delete(pendingEntry.id);
                pendingEntry.resolve([]);
            }
            return;
        }
        for (const pendingEntry of remaining) {
            if (pending.get(pendingEntry.id) === pendingEntry) {
                dispatch(next, pendingEntry);
            }
        }
    }, entry.timeoutMs);
}

function ensureWorker() {
    if (worker) {
        return worker;
    }
    // Do not inherit `--input-type` or other eval-only flags from the host process.
    const instance = new Worker(new URL("./compiler-worker.js", import.meta.url), { execArgv: [] });
    instance.on("message", (message) => {
        if (worker !== instance) {
            return;
        }
        if (message.type === "start") {
            const entry = pending.get(message.id);
            if (entry) {
                armTimer(instance, entry);
            }
            return;
        }
        const entry = pending.get(message.id);
        if (!entry) {
            return;
        }
        pending.delete(message.id);
        clearEntryTimer(entry);
        if (message.error) {
            notifyFailure(entry);
        }
        if (message.error && process.env.ARKTS_COMPILER_DEBUG) {
            console.error("[compiler-client] worker check failed:", message.error);
        }
        entry.resolve(message.diagnostics ?? []);
    });
    instance.on("error", (error) => {
        if (process.env.ARKTS_COMPILER_DEBUG) {
            console.error("[compiler-client] worker error", error);
        }
        if (worker !== instance) {
            return;
        }
        failPending(true);
        worker = null;
    });
    instance.on("exit", () => {
        if (worker !== instance) {
            return;
        }
        failPending(true);
        worker = null;
    });
    worker = instance;
    return instance;
}

export function requestCompilerDiagnostics(document, options = {}) {
    return new Promise((resolve) => {
        let instance;
        try {
            instance = ensureWorker();
        } catch {
            try {
                options.onFailure?.();
            } catch {
                // ignore callback failures while the worker cannot be created
            }
            resolve([]);
            return;
        }
        const id = ++sequence;
        const entry = {
            id,
            resolve,
            timer: null,
            timeoutMs: options.timeoutMs ?? 20_000,
            onFailure: typeof options.onFailure === "function" ? options.onFailure : undefined,
            message: {
                id,
                uri: document.uri,
                text: document.getText(),
                version: document.version,
                maxProblems: options.maxProblems ?? 100,
                openDocuments: options.openDocuments ?? [],
                options: {
                    projectProgram: options.projectProgram !== false,
                    ignoredCodes: options.ignoredCodes,
                    reportImplicitAny: options.reportImplicitAny === true,
                },
            },
        };
        pending.set(id, entry);
        dispatch(instance, entry);
    });
}

export function stopCompilerWorker() {
    if (worker) {
        const instance = worker;
        worker = null;
        failPending();
        void instance.terminate().catch(() => undefined);
    }
}
