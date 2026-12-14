import { parseArkTS } from "./parser.js";
import { collectDocumentSymbols } from "./symbols.js";
// ─── Index Storage ──────────────────────────────────────────────────────────
const workspaceIndex = new Map();
/**
 * Get the workspace index entry for a URI.
 */
export function getWorkspaceIndexEntry(uri) {
    return workspaceIndex.get(uri);
}
/**
 * Get all workspace index entries.
 */
export function getAllWorkspaceIndexEntries() {
    return Array.from(workspaceIndex.values());
}
/**
 * Index a single document: parse it and store its symbols.
 */
export function indexDocument(document) {
    const tree = parseArkTS(document);
    if (!tree) {
        return;
    }
    const symbols = collectDocumentSymbols(document);
    workspaceIndex.set(document.uri, {
        uri: document.uri,
        symbols,
    });
}
/**
 * Index all currently open documents in the workspace.
 * Should be called on LSP initialization (onInitialized).
 * Returns the number of documents indexed.
 */
export function indexWorkspace(documents) {
    let count = 0;
    for (const doc of documents) {
        indexDocument(doc);
        count++;
    }
    return count;
}
/**
 * Remove a document from the workspace index.
 */
export function removeDocumentFromIndex(uri) {
    workspaceIndex.delete(uri);
}
/**
 * Clear the entire workspace index.
 */
export function clearWorkspaceIndex() {
    workspaceIndex.clear();
}
/**
 * Find a symbol by name across the entire workspace.
 * Returns all matching entries with their source URIs.
 */
export function findSymbolInWorkspace(name) {
    const results = [];
    const entries = Array.from(workspaceIndex.values());
    for (const entry of entries) {
        for (const symbol of entry.symbols) {
            if (symbol.name === name) {
                results.push({ uri: entry.uri, symbol });
            }
        }
    }
    return results;
}
//# sourceMappingURL=workspace-indexer.js.map