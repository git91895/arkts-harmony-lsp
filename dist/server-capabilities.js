import { TextDocumentSyncKind } from "vscode-languageserver/node.js";
import { semanticTokenLegend } from "./semantic-tokens.js";
export function buildServerCapabilities() {
    return {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        documentLinkProvider: {
            resolveProvider: false,
        },
        renameProvider: {
            prepareProvider: false,
        },
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
        foldingRangeProvider: true,
        selectionRangeProvider: true,
        inlayHintProvider: true,
        codeActionProvider: {
            codeActionKinds: ["quickfix", "source.organizeImports"],
        },
        codeLensProvider: {},
        semanticTokensProvider: {
            legend: semanticTokenLegend,
            full: true,
        },
        completionProvider: {
            resolveProvider: false,
            triggerCharacters: [".", "@", ":"],
        },
        signatureHelpProvider: {
            triggerCharacters: ["(", ","],
        },
        documentFormattingProvider: true,
        documentRangeFormattingProvider: true,
        callHierarchyProvider: true,
        typeHierarchyProvider: true,
    };
}
//# sourceMappingURL=server-capabilities.js.map