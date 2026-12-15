import { parentPort } from "node:worker_threads";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectCompilerDiagnostics } from "./arkts-compiler.js";

// Runs the DevEco TypeScript fork away from the language server thread: a program
// takes hundreds of milliseconds, which would otherwise stall typing.

parentPort?.on("message", (message) => {
    if (!message || message.type === "shutdown") {
        process.exit(0);
    }
    const { id, uri, text, version, maxProblems, options } = message;
    // Tell the client that this request is now running so its timeout starts
    // with the compile, not while it waits behind another file in the queue.
    parentPort.postMessage({ type: "start", id });
    try {
        const document = TextDocument.create(uri, "arkts", version ?? 1, text ?? "");
        const diagnostics = collectCompilerDiagnostics(document, maxProblems ?? 100, {
            ...(options ?? {}),
            openDocuments: message.openDocuments ?? [],
        });
        parentPort.postMessage({ id, diagnostics });
    } catch (error) {
        parentPort.postMessage({ id, diagnostics: [], error: String(error?.message ?? error) });
    }
});
