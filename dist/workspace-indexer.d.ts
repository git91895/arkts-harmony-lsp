import { TextDocument } from "vscode-languageserver-textdocument";
import { collectDocumentSymbols } from "./symbols.js";
export type WorkspaceIndexEntry = {
    uri: string;
    symbols: ReturnType<typeof collectDocumentSymbols>;
};
/**
 * Get the workspace index entry for a URI.
 */
export declare function getWorkspaceIndexEntry(uri: string): WorkspaceIndexEntry | undefined;
/**
 * Get all workspace index entries.
 */
export declare function getAllWorkspaceIndexEntries(): WorkspaceIndexEntry[];
/**
 * Index a single document: parse it and store its symbols.
 */
export declare function indexDocument(document: TextDocument): void;
/**
 * Index all currently open documents in the workspace.
 * Should be called on LSP initialization (onInitialized).
 * Returns the number of documents indexed.
 */
export declare function indexWorkspace(documents: TextDocument[]): number;
/**
 * Remove a document from the workspace index.
 */
export declare function removeDocumentFromIndex(uri: string): void;
/**
 * Clear the entire workspace index.
 */
export declare function clearWorkspaceIndex(): void;
/**
 * Find a symbol by name across the entire workspace.
 * Returns all matching entries with their source URIs.
 */
export declare function findSymbolInWorkspace(name: string): Array<{
    uri: string;
    symbol: ReturnType<typeof collectDocumentSymbols>[number];
}>;
