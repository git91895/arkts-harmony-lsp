#!/usr/bin/env node
import { createConnection, DidChangeConfigurationNotification, DidChangeWatchedFilesNotification, ProposedFeatures, } from "vscode-languageserver/node.js";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { TextDocuments } from "vscode-languageserver";
import { buildCodeLenses, buildFoldingRanges, buildImportCompletionItems, buildClassMemberCompletionItems, buildLinkedRenameEdit, buildLinkedHover, buildNamedImportCompletionItems, buildInlayHints, buildSignatureHelp, buildSelectionRangeResponse, buildCompletionItems, buildChainedCallCompletionItems, buildCodeActions, buildRenameEdit, buildSemanticTokens, collectDiagnostics, collectDocumentSymbols, collectHierarchicalDocumentSymbols, collectRelativeImportDocumentLinks, collectExportedSymbolLocations, collectWorkspaceSymbols, findDefinitions, findDocumentHighlights, findLinkedReferences, findReferencesWithOptions, getImportBindingAtPosition, getImportContextAtPosition, getEnclosingTypeContextAtPosition, getMemberAccessContextAtPosition, getNamedImportContextAtPosition, prepareCallHierarchy, incomingCalls, outgoingCalls, prepareTypeHierarchy, supertypes, subtypes, } from "./core.js";
import { buildProjectContext, collectWorkspaceProjectContexts, listRelativeModuleSpecifiers, loadDocumentFromUri, openCompilerDependents, resolveRelativeModule, invalidateProjectContextCache, } from "./project.js";
import { sdkDefinitionForDocument, componentAttributeCompletions, sdkHoverForDocument, componentSignatureHelp, listSdkModuleSpecifiers, clearSdkCaches, resolveSdkFile, } from "./sdk-resolver.js";
import { importSpecifierPrefix, listExportNames, listOhpmSpecifiers, resolveOhpmFile, unresolvedImportDiagnostics, } from "./harmony-project.js";
import { qualifiedCompletions, qualifiedDefinition, refineSdkLocation, sdkCallSignature, snippetForLocation, } from "./sdk-symbols.js";
import { collectPageDiagnostics } from "./page-diagnostics.js";
import { collectArkTSDiagnostics, collectArkUIStructureDiagnostics } from "./arkts-diagnostics.js";
import { collectTypeDiagnostics } from "./type-diagnostics.js";
import { compilerAvailable, setCompilerDocuments, usingBundledCompiler } from "./arkts-compiler.js";
import { requestCompilerDiagnostics, stopCompilerWorker } from "./compiler-client.js";
import { collectResourceDiagnostics, findResourceDefinition } from "./resource-diagnostics.js";
import { codeLinterAvailable, collectCodeLinterDiagnostics, clearCodeLinterCache } from "./code-linter.js";
import { collectPageRouteDiagnostics } from "./page-route-diagnostics.js";
import { collectUnusedImportDiagnostics } from "./unused-diagnostics.js";
import { collectProjectConfigDiagnostics } from "./project-config-diagnostics.js";
import { collectApiVersionDiagnostics } from "./api-version-diagnostics.js";
import { collectComponentArgumentDiagnostics } from "./component-args-diagnostics.js";
import { buildCreateMethodActions, buildMissingImportActions, buildOrganizeImportsAction, buildQuickFixActions, buildSuggestionActions } from "./code-actions.js";
import { collectProjectDiagnostics, findProjectRoot } from "./project-diagnostics.js";
import { findLocalDeclaration } from "./local-definition.js";
import { buildServerCapabilities } from "./server-capabilities.js";
import { formatArkTS, formatArkTSRange } from "./format.js";
import { indexWorkspace, indexDocument, removeDocumentFromIndex } from "./workspace-indexer.js";
import { clearParseCache } from "./parser.js";
const defaultSettings = { maxNumberOfProblems: 100, formatWidth: 120, formatForceBraces: true, compilerDiagnostics: true, codeLinter: true, projectProgram: true, projectDiagnostics: true, projectDiagnosticsLimit: 400, compilerIgnoredCodes: [1219, 2307, 2348, 2688, 2693, 2792], compilerReportImplicitAny: false };
const globalSettings = { ...defaultSettings };
const connection = createConnection(ProposedFeatures.all, process.stdin, process.stdout);
const documents = new TextDocuments(TextDocument);
let hasConfigurationCapability = false;
let hasWatchedFilesCapability = false;
let workspaceRootUri = null;

connection.onInitialize((params) => {
    workspaceRootUri = params.rootUri ?? null;
    const capabilities = params.capabilities;
    applySettings(params.initializationOptions);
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
    if (globalSettings.projectDiagnostics !== false) {
        setTimeout(() => {
            void runProjectDiagnostics();
        }, 3000).unref?.();
    }
    if (hasWatchedFilesCapability) {
        connection.client.register(DidChangeWatchedFilesNotification.type, {
            watchers: [
                { globPattern: "**/*.{ets,ts}" },
                { globPattern: "**/oh-package.json5" },
                { globPattern: "**/build-profile.json5" },
                { globPattern: "**/code-linter.json5" },
            ],
        });
    }
});
connection.onDidChangeWatchedFiles((params) => {
    clearSdkCaches();
    clearCodeLinterCache();
    invalidateProjectContextCache();
    indexWorkspace(documents.all());
    const changes = params?.changes ?? [];
    const projectConfigChanged = changes.some((change) =>
        /(?:^|\/)(?:build-profile|oh-package)\.json5$/u.test(change.uri));
    const sourceChanges = changes.filter((change) => /\.(ets|ts)$/u.test(change.uri));
    if (projectConfigChanged) {
        // Keep the previous compiler diagnostics until the new run finishes.
        // Clearing first blanks every open file while the worker is still busy.
        documents.all().forEach((document) => {
            scheduleCompilerRun(document, 300);
        });
    } else if (sourceChanges.length > 0) {
        const externalSourceChange = sourceChanges.some((change) => !documents.get(change.uri));
        if (externalSourceChange) {
            // A file outside the editor can affect open documents that import it.
            documents.all().forEach((document) => {
                scheduleCompilerRun(document, 300);
            });
        } else {
            // A save of an open file only needs that file and its open dependents;
            // recompiling every open document here caused a visible blanking of
            // all diagnostics on every save.
            const affected = new Set(sourceChanges.map((change) => change.uri));
            for (const uri of openCompilerDependents(documents.all(), affected)) {
                affected.add(uri);
            }
            documents.all().forEach((document) => {
                if (affected.has(document.uri)) {
                    scheduleCompilerRun(document, 300);
                }
            });
        }
    }
    const linterConfigChanged = changes.some((change) => /(?:^|\/)code-linter\.json5$/u.test(change.uri));
    if (linterConfigChanged) {
        codelinterResults.clear();
        documents.all().forEach((document) => {
            if (documentMatchesDisk(document)) {
                scheduleCodeLinterRun(document, 300);
            }
        });
    } else {
        for (const change of changes) {
            const document = documents.get(change.uri);
            if (!document) {
                continue;
            }
            codelinterResults.delete(change.uri);
            if (documentMatchesDisk(document)) {
                scheduleCodeLinterRun(document, 300);
            }
        }
    }
    documents.all().forEach((document) => {
        void validateTextDocument(document);
    });
});
documents.onDidOpen(({ document }) => {
    indexDocument(document);
    scheduleCompilerRun(document, 600);
    scheduleCodeLinterRun(document, 1500);
});
connection.onDidChangeConfiguration((change) => {
    const before = settingsSnapshot();
    applySettings(change?.settings);
    if (compilerSettingsChanged(before)) {
        cancelAllCompilerRuns();
        compilerResults.clear();
        documents.all().forEach((document) => {
            scheduleCompilerRun(document, 0);
        });
    }
    if (codeLinterSettingsChanged(before)) {
        cancelAllCodeLinterRuns();
        codelinterResults.clear();
        documents.all().forEach((document) => {
            if (documentMatchesDisk(document)) {
                scheduleCodeLinterRun(document, 0);
            }
        });
    }
    documents.all().forEach((document) => {
        void validateTextDocument(document);
    });
});
documents.onDidClose((event) => {
    connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
    removeDocumentFromIndex(event.document.uri);
    invalidateProjectContextCache();
    clearParseCache(event.document.uri);
    cancelCompilerRun(event.document.uri);
    compilerResults.delete(event.document.uri);
    cancelCodeLinterRun(event.document.uri);
    codelinterResults.delete(event.document.uri);
});
documents.onDidChangeContent((change) => {
    indexDocument(change.document);
    void validateTextDocument(change.document);
    scheduleCompilerRun(change.document, 700);
});
documents.onDidSave((event) => {
    scheduleCompilerRun(event.document, 0);
    scheduleCodeLinterRun(event.document, 0);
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
    const resourceDefinitions = findResourceDefinition(document, position);
    if (resourceDefinitions) {
        return resourceDefinitions;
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
    const definitions = findDefinitions({
        document,
        documents: project.documents,
        symbols: project.documents.flatMap((candidate) => collectDocumentSymbols(candidate)),
    }, position);
    if (definitions && definitions.length > 0) {
        return definitions;
    }
    const local = findLocalDeclaration(document, position);
    return local ? [local] : [];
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
    const diagnostics = context.diagnostics ?? [];
    const fromFile = document.uri.startsWith("file://") ? fileURLToPath(document.uri) : null;
    const projectRoot = fromFile
        ? findProjectRoot(fromFile) ?? (workspaceRootUri?.startsWith("file://") ? fileURLToPath(workspaceRootUri) : null)
        : null;
    const actions = [
        ...buildCodeActions(document, diagnostics),
        ...buildSuggestionActions(document, diagnostics),
        ...buildQuickFixActions(document, diagnostics),
        ...buildMissingImportActions(document, diagnostics, { documents: documents.all(), projectRoot }),
        ...buildCreateMethodActions(document, diagnostics),
    ];
    const wantsOrganize = (context.only ?? []).some((kind) => String(kind).startsWith("source"));
    if (wantsOrganize) {
        const organize = buildOrganizeImportsAction(document);
        if (organize) {
            actions.push(organize);
        }
    }
    return actions;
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
    const chained = buildChainedCallCompletionItems(document, position, documents.all());
    if (chained) {
        return chained;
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
connection.onDocumentFormatting(({ textDocument, options }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return null;
    }
    const text = document.getText();
    const formatted = formatArkTS(text, formattingOptions(options));
    if (formatted === text) {
        return [];
    }
    return [{
            range: { start: { line: 0, character: 0 }, end: document.positionAt(text.length) },
            newText: formatted,
        }];
});
connection.onDocumentRangeFormatting(({ textDocument, range, options }) => {
    const document = loadDocumentFromUri(textDocument.uri, documents.all());
    if (!document) {
        return null;
    }
    const edit = formatArkTSRange(document.getText(), formattingOptions(options), range);
    return edit ? [edit] : [];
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
    const diagnostics = [];
    const safe = (name, collect) => {
        try {
            return collect() ?? [];
        } catch (error) {
            connection.console.error(`arkts-lsp: ${name} failed: ${String(error)}`);
            return [];
        }
    };
    diagnostics.push(...safe("core diagnostics", () => collectDiagnostics(textDocument, settings, documents.all())));
    const fromFile = textDocument.uri.startsWith("file://") ? fileURLToPath(textDocument.uri) : null;
    const compilerUsable = compilerEnabled() && Boolean(fromFile) && /\.(ets|ts)$/u.test(fromFile)
        && textDocument.getText().length <= 400_000 && existsSync(fromFile);
    diagnostics.push(...safe("unresolved imports", () => unresolvedImportDiagnostics(textDocument.getText(), (specifier) => Boolean(resolveSdkFile(specifier) || (fromFile && resolveOhpmFile(fromFile, specifier))))));
    diagnostics.push(...safe("page diagnostics", () => collectPageDiagnostics(textDocument)
        .filter((item) => !compilerUsable || !item.message.startsWith("语法错误"))
        .map(({ severity, source, message, range }) => ({ severity, source, message, range }))));
    // The DevEco compiler reports the same arkts-* rules and the type errors with
    // the official wording, so the hand written approximations step aside when it
    // is available.
    if (compilerUsable) {
        // The compiler covers the arkts-* rules and the type errors; the ArkUI
        // structural checks (build(), @Entry pairing, @Styles placement, ...) are
        // IDE inspections and have to keep running here.
        diagnostics.push(...safe("ArkUI structure", () => collectArkUIStructureDiagnostics(textDocument, settings.maxNumberOfProblems)));
        if (usingBundledCompiler()) {
            // The bundled official compiler has no SDK declarations, so the
            // project-local type model still fills in unknown-member errors.
            diagnostics.push(...safe("built-in type checks", () => collectTypeDiagnostics(textDocument, settings.maxNumberOfProblems)));
        }
    } else {
        diagnostics.push(...safe("built-in ArkTS rules", () => collectArkTSDiagnostics(textDocument, settings.maxNumberOfProblems)));
        diagnostics.push(...safe("built-in type checks", () => collectTypeDiagnostics(textDocument, settings.maxNumberOfProblems)));
    }
    diagnostics.push(...safe("resources", () => collectResourceDiagnostics(textDocument, settings.maxNumberOfProblems)));
    diagnostics.push(...safe("routes", () => collectPageRouteDiagnostics(textDocument, settings.maxNumberOfProblems)));
    diagnostics.push(...safe("unused declarations", () => collectUnusedImportDiagnostics(textDocument, settings.maxNumberOfProblems)));
    diagnostics.push(...safe("project config", () => collectProjectConfigDiagnostics(textDocument, settings.maxNumberOfProblems)));
    diagnostics.push(...safe("API level", () => collectApiVersionDiagnostics(textDocument, settings.maxNumberOfProblems)));
    diagnostics.push(...safe("component arguments", () => collectComponentArgumentDiagnostics(textDocument, settings.maxNumberOfProblems)));
    const linted = codelinterResults.get(textDocument.uri);
    if (codeLinterEnabled() && linted && linted.version === textDocument.version) {
        diagnostics.push(...linted.diagnostics);
    }
    const compiled = compilerResults.get(textDocument.uri);
    if (compilerUsable && compiled && compiled.version === textDocument.version) {
        diagnostics.push(...compiled.diagnostics);
    }
    connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
}
const compilerResults = new Map();
const compilerTimers = new Map();
const codelinterResults = new Map();
const codelinterTimers = new Map();
function cancelAllCompilerRuns() {
    for (const timer of compilerTimers.values()) {
        clearTimeout(timer);
    }
    compilerTimers.clear();
}
function cancelAllCodeLinterRuns() {
    for (const timer of codelinterTimers.values()) {
        clearTimeout(timer);
    }
    codelinterTimers.clear();
}
function documentMatchesDisk(document) {
    if (!document.uri.startsWith("file://")) {
        return false;
    }
    try {
        return readFileSync(fileURLToPath(document.uri), "utf8") === document.getText();
    } catch {
        return false;
    }
}
function settingsSnapshot() {
    return {
        compilerDiagnostics: globalSettings.compilerDiagnostics,
        projectProgram: globalSettings.projectProgram,
        compilerIgnoredCodes: (globalSettings.compilerIgnoredCodes ?? []).join(","),
        compilerReportImplicitAny: globalSettings.compilerReportImplicitAny,
        codeLinter: globalSettings.codeLinter,
        maxNumberOfProblems: globalSettings.maxNumberOfProblems,
    };
}
function compilerSettingsChanged(before) {
    const after = settingsSnapshot();
    return before.compilerDiagnostics !== after.compilerDiagnostics
        || before.projectProgram !== after.projectProgram
        || before.compilerIgnoredCodes !== after.compilerIgnoredCodes
        || before.compilerReportImplicitAny !== after.compilerReportImplicitAny
        || before.maxNumberOfProblems !== after.maxNumberOfProblems;
}
function codeLinterSettingsChanged(before) {
    const after = settingsSnapshot();
    return before.codeLinter !== after.codeLinter
        || before.maxNumberOfProblems !== after.maxNumberOfProblems;
}
function compilerEnabled() {
    return globalSettings.compilerDiagnostics !== false && compilerAvailable();
}
function cancelCompilerRun(uri) {
    const timer = compilerTimers.get(uri);
    if (timer) {
        clearTimeout(timer);
        compilerTimers.delete(uri);
    }
}
function scheduleCompilerRun(document, delay = 700) {
    cancelCompilerRun(document.uri);
    if (!compilerEnabled()) {
        return;
    }
    const timer = setTimeout(() => {
        compilerTimers.delete(document.uri);
        const openDocuments = documents.all().map((item) => ({ uri: item.uri, text: item.getText() }));
        let failed = false;
        void requestCompilerDiagnostics(document, {
            maxProblems: globalSettings.maxNumberOfProblems,
            projectProgram: globalSettings.projectProgram !== false,
            ignoredCodes: globalSettings.compilerIgnoredCodes,
            reportImplicitAny: globalSettings.compilerReportImplicitAny === true,
            onFailure: () => {
                failed = true;
            },
            openDocuments,
        }).then((diagnostics) => {
            if (failed) {
                // Keep the previous result instead of replacing it with an empty
                // list; the worker has already been recycled for queued requests.
                return;
            }
            const latest = documents.get(document.uri);
            if (!latest || latest !== document || latest.version !== document.version) {
                // The document changed or closed while the compiler was running.
                return;
            }
            const previous = compilerResults.get(document.uri);
            if (previous && previous.version > document.version) {
                return;
            }
            compilerResults.set(document.uri, { version: document.version, diagnostics });
            void validateTextDocument(latest);
        });
    }, delay);
    compilerTimers.set(document.uri, timer);
}
setCompilerDocuments(() => documents.all());
function codeLinterEnabled() {
    return globalSettings.codeLinter !== false && codeLinterAvailable();
}
function cancelCodeLinterRun(uri) {
    const timer = codelinterTimers.get(uri);
    if (timer) {
        clearTimeout(timer);
        codelinterTimers.delete(uri);
    }
}
function scheduleCodeLinterRun(document, delay = 2500) {
    cancelCodeLinterRun(document.uri);
    if (!codeLinterEnabled() || !document.uri.startsWith("file://") || !/\.(ets|ts)$/u.test(document.uri)) {
        return;
    }
    const timer = setTimeout(() => {
        codelinterTimers.delete(document.uri);
        void collectCodeLinterDiagnostics(document, { maxProblems: globalSettings.maxNumberOfProblems })
            .then((diagnostics) => {
                const latest = documents.get(document.uri);
                if (!latest || latest !== document || latest.version !== document.version) {
                    return;
                }
                const previous = codelinterResults.get(document.uri);
                if (previous && previous.version > document.version) {
                    return;
                }
                codelinterResults.set(document.uri, { version: document.version, diagnostics });
                void validateTextDocument(latest);
            })
            .catch(() => undefined);
    }, delay);
    codelinterTimers.set(document.uri, timer);
}
function formattingOptions(options) {
    return {
        ...options,
        lineWidth: globalSettings.formatWidth,
        forceBraces: globalSettings.formatForceBraces,
    };
}
function applySettings(settings) {
    if (!settings || typeof settings !== "object") {
        return;
    }
    const source = settings.arkts && typeof settings.arkts === "object" ? settings.arkts : settings;
    const format = source.format && typeof source.format === "object" ? source.format : source;
    if (Number.isInteger(source.maxNumberOfProblems) && source.maxNumberOfProblems > 0) {
        globalSettings.maxNumberOfProblems = source.maxNumberOfProblems;
    }
    if (Number.isInteger(format.width) && format.width > 0) {
        globalSettings.formatWidth = format.width;
    }
    if (Number.isInteger(format.formatWidth) && format.formatWidth > 0) {
        globalSettings.formatWidth = format.formatWidth;
    }
    if (typeof format.forceBraces === "boolean") {
        globalSettings.formatForceBraces = format.forceBraces;
    }
    if (typeof format.formatForceBraces === "boolean") {
        globalSettings.formatForceBraces = format.formatForceBraces;
    }
    if (typeof source.compilerDiagnostics === "boolean") {
        globalSettings.compilerDiagnostics = source.compilerDiagnostics;
    }
    if (typeof source.codeLinter === "boolean") {
        globalSettings.codeLinter = source.codeLinter;
    }
    if (typeof source.projectProgram === "boolean") {
        globalSettings.projectProgram = source.projectProgram;
    }
    if (Array.isArray(source.compilerIgnoredCodes)) {
        globalSettings.compilerIgnoredCodes = source.compilerIgnoredCodes.filter((code) => Number.isInteger(code));
    }
    if (typeof source.compilerReportImplicitAny === "boolean") {
        globalSettings.compilerReportImplicitAny = source.compilerReportImplicitAny;
    }
    if (typeof source.projectDiagnostics === "boolean") {
        globalSettings.projectDiagnostics = source.projectDiagnostics;
    }
    if (typeof source.projectDiagnosticsLimit === "number") {
        globalSettings.projectDiagnosticsLimit = source.projectDiagnosticsLimit;
    }
}
async function getDocumentSettings(_resource) {
    return globalSettings;
}
connection.onExit(() => {
    stopCompilerWorker();
});
async function runProjectDiagnostics() {
    if (!workspaceRootUri?.startsWith("file://")) {
        return;
    }
    let root = null;
    try {
        root = findProjectRoot(fileURLToPath(workspaceRootUri));
    } catch {
        root = null;
    }
    if (!root) {
        return;
    }
    const checked = await collectProjectDiagnostics(root, {
        openUris: documents.all().map((document) => document.uri),
        limit: globalSettings.projectDiagnosticsLimit ?? 400,
        maxProblems: globalSettings.maxNumberOfProblems,
        onFile: (uri, diagnostics) => {
            connection.sendDiagnostics({ uri, diagnostics });
        },
    });
    connection.console.log(`arkts-lsp: project diagnostics for ${checked} closed files`);
}

documents.listen(connection);
connection.listen();
