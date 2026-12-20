import { DocumentHighlightKind, } from "vscode-languageserver/node.js";
import { findObjectLinkMembersByObservedType, findObservedTypeDefinitions, findObservedTypeDeclarationLocations, findObservedTypeNameAtPosition } from "./observed-links.js";
import { collectAllTypeMemberSymbols, collectDocumentSymbols, collectExportedSymbolLocations, findDocumentMemberSymbolAtPosition } from "./symbols.js";
import { collectImportContexts, collectImportBindings, collectWordLocations, getImportBindingAtPosition, getWordAtPosition, isPositionWithinRange, locationKey, } from "./text.js";
import { lookupImportedComponent, resolveImportedComponents } from "./component-resolver.js";
import { lookupImportedBuilder, resolveImportedBuilders } from "./builder-resolver.js";
import { loadDocumentFromUri } from "./project.js";
export function findDefinitions({ document, symbols, documents }, position) {
    const member = findDocumentMemberSymbolAtPosition(document, position);
    if (member) {
        if (member.decorator === "Consume" && documents) {
            const providerDefinitions = documents
                .filter((candidate) => candidate.uri !== document.uri)
                .flatMap((candidate) => collectAllTypeMemberSymbols(candidate))
                .filter((candidate) => candidate.name === member.name && candidate.decorator === "Provide")
                .map((candidate) => candidate.location);
            if (providerDefinitions.length > 0) {
                return providerDefinitions;
            }
        }
        if (member.decorator === "ObjectLink" && documents) {
            const observedDefinitions = findObservedTypeDefinitions(documents, member.declarationText);
            if (observedDefinitions.length > 0) {
                return observedDefinitions;
            }
        }
        return [member.location];
    }
    const word = getWordAtPosition(document, position);
    if (!word) {
        return [];
    }
    // Check if the word is an imported component — resolve to its definition file
    if (documents && documents.length > 0) {
        const importedComponents = resolveImportedComponents(document, documents);
        const imported = lookupImportedComponent(word, importedComponents);
        if (imported) {
            const targetDoc = documents.find((d) => d.uri === imported.targetUri)
                ?? loadDocumentFromUri(imported.targetUri, documents);
            if (targetDoc) {
                // Find the struct declaration location in the target document
                const targetSymbol = collectDocumentSymbols(targetDoc).find((s) => s.name === imported.structName);
                if (targetSymbol) {
                    return [targetSymbol.location];
                }
                return [{ uri: imported.targetUri, range: { start: { line: imported.targetLine, character: 0 }, end: { line: imported.targetLine, character: 0 } } }];
            }
        }
        // Check if the word is an imported @Builder function — resolve to its definition file
        const importedBuilders = resolveImportedBuilders(document, documents);
        const importedBuilder = lookupImportedBuilder(word, importedBuilders);
        if (importedBuilder) {
            const targetDoc = documents.find((d) => d.uri === importedBuilder.targetUri)
                ?? loadDocumentFromUri(importedBuilder.targetUri, documents);
            if (targetDoc) {
                const targetSymbol = collectDocumentSymbols(targetDoc).find((s) => s.name === importedBuilder.importedName);
                if (targetSymbol) {
                    return [targetSymbol.location];
                }
                // Fallback: return position at the target line
                return [{ uri: importedBuilder.targetUri, range: { start: { line: importedBuilder.targetLine, character: 0 }, end: { line: importedBuilder.targetLine, character: 0 } } }];
            }
        }
    }
    const matches = symbols.filter((symbol) => symbol.name === word);
    const sameDocumentMatches = matches.filter((symbol) => symbol.location.uri === document.uri);
    return [...sameDocumentMatches, ...matches.filter((symbol) => symbol.location.uri !== document.uri)].map((symbol) => symbol.location);
}
export function findReferences(documents, document, position) {
    return findReferencesWithOptions(documents, document, position, true);
}
export function findReferencesWithOptions(documents, document, position, includeDeclaration) {
    const member = findDocumentMemberSymbolAtPosition(document, position);
    if (member) {
        if (member.decorator === "Provide" || member.decorator === "Consume") {
            const linkedMembers = documents.flatMap((candidate) => collectAllTypeMemberSymbols(candidate))
                .filter((candidate) => candidate.name === member.name)
                .filter((candidate) => candidate.decorator === "Provide" || candidate.decorator === "Consume");
            const references = dedupeLocations(linkedMembers.flatMap((candidate) => collectScopedWordLocationsByMember(documents, candidate)));
            return includeDeclaration ? references : references.filter((location) => locationKey(location) !== locationKey(member.location));
        }
        if (member.decorator === "ObjectLink") {
            const references = dedupeLocations([
                ...findObservedTypeDefinitions(documents, member.declarationText),
                ...collectScopedWordLocations(document, member.name, member.scopeRange),
            ]);
            return includeDeclaration ? references : references.filter((location) => locationKey(location) !== locationKey(member.location));
        }
        const references = collectScopedWordLocations(document, member.name, member.scopeRange);
        return includeDeclaration ? references : references.filter((location) => locationKey(location) !== locationKey(member.location));
    }
    const observedTypeName = findObservedTypeNameAtPosition(document, position);
    if (observedTypeName) {
        const declarations = findObservedTypeDeclarationLocations(documents, observedTypeName);
        const declarationKeys = new Set(declarations.map((location) => locationKey(location)));
        const references = dedupeLocations([
            ...declarations,
            ...findObjectLinkMembersByObservedType(documents, observedTypeName).flatMap((member) => collectScopedWordLocationsByMember(documents, member)),
        ]);
        return includeDeclaration ? references : references.filter((location) => !declarationKeys.has(locationKey(location)));
    }
    const word = getWordAtPosition(document, position);
    if (!word) {
        return [];
    }
    const references = documents.flatMap((candidate) => collectWordLocations(candidate, word));
    if (includeDeclaration) {
        return references;
    }
    const declarationKeys = new Set(documents
        .flatMap((candidate) => collectDocumentSymbols(candidate))
        .filter((symbol) => symbol.name === word)
        .map((symbol) => locationKey(symbol.location)));
    return references.filter((location) => !declarationKeys.has(locationKey(location)));
}
export function findLinkedReferences(documents, document, position, includeDeclaration, resolveImportTarget) {
    const target = resolveLinkedReferenceTarget(documents, document, position, resolveImportTarget);
    if (!target) {
        return [];
    }
    const references = dedupeLocations([
        ...collectWordLocations(target.exportedDocument, target.exportedName),
        ...documents.flatMap((candidate) => collectLinkedImportReferences(candidate, target, resolveImportTarget)),
    ]);
    if (includeDeclaration) {
        return references;
    }
    const declarationKeys = new Set((collectExportedSymbolLocations(target.exportedDocument).get(target.exportedName) ?? []).map((location) => locationKey(location)));
    return references.filter((location) => !declarationKeys.has(locationKey(location)));
}
export function findDocumentHighlights(document, position) {
    const word = getWordAtPosition(document, position);
    return word
        ? collectWordLocations(document, word).map((location) => ({ range: location.range, kind: DocumentHighlightKind.Text }))
        : [];
}
export function collectRelativeImportDocumentLinks(document, resolveImportTarget) {
    return collectImportContexts(document)
        .filter((context) => context.specifier.startsWith("."))
        .flatMap((context) => {
        const target = resolveImportTarget(context.specifier);
        return target && !target.uri.endsWith(".d.ts") ? [{ range: context.range, target: target.uri }] : [];
    });
}
const renameKeywords = new Set([
    "import", "export", "struct", "class", "interface", "enum", "type", "extends", "implements",
    "function", "const", "let", "var", "if", "else", "for", "while", "return", "async", "await",
]);
export function prepareRename(document, position) {
    const word = getWordAtPosition(document, position);
    if (!word || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(word) || renameKeywords.has(word)) {
        return null;
    }
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 },
    });
    const safeCharacter = Math.min(position.character, line.length);
    let start = safeCharacter;
    while (start > 0 && /[A-Za-z0-9_]/u.test(line[start - 1] ?? "")) {
        start -= 1;
    }
    return {
        range: {
            start: { line: position.line, character: start },
            end: { line: position.line, character: start + word.length },
        },
        placeholder: word,
    };
}
export function buildRenameEdit(documents, document, position, newName) {
    const member = findDocumentMemberSymbolAtPosition(document, position);
    if (member) {
        const trimmedName = newName.trim();
        if (!trimmedName || member.name === trimmedName) {
            return null;
        }
        const changes = {};
        if (member.decorator === "Provide" || member.decorator === "Consume") {
            const linkedMembers = documents.flatMap((candidate) => collectAllTypeMemberSymbols(candidate))
                .filter((candidate) => candidate.name === member.name)
                .filter((candidate) => candidate.decorator === "Provide" || candidate.decorator === "Consume");
            for (const linkedMember of linkedMembers) {
                addEdits(changes, linkedMember.location.uri, collectScopedWordLocationsByMember(documents, linkedMember), trimmedName);
            }
            return Object.keys(changes).length > 0 ? { changes: dedupeTextEdits(changes) } : null;
        }
        addEdits(changes, document.uri, collectScopedWordLocations(document, member.name, member.scopeRange), trimmedName);
        return Object.keys(changes).length > 0 ? { changes: dedupeTextEdits(changes) } : null;
    }
    const observedTypeName = findObservedTypeNameAtPosition(document, position);
    if (observedTypeName) {
        const trimmedName = newName.trim();
        if (!trimmedName || observedTypeName === trimmedName) {
            return null;
        }
        const changes = {};
        for (const declaration of findObservedTypeDeclarationLocations(documents, observedTypeName)) {
            const declarationDocument = documents.find((candidate) => candidate.uri === declaration.uri);
            if (declarationDocument) {
                addEdits(changes, declaration.uri, collectWordLocations(declarationDocument, observedTypeName), trimmedName);
            }
        }
        for (const linkedMember of findObjectLinkMembersByObservedType(documents, observedTypeName)) {
            const linkedDocument = documents.find((candidate) => candidate.uri === linkedMember.location.uri);
            if (linkedDocument) {
                addEdits(changes, linkedDocument.uri, collectScopedWordLocations(linkedDocument, observedTypeName, linkedMember.scopeRange), trimmedName);
            }
        }
        return Object.keys(changes).length > 0 ? { changes: dedupeTextEdits(changes) } : null;
    }
    const oldName = getWordAtPosition(document, position);
    if (!oldName || !newName.trim() || oldName === newName) {
        return null;
    }
    const changes = {};
    for (const candidate of documents) {
        addEdits(changes, candidate.uri, collectWordLocations(candidate, oldName), newName);
    }
    return Object.keys(changes).length > 0 ? { changes } : null;
}
export function buildLinkedRenameEdit(documents, document, position, newName, resolveImportTarget) {
    const trimmedName = newName.trim();
    if (!trimmedName) {
        return null;
    }
    const importBinding = getImportBindingAtPosition(document, position);
    if (importBinding && importBinding.importedName !== importBinding.localName) {
        return buildAliasRenameEdit(document, importBinding, position, trimmedName);
    }
    const target = resolveLinkedReferenceTarget(documents, document, position, resolveImportTarget);
    if (!target || target.exportedName === trimmedName) {
        return null;
    }
    const changes = {};
    addEdits(changes, target.exportedDocument.uri, collectWordLocations(target.exportedDocument, target.exportedName), trimmedName);
    for (const candidate of documents) {
        const bindings = collectImportBindings(candidate).filter((binding) => {
            const targetDocument = resolveImportTarget(candidate.uri, binding.specifier);
            return targetDocument?.uri === target.exportedDocument.uri && binding.importedName === target.exportedName;
        });
        for (const binding of bindings) {
            addEdits(changes, candidate.uri, [{ uri: candidate.uri, range: binding.range }], trimmedName);
            if (binding.localName === binding.importedName) {
                addEdits(changes, candidate.uri, collectWordLocations(candidate, binding.localName), trimmedName);
            }
        }
    }
    return Object.keys(changes).length > 0 ? { changes: dedupeTextEdits(changes) } : null;
}
export function resolveLinkedReferenceTarget(documents, document, position, resolveImportTarget) {
    const bindingAtPosition = getImportBindingAtPosition(document, position);
    if (bindingAtPosition) {
        const targetDocument = resolveImportTarget(document.uri, bindingAtPosition.specifier);
        if (targetDocument) {
            return { exportedName: bindingAtPosition.importedName, exportedDocument: targetDocument };
        }
    }
    const word = getWordAtPosition(document, position);
    if (!word) {
        return null;
    }
    const importedBinding = collectImportBindings(document).find((binding) => binding.localName === word);
    if (importedBinding) {
        const targetDocument = resolveImportTarget(document.uri, importedBinding.specifier);
        if (targetDocument) {
            return { exportedName: importedBinding.importedName, exportedDocument: targetDocument };
        }
    }
    const exportedLocations = collectExportedSymbolLocations(document).get(word) ?? [];
    if (exportedLocations.some((location) => isPositionWithinRange(position, location.range))) {
        return { exportedName: word, exportedDocument: document };
    }
    const importedDocuments = documents.filter((candidate) => collectImportBindings(candidate).some((binding) => {
        const targetDocument = resolveImportTarget(candidate.uri, binding.specifier);
        return targetDocument?.uri === document.uri && binding.importedName === word;
    }));
    return importedDocuments.length > 0 && exportedLocations.length > 0 ? { exportedName: word, exportedDocument: document } : null;
}
function collectLinkedImportReferences(document, target, resolveImportTarget) {
    return collectImportBindings(document)
        .filter((binding) => {
        const resolvedTarget = resolveImportTarget(document.uri, binding.specifier);
        return resolvedTarget?.uri === target.exportedDocument.uri && binding.importedName === target.exportedName;
    })
        .flatMap((binding) => collectWordLocations(document, binding.localName));
}
function buildAliasRenameEdit(document, binding, position, newName) {
    const currentName = isPositionWithinRange(position, binding.range) ? binding.localName : getWordAtPosition(document, position);
    if (!currentName || currentName === newName) {
        return null;
    }
    const changes = {};
    addEdits(changes, document.uri, collectWordLocations(document, binding.localName), newName);
    return Object.keys(changes).length > 0 ? { changes: dedupeTextEdits(changes) } : null;
}
function addEdits(changes, uri, locations, newText) {
    if (locations.length === 0) {
        return;
    }
    changes[uri] = [
        ...(changes[uri] ?? []),
        ...locations.map((location) => ({ range: location.range, newText })),
    ];
}
function collectScopedWordLocations(document, word, scopeRange) {
    return collectWordLocations(document, word).filter((location) => isPositionWithinRange(location.range.start, scopeRange));
}
function collectScopedWordLocationsByMember(documents, member) {
    const document = documents.find((candidate) => candidate.uri === member.location.uri);
    if (!document) {
        return [member.location];
    }
    return collectScopedWordLocations(document, member.name, member.scopeRange);
}
function dedupeLocations(locations) {
    const seen = new Set();
    return locations.filter((location) => {
        const key = locationKey(location);
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
function dedupeTextEdits(changes) {
    return Object.fromEntries(Object.entries(changes).map(([uri, edits]) => {
        const seen = new Set();
        const uniqueEdits = edits.filter((edit) => {
            const key = `${uri}:${edit.range.start.line}:${edit.range.start.character}:${edit.range.end.line}:${edit.range.end.character}:${edit.newText}`;
            if (seen.has(key)) {
                return false;
            }
            seen.add(key);
            return true;
        });
        return [uri, uniqueEdits];
    }));
}
