#!/usr/bin/env node
import { createConnection, DidChangeConfigurationNotification, DidChangeWatchedFilesNotification, ProposedFeatures, } from "vscode-languageserver/node.js";
import { fileURLToPath } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { TextDocuments } from "vscode-languageserver";
import { buildCodeLenses, buildFoldingRanges, buildImportCompletionItems, buildClassMemberCompletionItems, buildLinkedRenameEdit, buildLinkedHover, buildNamedImportCompletionItems, buildInlayHints, buildSignatureHelp, buildSelectionRangeResponse, buildCompletionItems, buildCodeActions, buildRenameEdit, buildSemanticTokens, collectDiagnostics, collectDocumentSymbols, collectHierarchicalDocumentSymbols, collectRelativeImportDocumentLinks, collectExportedSymbolLocations, collectWorkspaceSymbols, findDefinitions, findDocumentHighlights, findLinkedReferences, findReferencesWithOptions, getImportBindingAtPosition, getImportContextAtPosition, getEnclosingTypeContextAtPosition, getMemberAccessContextAtPosition, getNamedImportContextAtPosition, prepareCallHierarchy, incomingCalls, outgoingCalls, prepareTypeHierarchy, supertypes, subtypes, } from "./core.js";
import { buildProjectContext, collectWorkspaceProjectContexts, listRelativeModuleSpecifiers, loadDocumentFromUri, resolveRelativeModule, } from "./project.js";
import { sdkDefinitionForDocument, componentAttributeCompletions, sdkHoverForDocument, componentSignatureHelp, listSdkModuleSpecifiers, clearSdkCaches, resolveSdkFile, } from "./sdk-resolver.js";
import { importSpecifierPrefix, listExportNames, listOhpmSpecifiers, resolveOhpmFile, unresolvedImportDiagnostics, } from "./harmony-project.js";
import { qualifiedCompletions, qualifiedDefinition, refineSdkLocation, sdkCallSignature, snippetForLocation, } from "./sdk-symbols.js";
import { collectPageDiagnostics } from "./page-diagnostics.js";
import { buildServerCapabilities } from "./server-capabilities.js";
import { indexWorkspace, indexDocument, removeDocumentFromIndex } from "./workspace-indexer.js";
const defaultSettings = { maxNumberOfProblems: 100 };
const globalSettings = defaultSettings;
const connection = createConnection(ProposedFeatures.all, process.stdin, process.stdout);
const documents = new TextDocuments(TextDocument);
let hasConfigurationCapability = false;
let hasWatchedFilesCapability = false;
connection.onInitialize((params) => {
    const capabilities = params.capabilities;
    hasConfigurationCapability = Boolean(capabilities.workspace?.configuration);
    hasWatchedFilesCapability = Boolean(capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration);
    return {
        capabilities: buildServerCapabilities(),
    };
});
connection.onInitialized(() => {
    if (hasConfigurationCapability) {
        connection.client.register(DidChangeConfigurationNotification.type, undefined);
    }
    // Index all already-open documents at startup
    const count = indexWorkspace(documents.all());
    if (count > 0) {
        connection.console.log(`arkts-lsp: indexed ${count} workspace documents`);
    }
    if (hasWatchedFilesCapability) {
        connection.client.register(DidChangeWatchedFilesNotification.type, {
            watchers: [
                { globPattern: "**/*.{ets,ts}" },
                { globPattern: "**/oh-package.json5" },
            ],
        });
    }
});
connection.onDidChangeWatchedFiles(() => {
    clearSdkCaches();
    indexWorkspace(documents.all());
    documents.all().forEach((document) => {
        void validateTextDocument(document);
    });
});
documents.onDidOpen(({ document }) => {
    indexDocument(document);
});
connection.onDidChangeConfiguration(() => {
    documents.all().forEach(validateTextDocument);
});
documents.onDidClose((event) => {
    connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
    removeDocumentFromIndex(event.document.uri);
});
documents.onDidChangeContent((change) => {
    indexDocument(change.document);
    void validateTextDocument(change.document);
});
connection.onHover(({ textDocument, position }) => {
    try {
        const document = loadDocumentFromUri(textDocument.uri, documents.all());
        if (!document) {
            return null;
        }
        const project = buildProjectContext(textDocument.uri, documents.all());
        const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
        const sdkHit = refineSdkLocation(sdkDefinitionForDocument(document.getText(), position, textDocument.uri))
            ?? qualifiedDefinition(document.getText(), position, fromFile);
        const sdkHover = snippetForLocation(sdkHit) ?? sdkHoverForDocument(document.getText(), position, textDocument.uri);
        if (sdkHover) {
            return sdkHover;
        }
        return buildLinkedHover(project.documents, document, position, (documentUri, specifier) => resolveRelativeModule(documentUri, specifier, project.documents));
    }
    catch (err) {
        connection.console.error(`hover error: ${String(err)}`);
        return null;
    }
});
connection.onDocumentSymbol(({ textDocument }) => {
    try {
        const document = loadDocumentFromUri(textDocument.uri, documents.all());
        if (!document) {
            return [];
        }
        return collectHierarchicalDocumentSymbols(document);
    }
    catch (err) {
        connection.console.error(`documentSymbol error: ${String(err)}`);
        return [];
    }
});
connection.onWorkspaceSymbol(({ query }) => {
    return collectWorkspaceProjectContexts(documents.all()).flatMap((context) => collectWorkspaceSymbols(context.documents, query));
});
connection.onDefinition(({ textDocument, position }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
    const sdkHit = refineSdkLocation(sdkDefinitionForDocument(document.getText(), position, textDocument.uri))
        ?? qualifiedDefinition(document.getText(), position, fromFile);
    if (sdkHit) {
        return [sdkHit];
    }
    const importContext = getImportContextAtPosition(document, position);
    if (importContext) {
        const target = resolveRelativeModule(textDocument.uri, importContext.specifier, project.documents);
        if (target) {
            return [
                {
                    uri: target.uri,
                    range: {
                        start: { line: 0, character: 0 },
                        end: { line: 0, character: 0 },
                    },
                },
            ];
        }
    }
    const importBinding = getImportBindingAtPosition(document, position);
    if (importBinding) {
        const target = resolveRelativeModule(textDocument.uri, importBinding.specifier, project.documents);
        if (target) {
            const exportedSymbols = collectExportedSymbolLocations(target).get(importBinding.importedName);
            if (exportedSymbols && exportedSymbols.length > 0) {
                return exportedSymbols;
            }
        }
    }
    return findDefinitions({
        document,
        documents: project.documents,
        symbols: project.documents.flatMap((candidate) => collectDocumentSymbols(candidate)),
    }, position);
});
connection.onReferences(({ textDocument, position, context }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    const linkedReferences = findLinkedReferences(project.documents, document, position, context.includeDeclaration ?? true, (documentUri, specifier) => resolveRelativeModule(documentUri, specifier, project.documents));
    if (linkedReferences.length > 0) {
        return linkedReferences;
    }
    return findReferencesWithOptions(project.documents, document, position, context.includeDeclaration ?? true);
});
connection.onDocumentHighlight(({ textDocument, position }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    return findDocumentHighlights(document, position);
});
connection.onDocumentLinks(({ textDocument }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    return collectRelativeImportDocumentLinks(document, (specifier) => resolveRelativeModule(textDocument.uri, specifier, project.documents));
});
connection.onSelectionRanges(({ textDocument, positions }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    return buildSelectionRangeResponse(document, positions);
});
connection.onFoldingRanges(({ textDocument }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    return buildFoldingRanges(document);
});
connection.onCodeLens((params) => {
    const document = loadDocumentFromUri(params.textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    return buildCodeLenses(document, params);
});
connection.languages.inlayHint.on(({ textDocument, range }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    return buildInlayHints(project.documents, document, range, (documentUri, specifier) => resolveRelativeModule(documentUri, specifier, project.documents));
});
connection.languages.semanticTokens.on(({ textDocument }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return { data: [] };
    }
    return buildSemanticTokens(document);
});
connection.onCodeAction(({ textDocument, context }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    return buildCodeActions(document, context.diagnostics);
});
connection.onCompletion(({ textDocument, position }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return [];
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
    const attributes = componentAttributeCompletions(document.getText(), position, textDocument.uri);
    if (attributes) {
        return attributes;
    }
    const qualified = qualifiedCompletions(document.getText(), position, fromFile);
    if (qualified) {
        return qualified;
    }
    const specifierPrefix = importSpecifierPrefix(document.getText(), position);
    if (specifierPrefix !== null && !specifierPrefix.startsWith(".")) {
        const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
        const labels = new Set([
            ...listSdkModuleSpecifiers(),
            ...(fromFile ? listOhpmSpecifiers(fromFile) : []),
        ]);
        const modules = [...labels]
            .filter((label) => label.startsWith(specifierPrefix))
            .sort()
            .map((label) => ({ label, kind: 9, insertText: label }));
        if (!specifierPrefix.startsWith("@")) {
            modules.push(...buildImportCompletionItems(listRelativeModuleSpecifiers(textDocument.uri, specifierPrefix, project.documents)));
        }
        if (modules.length > 0) {
            return modules;
        }
    }
    const memberAccessContext = getMemberAccessContextAtPosition(document, position);
    if (memberAccessContext) {
        if (memberAccessContext.receiver === "this") {
            const enclosingType = getEnclosingTypeContextAtPosition(document, position);
            if (enclosingType) {
                const items = buildClassMemberCompletionItems(document, enclosingType.name, memberAccessContext.prefix, "instance");
                if (items.length > 0) {
                    return items;
                }
            }
        }
        const importBinding = getImportBindingAtPosition(document, {
            line: memberAccessContext.range.start.line,
            character: memberAccessContext.range.start.character + memberAccessContext.receiver.length - 1,
        });
        if (importBinding) {
            const target = resolveRelativeModule(textDocument.uri, importBinding.specifier, project.documents);
            if (target) {
                const items = buildClassMemberCompletionItems(target, importBinding.importedName, memberAccessContext.prefix);
                if (items.length > 0) {
                    return items;
                }
            }
        }
        const localItems = buildClassMemberCompletionItems(document, memberAccessContext.receiver, memberAccessContext.prefix);
        if (localItems.length > 0) {
            return localItems;
        }
    }
    const namedImportContext = getNamedImportContextAtPosition(document, position);
    if (namedImportContext) {
        const target = resolveRelativeModule(textDocument.uri, namedImportContext.specifier, project.documents);
        if (target) {
            return buildNamedImportCompletionItems(document, position, target);
        }
        const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
        const external = resolveSdkFile(namedImportContext.specifier) || (fromFile ? resolveOhpmFile(fromFile, namedImportContext.specifier) : null);
        if (external) {
            const prefix = namedImportContext.importedPrefix ?? "";
            return listExportNames(external)
                .filter((name) => name.startsWith(prefix))
                .map((name) => ({ label: name, kind: 7, insertText: name }));
        }
    }
    const importContext = getImportContextAtPosition(document, position);
    if (importContext) {
        return buildImportCompletionItems(listRelativeModuleSpecifiers(textDocument.uri, importContext.specifier, project.documents));
    }
    return buildCompletionItems(project.documents, document, position);
});
connection.onRenameRequest(({ textDocument, position, newName }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return null;
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    const linkedEdit = buildLinkedRenameEdit(project.documents, document, position, newName, (documentUri, specifier) => resolveRelativeModule(documentUri, specifier, project.documents));
    if (linkedEdit) {
        return linkedEdit;
    }
    return buildRenameEdit(project.documents, document, position, newName);
});
connection.onSignatureHelp(({ textDocument, position }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return null;
    }
    const project = buildProjectContext(textDocument.uri, documents.all());
    const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
    const sdkSignature = componentSignatureHelp(document.getText(), position)
        ?? sdkCallSignature(document.getText(), position, fromFile);
    if (sdkSignature) {
        return sdkSignature;
    }
    return buildSignatureHelp(project.documents, document, position, (documentUri, specifier) => resolveRelativeModule(documentUri, specifier, project.documents));
});
// Call Hierarchy — use generic request handlers for broader version compatibility
connection.onRequest("textDocument/prepareCallHierarchy", (({ textDocument, position, }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document)
        return [];
    return prepareCallHierarchy(document, position);
}));
connection.onRequest("callHierarchy/incomingCalls", (({ item, }) => {
    return incomingCalls(item, documents.all());
}));
connection.onRequest("callHierarchy/outgoingCalls", (({ item, }) => {
    return outgoingCalls(item, documents.all());
}));
// Type Hierarchy
connection.onRequest("textDocument/prepareTypeHierarchy", (({ textDocument, position, }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document)
        return [];
    return prepareTypeHierarchy(document, position);
}));
connection.onRequest("typeHierarchy/supertypes", (({ item, }) => {
    return supertypes(item, documents.all());
}));
connection.onRequest("typeHierarchy/subtypes", (({ item, }) => {
    return subtypes(item, documents.all());
}));
async function validateTextDocument(textDocument) {
    const settings = await getDocumentSettings(textDocument.uri);
    const diagnostics = collectDiagnostics(textDocument, settings, documents.all());
    const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
    diagnostics.push(...unresolvedImportDiagnostics(textDocument.getText(), (specifier) => Boolean(resolveSdkFile(specifier) || (fromFile && resolveOhpmFile(fromFile, specifier)))));
    diagnostics.push(...collectPageDiagnostics(textDocument).map(({ severity, source, message, range }) => ({ severity, source, message, range })));
    connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
}
async function getDocumentSettings(_resource) {
    return globalSettings;
}
documents.listen(connection);
connection.listen();
//# sourceMappingURL=index.js.map