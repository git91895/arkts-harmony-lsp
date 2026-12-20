import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { CompletionItemKind } from "vscode-languageserver/node.js";
import { findNodesByType, parseArkTS } from "./parser.js";
import { collectDocumentSymbols, collectExportedSymbolLocations, collectTypeMemberSymbols, displayDocumentName, mapSymbolKindToCompletionKind, mapTypeMemberKindToCompletionKind, } from "./symbols.js";
import { collectImportBindings, getMemberAccessContextAtPosition, getNamedImportContextAtPosition } from "./text.js";
import { collectAvailableComponentNames } from "./component-resolver.js";
import { baseTypeName, inferredTypes, typeAt, typeConstraints, typeTexts } from "./inferred-types.js";
import { containerMethods, elementType } from "./type-text.js";
import { resolveMemberChain } from "./member-types.js";
import { sdkEnumMembers } from "./sdk-resolver.js";
import { membersFromFile, sdkTypeMembers } from "./sdk-type-members.js";
import { listSdkComponentFiles, resolveSdkFile, sdkComponentDir } from "./sdk-resolver.js";
import { diskCache, sdkStamp } from "./disk-cache.js";
import { sdkImportFor } from "./sdk-imports.js";
import { findExportedSymbol, resolveOhpmFile } from "./harmony-project.js";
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
    const enumItems = buildEnumMemberCompletionItems(document, position);
    if (enumItems) {
        return enumItems;
    }
    const memberItems = buildTypedMemberCompletionItems(document, position, documents);
    if (memberItems) {
        return memberItems;
    }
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
    for (const item of buildLocalCompletionItems(document, position, prefix, seen)) {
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
// Enum member completion: `FontWeight.` / `Mode.` resolve to the declared members.
export function buildEnumMemberCompletionItems(document, position) {
    const text = document.getText();
    const before = text.slice(0, document.offsetAt(position));
    const match = /([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)?$/u.exec(before);
    if (!match) {
        return null;
    }
    const name = match[1];
    const prefix = match[2] ?? "";
    let members = localEnumMembers(document, name);
    if (!members) {
        members = sdkEnumMembers(name);
    }
    if (!members) {
        return null;
    }
    const needle = prefix.toLowerCase();
    return [...members]
        .filter((member) => !needle || member.toLowerCase().startsWith(needle))
        .sort()
        .map((member) => ({
        label: member,
        kind: 20,
        detail: `enum ${name}`,
        insertText: member,
    }));
}

function localEnumMembers(document, name) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    for (const node of findNodesByType(tree, "enum_declaration")) {
        const named = node.children.find((child) => child.type === "identifier");
        if (named?.text !== name) {
            continue;
        }
        const body = node.children.find((child) => child.type === "enum_body");
        const members = new Set();
        for (const member of body?.children ?? []) {
            const identifier = member.type === "property_identifier" || member.type === "identifier"
                ? member
                : member.children.find((child) => child.type === "property_identifier" || child.type === "identifier");
            if (identifier) {
                members.add(identifier.text);
            }
        }
        return members;
    }
    return null;
}

// Variables, parameters and members visible at the cursor.
export function buildLocalCompletionItems(document, position, prefix = "", seen = new Set()) {
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const offset = document.offsetAt(position);
    const names = new Map();
    const add = (node, kind, detail) => {
        if (!node || seen.has(node.text) || names.has(node.text)) {
            return;
        }
        names.set(node.text, { label: node.text, kind, detail, insertText: node.text });
    };
    const contains = (node) => {
        const start = document.offsetAt(node.startPosition);
        const end = document.offsetAt(node.endPosition);
        return start <= offset && offset <= end;
    };
    const addDeclarations = (node) => {
        if (node.type === "lexical_declaration" || node.type === "variable_declaration") {
            for (const declarator of node.children) {
                if (declarator.type === "variable_declarator" && declarator.children[0]?.type === "identifier") {
                    add(declarator.children[0], 6, "variable");
                }
            }
        }
        if (node.type === "public_field_definition" || node.type === "method_definition") {
            const named = node.children.find((child) => child.type === "property_identifier");
            if (named) {
                add(named, node.type === "method_definition" ? 2 : 5, "member");
            }
        }
        if (["function_declaration", "class_declaration", "interface_declaration", "enum_declaration", "struct_declaration", "type_alias_declaration"].includes(node.type)) {
            const named = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
            if (named) {
                add(named, node.type === "function_declaration" ? 3 : 7, "declaration");
            }
        }
    };
    const visit = (node) => {
        if (!contains(node)) {
            return;
        }
        // Declarations of an enclosing scope are visible even though the cursor
        // is outside of them.
        if (node.type === "statement_block" || node.type === "program" || node.type === "class_body") {
            for (const child of node.children) {
                addDeclarations(child);
            }
        }
        if (["function_declaration", "function_expression", "method_definition", "arrow_function", "generator_function_declaration"].includes(node.type)) {
            const parameters = node.children.find((child) => child.type === "formal_parameters");
            for (const parameter of parameters?.children ?? []) {
                add(parameter.children.find((child) => child.type === "identifier"), 3, "parameter");
            }
        }
        if (node.type === "catch_clause") {
            add(node.children.find((child) => child.type === "identifier"), 6, "variable");
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    const needle = prefix.toLowerCase();
    return [...names.values()]
        .filter((item) => !needle || item.label.toLowerCase().startsWith(needle))
        .slice(0, 100);
}

// `this.client.` / `point.` complete the members of the declared local type.
let componentReturnTypes = null;

function componentMethodReturnType(name) {
    if (!componentReturnTypes) {
        const stamp = sdkStamp(sdkComponentDir() ?? "");
        componentReturnTypes = diskCache(`component-return-types:v2:${stamp}`, buildComponentReturnTypes);
    }
    return componentReturnTypes.get(name) ?? null;
}

function buildComponentReturnTypes() {
    const index = new Map();
    for (const file of listSdkComponentFiles()) {
        let text;
        try {
            text = readFileSync(file, "utf8");
        } catch {
            continue;
        }
        for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*:\s*([A-Za-z_$][\w$]*)/gu)) {
            if (!index.has(match[1])) {
                index.set(match[1], match[2]);
            }
        }
    }
    return index;
}

export function buildChainedCallCompletionItems(document, position, documents = []) {
    const text = document.getText();
    const before = text.slice(0, document.offsetAt(position));
    const texts = typeTexts(document);
    // `map.get('k').`, `list[0].`, `list.at(0).`
    const methodCall = /([A-Za-z_$][\w$]*)\.(get|at|pop|shift|find|valueAt)\([^)]*\)\.([A-Za-z_$][\w$]*)?$/u.exec(before);
    if (methodCall) {
        const element = elementType(texts.get(methodCall[1]));
        if (element) {
            return memberItemsForType(element, methodCall[3] ?? "", document, documents);
        }
    }
    const indexAccess = /([A-Za-z_$][\w$]*)\[[^\]]*\]\.([A-Za-z_$][\w$]*)?$/u.exec(before);
    if (indexAccess) {
        const element = elementType(texts.get(indexAccess[1]));
        if (element) {
            return memberItemsForType(element, indexAccess[2] ?? "", document, documents);
        }
    }
    const match = /((?:this\.)?([A-Za-z_$][\w$]*))\([^()]*\)\.([A-Za-z_$][\w$]*)?$/u.exec(before);
    if (!match) {
        return null;
    }
    const receiver = match[1];
    const name = match[2];
    const prefix = (match[3] ?? "").toLowerCase();
    let typeName = null;
    if (receiver.startsWith("this.")) {
        typeName = componentMethodReturnType(name);
    } else {
        const tree = parseArkTS(document);
        if (tree) {
            for (const node of findNodesByType(tree, "function_declaration", "method_definition")) {
                const named = node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
                if (named?.text !== name) {
                    continue;
                }
                const annotation = node.children.find((child) => child.type === "type_annotation");
                const identifier = annotation && [...identifiersOf(annotation)].filter((item) => !PRIMITIVE_TYPES.has(item)).pop();
                if (identifier) {
                    typeName = identifier;
                    break;
                }
            }
        }
    }
    if (!typeName) {
        return null;
    }
    return memberItemsForType(typeName, prefix, document, documents);
}

function memberItemsForType(typeName, prefix, document, documents) {
    const needle = prefix.toLowerCase();
    const localTree = parseArkTS(document);
    const localMembers = localTree ? membersOfType(localTree, typeName) : null;
    let members = localMembers ?? membersOfTypeAcross(documents, typeName) ?? sdkTypeMembers(typeName) ?? qualifiedSdkMembers(document, typeName);
    if (!members && localTree) {
        // A type parameter is usable through its `extends` constraint.
        const constraint = typeConstraints(localTree).get(typeName);
        if (constraint) {
            members = membersOfType(localTree, constraint) ?? membersOfTypeAcross(documents, constraint) ?? sdkTypeMembers(constraint);
        }
    }
    if (!members) {
        return null;
    }
    return [...members.entries()]
        .filter(([member]) => !needle || member.toLowerCase().startsWith(needle))
        .map(([member, kind]) => ({
        label: member,
        kind,
        detail: `member of ${typeName}`,
        insertText: member,
    }));
}

function identifiersOf(node) {
    const found = [];
    if (node.type === "type_identifier") {
        found.push(node.text);
    }
    for (const child of node.children ?? []) {
        found.push(...identifiersOf(child));
    }
    return found;
}

export function buildTypedMemberCompletionItems(document, position, documents = []) {
    const scope = documents.length > 0 ? documents : [document];
    const text = document.getText();
    const before = text.slice(0, document.offsetAt(position));
    const match = /((?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\.([A-Za-z_$][\w$]*)?$/u.exec(before)
        ?? /(this\.[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)?$/u.exec(before);
    if (!match) {
        return null;
    }
    const receiver = match[1];
    const prefix = match[2] ?? "";
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const inferred = inferredTypes(document, scope, (uri, specifier) => resolveTarget(uri, specifier, scope));
    const segments = receiver.split(".");
    const baseName = segments[0] === "this" ? segments[1] : segments[0];
    const rest = segments[0] === "this" ? segments.slice(2) : segments.slice(1);
    const rawBase = typeAt(document, baseName, position) ?? inferred.get(baseName);
    let finalType = rawBase ?? null;
    if (finalType && rest.length > 0) {
        finalType = resolveMemberChain(scope, finalType, rest);
    }
    const typeName = baseTypeName(finalType);
    if (!typeName) {
        return null;
    }
    const needle = prefix.toLowerCase();
    const rawType = finalType ?? typeTexts(document).get(baseName);
    const container = rawType ? containerMethods(rawType) : null;
    if (container) {
        return [...container.entries()]
            .filter(([name]) => !needle || name.toLowerCase().startsWith(needle))
            .map(([name, kind]) => ({ label: name, kind, detail: `member of ${rawType}`, insertText: name }));
    }
    return memberItemsForType(typeName, prefix, document, scope);
}

const PRIMITIVE_TYPES = new Set(["string", "number", "boolean", "void", "null", "undefined", "any", "unknown", "never", "object"]);

function localTypeName(tree, receiver) {
    return declaredTypeOf(tree, receiver);
}

function typeAnnotationText(node) {
    const annotation = node.children.find((child) => child.type === "type_annotation");
    if (!annotation) {
        return null;
    }
    return annotation.getText ? annotation.getText() : null;
}

function qualifiedSdkMembers(document, typeName) {
    const text = document.getText();
    const seen = new Set();
    for (const match of text.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/gu)) {
        const specifier = match[2];
        if (!specifier.startsWith("@") || seen.has(specifier)) {
            continue;
        }
        seen.add(specifier);
        try {
            const file = resolveSdkFile(specifier);
            if (!file) {
                continue;
            }
            const source = readFileSync(file, "utf8");
            if (!new RegExp(`(?:class|interface|type)\\s+${typeName}\\b`, "u").test(source)) {
                continue;
            }
            const members = membersFromFile(file, typeName);
            if (members) {
                return members;
            }
        } catch {
            continue;
        }
    }
    return null;
}

function typeAnnotationName(node) {
    const annotation = node.children.find((child) => child.type === "type_annotation");
    if (!annotation) {
        return null;
    }
    const identifiers = [];
    const collect = (current) => {
        if (current.type === "type_identifier") {
            identifiers.push(current.text);
        }
        for (const child of current.children ?? []) {
            collect(child);
        }
    };
    collect(annotation);
    // `Client | undefined` -> Client, `common.UIAbilityContext` -> UIAbilityContext.
    return identifiers.filter((name) => !PRIMITIVE_TYPES.has(name)).pop() ?? null;
}

function resolveTarget(uri, specifier, documents) {
    if (!uri.startsWith("file://")) {
        return null;
    }
    if (!specifier.startsWith(".")) {
        try {
            const resolved = resolveOhpmFile(fileURLToPath(uri), specifier);
            if (!resolved) {
                return null;
            }
            const open = documents.find((document) => document.uri === pathToFileURL(resolved).toString());
            return open ?? TextDocument.create(pathToFileURL(resolved).toString(), "arkts", 0, readFileSync(resolved, "utf8"));
        } catch {
            return null;
        }
    }
    const wanted = targetUri(uri, specifier);
    for (const document of documents) {
        if (document.uri === wanted || document.uri === `${wanted}.ets` || document.uri === `${wanted}.ts`) {
            return document;
        }
    }
    try {
        const target = targetUri(uri, specifier);
        const file = fileURLToPath(target);
        for (const extension of ["", ".ets", ".ts", "/index.ets"]) {
            const candidate = file + extension;
            if (existsSync(candidate)) {
                return TextDocument.create(target, "arkts", 0, readFileSync(candidate, "utf8"));
            }
        }
    } catch {
        return null;
    }
    return null;
}

function targetUri(uri, specifier) {
    return new URL(specifier, uri).toString();
}

function declaredTypeOf(tree, receiver) {
    const [head, field] = receiver.startsWith("this.") ? ["this", receiver.slice(5)] : [receiver, null];
    let found = null;
    const walk = (node) => {
        if (found) {
            return;
        }
        if (field === null && (node.type === "variable_declarator" || node.type === "required_parameter" || node.type === "optional_parameter")) {
            const name = node.children.find((child) => child.type === "identifier");
            if (name?.text === head) {
                found = typeAnnotationName(node);
            }
        }
        if (field !== null && node.type === "public_field_definition") {
            const name = node.children.find((child) => child.type === "property_identifier");
            if (name?.text === field) {
                found = typeAnnotationName(node);
            }
        }
        for (const child of node.children) {
            walk(child);
        }
    };
    walk(tree.rootNode);
    return found;
}

function membersOfTypeAcross(documents, typeName) {
    for (const candidate of documents) {
        const candidateTree = parseArkTS(candidate);
        const members = candidateTree ? membersOfType(candidateTree, typeName) : null;
        if (members) {
            return members;
        }
    }
    return null;
}

function membersOfType(tree, typeName, seen = new Set()) {
    if (seen.has(typeName)) {
        return null;
    }
    seen.add(typeName);
    const members = new Map();
    for (const node of findNodesByType(tree, "interface_declaration", "class_declaration", "struct_declaration", "enum_declaration", "type_alias_declaration")) {
        const name = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
        if (name?.text !== typeName) {
            continue;
        }
        const heritage = node.children.find((child) => /heritage|extends/u.test(child.type));
        for (const base of heritage?.children ?? []) {
            const baseName = base.type === "identifier" || base.type === "type_identifier" ? base.text : base.children?.find((child) => child.type === "identifier" || child.type === "type_identifier")?.text;
            if (!baseName) {
                continue;
            }
            const inherited = membersOfType(tree, baseName, seen);
            for (const [name, kind] of inherited ?? []) {
                members.set(name, kind);
            }
        }
        const body = node.children.find((child) => /_body$/u.test(child.type))
            ?? node.children.find((child) => child.type === "object_type");
        for (const member of body?.children ?? []) {
            const identifier = member.type === "property_identifier"
                ? member
                : member.children?.find((child) => child.type === "property_identifier");
            if (!identifier) {
                continue;
            }
            const kind = /method/u.test(member.type) ? 2 : member.type === "public_field_definition" ? 5 : 10;
            members.set(identifier.text, kind);
        }
        return members;
    }
    return null;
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

function declarationSnippet(file, name) {
    const found = findExportedSymbol(file, name);
    let source = "";
    try {
        source = readFileSync(found?.file ?? file, "utf8");
    } catch {
        return null;
    }
    const lines = source.split(/\r?\n/u);
    if (found) {
        const snippet = [];
        for (let i = found.line; i < Math.min(lines.length, found.line + 8); i += 1) {
            snippet.push(lines[i]);
            if (lines[i].includes("{") || lines[i].includes(";") || (i > found.line && lines[i].trim() === "")) {
                break;
            }
        }
        return snippet.join("\n").trim().slice(0, 700);
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const line = lines.find((candidate) => new RegExp(`\\b${escaped}\\b`, "u").test(candidate));
    return line ? line.trim().slice(0, 700) : null;
}

export function resolveCompletionItem(item, documents = []) {
    if (!item || item.documentation) {
        return item;
    }
    const label = String(item.label ?? "");
    const lines = [];
    if (item.detail) {
        lines.push(item.detail);
    }
    const uri = item.data?.uri;
    const document = uri ? documents.find((candidate) => candidate.uri === uri) : null;
    const local = (document ? [document] : documents)
        .flatMap((candidate) => collectDocumentSymbols(candidate).map((symbol) => ({ candidate, symbol })))
        .find((entry) => entry.symbol.name === label);
    if (local) {
        const lineText = local.candidate.getText({
            start: { line: local.symbol.location.range.start.line, character: 0 },
            end: { line: local.symbol.location.range.start.line + 1, character: 0 },
        }).trim();
        if (lineText) {
            lines.push("```arkts\n" + lineText + "\n```");
        }
        lines.push(`Defined in \`${displayDocumentName(local.candidate.uri)}\``);
    }
    const sdk = label ? sdkImportFor(label) : null;
    if (sdk) {
        lines.push(`Exported by \`${sdk.specifier}\``);
        const file = resolveSdkFile(sdk.specifier);
        const snippet = file ? declarationSnippet(file, label) : null;
        if (snippet) {
            lines.push("```typescript\n" + snippet + "\n```");
        }
    }
    if (lines.length === 0) {
        return item;
    }
    return {
        ...item,
        documentation: {
            kind: "markdown",
            value: lines.join("\n\n"),
        },
    };
}
