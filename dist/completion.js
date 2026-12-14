import { CompletionItemKind } from "vscode-languageserver/node.js";
import { findNodesByType, parseArkTS } from "./parser.js";
import { collectDocumentSymbols, collectExportedSymbolLocations, collectTypeMemberSymbols, displayDocumentName, mapSymbolKindToCompletionKind, mapTypeMemberKindToCompletionKind, } from "./symbols.js";
import { collectImportBindings, getMemberAccessContextAtPosition, getNamedImportContextAtPosition } from "./text.js";
import { collectAvailableComponentNames } from "./component-resolver.js";
const arktsKeywords = [
    "import",
    "export",
    "struct",
    "class",
    "interface",
    "enum",
    "type",
    "extends",
    "implements",
    "function",
    "const",
    "let",
    "var",
    "if",
    "else",
    "for",
    "while",
    "return",
    "async",
    "await",
    // V1 decorators
    "@Entry",
    "@Component",
    "@State",
    "@Prop",
    "@Link",
    "@Watch",
    "@Provide",
    "@Consume",
    "@ObjectLink",
    "@Observed",
    "@Track",
    "@Builder",
    "@BuilderParam",
    // V2 decorators
    "@ComponentV2",
    "@Local",
    "@Param",
    "@Event",
    "@Monitor",
    "@Provider",
    "@Consumer",
    "@Computed",
    "@ObservedV2",
];
export function buildCompletionItems(documents, document, position) {
    const prefix = getCompletionPrefix(document, position).toLowerCase();
    const seen = new Set();
    const items = [];
    for (const keyword of arktsKeywords) {
        if (!prefix || keyword.toLowerCase().startsWith(prefix)) {
            items.push({
                label: keyword,
                kind: keyword.startsWith("@") ? CompletionItemKind.Property : CompletionItemKind.Keyword,
                detail: "ArkTS keyword",
            });
            seen.add(keyword);
        }
    }
    for (const item of buildArkTSBuildContextCompletionItems(document, position, prefix, documents)) {
        if (seen.has(item.label)) {
            continue;
        }
        items.push(item);
        seen.add(item.label);
    }
    for (const symbol of documents.flatMap((candidate) => collectDocumentSymbols(candidate))) {
        if (seen.has(symbol.name) || (prefix && !symbol.name.toLowerCase().startsWith(prefix))) {
            continue;
        }
        items.push({
            label: symbol.name,
            kind: mapSymbolKindToCompletionKind(symbol.kind),
            detail: symbol.containerName ? `Workspace symbol (${symbol.containerName})` : "Workspace symbol",
        });
        seen.add(symbol.name);
    }
    return items.slice(0, 100);
}
export function buildImportCompletionItems(specifiers) {
    return specifiers.map((specifier) => ({
        label: specifier,
        kind: CompletionItemKind.File,
        detail: "ArkTS module path",
        insertText: specifier,
    }));
}
export function buildNamedImportCompletionItems(document, position, targetDocument) {
    const context = getNamedImportContextAtPosition(document, position);
    if (!context) {
        return [];
    }
    const existingBindings = new Set(collectImportBindings(document).map((binding) => binding.importedName));
    return collectDocumentSymbols(targetDocument)
        .filter((symbol) => (collectExportedSymbolLocations(targetDocument).get(symbol.name) ?? []).length > 0)
        .filter((symbol) => !existingBindings.has(symbol.name) || symbol.name.startsWith(context.importedPrefix))
        .filter((symbol) => !context.importedPrefix || symbol.name.toLowerCase().startsWith(context.importedPrefix.toLowerCase()))
        .slice(0, 100)
        .map((symbol) => ({
        label: symbol.name,
        kind: mapSymbolKindToCompletionKind(symbol.kind),
        detail: `Export from ${displayDocumentName(targetDocument.uri)}`,
        insertText: symbol.name,
    }));
}
export function buildClassMemberCompletionItems(targetDocument, className, prefix = "", mode = "static") {
    return collectClassMembers(targetDocument, className, mode)
        .filter((member) => !prefix || member.name.toLowerCase().startsWith(prefix.toLowerCase()))
        .slice(0, 100)
        .map((member) => ({
        label: member.name,
        kind: member.kind,
        detail: member.detail,
        insertText: member.name,
    }));
}
export { getMemberAccessContextAtPosition };
function getCompletionPrefix(document, position) {
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 },
    });
    const safeCharacter = Math.min(position.character, line.length);
    let start = safeCharacter;
    while (start > 0 && /[@A-Za-z0-9_]/u.test(line[start - 1] ?? "")) {
        start -= 1;
    }
    return line.slice(start, safeCharacter);
}
function collectClassMembers(document, className, mode) {
    return collectTypeMemberSymbols(document, className)
        .filter((member) => {
        const isStatic = /\bstatic\b/u.test(member.declarationText);
        return isStatic === (mode === "static");
    })
        .map((member) => ({
        name: member.name,
        kind: mapTypeMemberKindToCompletionKind(member.kind),
        detail: member.decorator ? `@${member.decorator} field of ${className}` : `Member of ${className}`,
    }));
}
function buildArkTSBuildContextCompletionItems(document, position, prefix, projectDocuments = []) {
    if (!isInsideBuildMethod(document, position)) {
        return [];
    }
    const builtinComponents = ["Text", "Row", "Column", "Button", "Image", "List", "ForEach"];
    const items = [];
    // Built-in UI components
    for (const label of builtinComponents) {
        if (!prefix || label.toLowerCase().startsWith(prefix)) {
            items.push({
                label,
                kind: CompletionItemKind.Class,
                detail: "ArkTS UI component",
                insertText: label,
            });
        }
    }
    // Imported + local custom components
    if (projectDocuments.length > 0) {
        const available = collectAvailableComponentNames(document, projectDocuments);
        for (const comp of available) {
            if (!prefix || comp.name.toLowerCase().startsWith(prefix)) {
                items.push({
                    label: comp.name,
                    kind: CompletionItemKind.Class,
                    detail: comp.source === "imported" ? `Imported ${comp.isV2 ? "@ComponentV2" : "@Component"}` : `Local ${comp.isV2 ? "@ComponentV2" : "@Component"}`,
                    insertText: comp.name,
                });
            }
        }
    }
    return items;
}
function isInsideBuildMethod(document, position) {
    const tree = parseArkTS(document);
    if (!tree) {
        return false;
    }
    return findNodesByType(tree, "method_definition").some((node) => {
        const name = node.children.find((child) => child.type === "property_identifier")?.text;
        if (name !== "build") {
            return false;
        }
        return isWithinNode(position, node);
    });
}
function isWithinNode(position, node) {
    if (position.line < node.startPosition.line || position.line > node.endPosition.line) {
        return false;
    }
    if (position.line === node.startPosition.line && position.character < node.startPosition.character) {
        return false;
    }
    if (position.line === node.endPosition.line && position.character > node.endPosition.character) {
        return false;
    }
    return true;
}
//# sourceMappingURL=completion.js.map