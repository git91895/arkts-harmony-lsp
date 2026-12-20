import { CompletionItemKind, SymbolKind, } from "vscode-languageserver/node.js";
import { findNodesByType, getDecoratorNames, getStructDeclarations, getTopLevelDeclarations, parseArkTS } from "./parser.js";
import { getEnclosingTypeContextAtPosition, getWordAtPosition, isPositionWithinRange, matchArktsTypeDeclaration } from "./text.js";
import { parseJson5Tree } from "./json5.js";
export function collectDocumentSymbols(document) {
    const parserDeclarations = extractTopLevelDeclarationsFromParser(document);
    if (parserDeclarations.length > 0) {
        return parserDeclarations.map((declaration) => createSymbol(document, declaration.lineIndex, declaration.line, declaration.name, declaration.kind, declaration.containerName));
    }
    return extractTopLevelDeclarations(document).map((declaration) => createSymbol(document, declaration.lineIndex, declaration.line, declaration.name, declaration.kind, declaration.containerName));
}
export function collectWorkspaceSymbols(documents, query) {
    const normalizedQuery = query.trim().toLowerCase();
    return documents
        .flatMap((document) => collectDocumentSymbols(document))
        .filter((symbol) => {
        if (!normalizedQuery) {
            return true;
        }
        return `${symbol.name} ${symbol.containerName ?? ""}`.toLowerCase().includes(normalizedQuery);
    })
        .slice(0, 100)
        .map((symbol) => ({
        name: symbol.name,
        kind: symbol.kind,
        location: symbol.location,
        containerName: symbol.containerName,
    }));
}
export function collectExportedSymbolLocations(document) {
    const result = new Map();
    const declarations = extractTopLevelDeclarationsFromParser(document);
    const sourceDeclarations = declarations.length > 0 ? declarations : extractTopLevelDeclarations(document);
    for (const declaration of sourceDeclarations) {
        if (!declaration.exported) {
            continue;
        }
        const location = createLocation(document, declaration.lineIndex, declaration.line, declaration.name);
        result.set(declaration.name, [...(result.get(declaration.name) ?? []), location]);
    }
    return result;
}
export function mapSymbolKindToCompletionKind(symbolKind) {
    switch (symbolKind) {
        case SymbolKind.Class:
            return CompletionItemKind.Class;
        case SymbolKind.Interface:
            return CompletionItemKind.Interface;
        case SymbolKind.Enum:
            return CompletionItemKind.Enum;
        case SymbolKind.Function:
            return CompletionItemKind.Function;
        case SymbolKind.Variable:
            return CompletionItemKind.Variable;
        case SymbolKind.TypeParameter:
            return CompletionItemKind.TypeParameter;
        default:
            return CompletionItemKind.Text;
    }
}
export function mapTypeMemberKindToCompletionKind(memberKind) {
    return memberKind === "method" ? CompletionItemKind.Method : CompletionItemKind.Field;
}
export function symbolKindLabel(symbolKind) {
    switch (symbolKind) {
        case SymbolKind.Class:
            return "Class";
        case SymbolKind.Interface:
            return "Interface";
        case SymbolKind.Enum:
            return "Enum";
        case SymbolKind.Function:
            return "Function";
        case SymbolKind.Variable:
            return "Variable";
        case SymbolKind.TypeParameter:
            return "Type";
        default:
            return "Symbol";
    }
}
export function displayDocumentName(uri) {
    return decodeURIComponent(uri.split("/").at(-1) ?? uri);
}
export function collectTypeMemberSymbols(document, typeName) {
    const parserMembers = collectTypeMemberSymbolsFromParser(document, typeName);
    if (parserMembers.length > 0) {
        return parserMembers;
    }
    const lines = document.getText().split(/\r?\n/u);
    const classIndex = lines.findIndex((line) => matchArktsTypeDeclaration(line)?.name === typeName);
    if (classIndex < 0) {
        return [];
    }
    const members = [];
    let braceDepth = 0;
    let bodyDepth = -1;
    let scopeStartLine = classIndex;
    let pendingDecorators = [];
    for (let lineIndex = classIndex; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex] ?? "";
        const trimmed = line.trim();
        if (bodyDepth > 0 && braceDepth === bodyDepth && trimmed) {
            const { body, decorators } = peelLeadingDecorators(trimmed);
            const effectiveDecorators = [...pendingDecorators, ...decorators];
            const decorator = effectiveDecorators.at(-1);
            if (body.length === 0 && effectiveDecorators.length > 0) {
                pendingDecorators = effectiveDecorators;
                continue;
            }
            const methodMatch = body.match(/^(?:public\s+|private\s+|protected\s+)?(static\s+)?([A-Za-z_]\w*)\s*\(/u);
            if (methodMatch && methodMatch[2] !== "constructor") {
                members.push({
                    name: methodMatch[2],
                    kind: "method",
                    location: createLocation(document, lineIndex, line, methodMatch[2]),
                    containerName: typeName,
                    declarationText: trimmed,
                    decorator,
                    scopeRange: {
                        start: { line: scopeStartLine, character: 0 },
                        end: { line: scopeStartLine, character: 0 },
                    },
                });
            }
            const propertyMatch = body.match(/^(?:public\s+|private\s+|protected\s+)?(static\s+)?(?:readonly\s+)?([A-Za-z_]\w*)\s*(?::|=)/u);
            if (propertyMatch) {
                members.push({
                    name: propertyMatch[2],
                    kind: "field",
                    location: createLocation(document, lineIndex, line, propertyMatch[2]),
                    containerName: typeName,
                    declarationText: trimmed,
                    decorator,
                    scopeRange: {
                        start: { line: scopeStartLine, character: 0 },
                        end: { line: scopeStartLine, character: 0 },
                    },
                });
            }
            pendingDecorators = [];
        }
        else if (bodyDepth > 0 && braceDepth === bodyDepth) {
            pendingDecorators = [];
        }
        for (const char of line) {
            if (char === "{") {
                braceDepth += 1;
                if (bodyDepth < 0) {
                    bodyDepth = braceDepth;
                    scopeStartLine = lineIndex;
                }
            }
            else if (char === "}") {
                if (bodyDepth > 0 && braceDepth === bodyDepth) {
                    const scopeRange = {
                        start: { line: scopeStartLine, character: 0 },
                        end: { line: lineIndex, character: line.length },
                    };
                    return dedupeTypeMembers(members).map((member) => ({
                        ...member,
                        scopeRange,
                    }));
                }
                braceDepth -= 1;
            }
        }
    }
    return dedupeTypeMembers(members);
}
export function findDocumentMemberSymbolAtPosition(document, position) {
    const enclosingType = getEnclosingTypeContextAtPosition(document, position);
    const word = getWordAtPosition(document, position);
    if (!enclosingType || !word) {
        return null;
    }
    const member = collectTypeMemberSymbols(document, enclosingType.name).find((candidate) => candidate.name === word);
    if (!member || !isPositionWithinRange(position, member.scopeRange)) {
        return null;
    }
    return member;
}
export function collectAllTypeMemberSymbols(document) {
    return collectDocumentSymbols(document)
        .filter((symbol) => symbol.kind === SymbolKind.Class)
        .flatMap((symbol) => collectTypeMemberSymbols(document, symbol.name));
}
export function typeMemberLabel(member) {
    if (member.kind === "method") {
        return "Method";
    }
    if (member.decorator) {
        return `${member.decorator.replace(/^./u, (value) => value.toUpperCase())} field`;
    }
    return "Field";
}
function extractTopLevelDeclarations(document) {
    const lines = document.getText().split(/\r?\n/u);
    const declarations = [];
    let pendingDecorators = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex] ?? "";
        const trimmed = line.trim();
        if (!trimmed) {
            pendingDecorators = [];
            continue;
        }
        const { body, decorators } = peelLeadingDecorators(trimmed);
        const effectiveDecorators = [...pendingDecorators, ...decorators];
        const declaration = parseTopLevelDeclaration(body, effectiveDecorators);
        if (declaration) {
            declarations.push({
                ...declaration,
                lineIndex,
                line,
            });
            pendingDecorators = [];
            continue;
        }
        if (body.length === 0 && decorators.length > 0) {
            pendingDecorators = decorators;
            continue;
        }
        pendingDecorators = [];
    }
    return declarations;
}
function peelLeadingDecorators(trimmedLine) {
    const decorators = [];
    let rest = trimmedLine;
    while (rest.startsWith("@")) {
        const match = rest.match(/^@([A-Za-z_]\w*)(?:\([^)]*\))?\s*/u);
        if (!match) {
            break;
        }
        decorators.push(match[1]);
        rest = rest.slice(match[0].length).trimStart();
    }
    return { body: rest, decorators };
}
function parseTopLevelDeclaration(body, decorators) {
    const containerName = decorators.at(-1);
    const exported = /^export\b/u.test(body);
    const patterns = [
        { regex: /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Class },
        { regex: /^(?:export\s+(?:default\s+)?)?struct\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Class },
        { regex: /^(?:export\s+(?:default\s+)?)?interface\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Interface },
        { regex: /^(?:export\s+(?:default\s+)?)?(?:const\s+)?enum\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Enum },
        { regex: /^(?:export\s+(?:default\s+)?)?type\s+([A-Za-z_]\w*)/u, kind: SymbolKind.TypeParameter },
        { regex: /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Function },
        { regex: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_]\w*)/u, kind: SymbolKind.Variable },
    ];
    for (const pattern of patterns) {
        const match = body.match(pattern.regex);
        if (!match) {
            continue;
        }
        return {
            name: match[1],
            kind: pattern.kind,
            containerName,
            exported,
        };
    }
    return null;
}
function createSymbol(document, lineIndex, line, name, kind, containerName) {
    const startCharacter = Math.max(line.indexOf(name), 0);
    return {
        name,
        kind,
        location: {
            uri: document.uri,
            range: {
                start: { line: lineIndex, character: startCharacter },
                end: { line: lineIndex, character: startCharacter + name.length },
            },
        },
        containerName,
    };
}
function createLocation(document, lineIndex, line, name) {
    const startCharacter = Math.max(line.indexOf(name), 0);
    return {
        uri: document.uri,
        range: {
            start: { line: lineIndex, character: startCharacter },
            end: { line: lineIndex, character: startCharacter + name.length },
        },
    };
}
function extractTopLevelDeclarationsFromParser(document) {
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const topLevel = getTopLevelDeclarations(tree);
    const declarations = [
        ...topLevel.structs.map((item) => ({
            name: item.name,
            kind: SymbolKind.Class,
            lineIndex: item.line,
            line: readLine(document, item.line),
            containerName: item.decorators.at(-1),
            exported: item.exported,
        })),
        ...topLevel.functions.map((item) => ({
            name: item.name,
            kind: SymbolKind.Function,
            lineIndex: item.line,
            line: readLine(document, item.line),
            exported: item.exported,
        })),
        ...topLevel.interfaces.map((item) => ({
            name: item.name,
            kind: SymbolKind.Interface,
            lineIndex: item.line,
            line: readLine(document, item.line),
            exported: item.exported,
        })),
        ...topLevel.variables.map((item) => ({
            name: item.name,
            kind: SymbolKind.Variable,
            lineIndex: item.line,
            line: readLine(document, item.line),
            exported: item.exported,
        })),
    ];
    for (const node of findNodesByType(tree, "class_declaration")) {
        if (!isParserTopLevelNode(node)) {
            continue;
        }
        declarations.push({
            name: findParserChildText(node, "type_identifier") ?? "",
            kind: SymbolKind.Class,
            lineIndex: node.startPosition.line,
            line: readLine(document, node.startPosition.line),
            containerName: getDecoratorNames(node).at(-1),
            exported: node.parent?.type === "export_statement",
        });
    }
    return declarations
        .filter((item) => item.name)
        .sort((left, right) => left.lineIndex - right.lineIndex || left.line.indexOf(left.name) - right.line.indexOf(right.name));
}
function collectTypeMemberSymbolsFromParser(document, typeName) {
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const candidateNodes = [
        ...findNodesByType(tree, "struct_declaration"),
        ...findNodesByType(tree, "class_declaration"),
    ];
    const targetNode = candidateNodes.find((node) => findParserChildText(node, "type_identifier") === typeName);
    if (!targetNode) {
        return [];
    }
    const classBody = targetNode.children.find((child) => child.type === "class_body");
    if (!classBody) {
        return [];
    }
    const scopeRange = {
        start: classBody.startPosition,
        end: classBody.endPosition,
    };
    const members = [];
    for (const child of classBody.children) {
        if (child.type === "public_field_definition") {
            const name = findParserChildText(child, "property_identifier");
            if (!name) {
                continue;
            }
            members.push({
                name,
                kind: "field",
                location: createLocation(document, child.startPosition.line, readLine(document, child.startPosition.line), name),
                containerName: typeName,
                declarationText: singleLine(child.text),
                decorator: getDecoratorNames(child).at(-1),
                scopeRange,
            });
            continue;
        }
        if (child.type === "method_definition") {
            const name = findParserChildText(child, "property_identifier");
            if (!name || name === "constructor") {
                continue;
            }
            members.push({
                name,
                kind: "method",
                location: createLocation(document, child.startPosition.line, readLine(document, child.startPosition.line), name),
                containerName: typeName,
                declarationText: singleLine(child.text),
                decorator: getDecoratorNames(child).at(-1),
                scopeRange,
            });
        }
    }
    return dedupeTypeMembers(members);
}
function isParserTopLevelNode(node) {
    return node.parent?.type === "program" || node.parent?.type === "export_statement";
}
function findParserChildText(node, type) {
    return node.children.find((child) => child.type === type)?.text ?? null;
}
function readLine(document, line) {
    return document.getText({
        start: { line, character: 0 },
        end: { line: line + 1, character: 0 },
    });
}
function singleLine(text) {
    return text.replace(/\s+/gu, " ").trim();
}
function dedupeTypeMembers(members) {
    const seen = new Set();
    return members.filter((member) => {
        const key = `${member.name}:${member.kind}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
// ─── Hierarchical Document Symbols ─────────────────────────────────────────
/**
 * Collect hierarchical document symbols where struct members are nested
 * as children under their parent struct.
 */
function hierarchicalMemberSymbols(node) {
    const children = [];
    const body = node.children.find((child) => child.type === "class_body" || child.type === "interface_body" || child.type === "enum_body" || child.type === "object_type");
    if (!body) {
        return children;
    }
    for (const child of body.children) {
        if (child.type === "method_definition" || child.type === "method_signature") {
            const nameNode = child.children.find((c) => c.type === "property_identifier");
            if (nameNode) {
                const decorators = getDecoratorNames(child);
                children.push({
                    name: nameNode.text,
                    detail: decorators.length > 0 ? decorators.join(", ") : "method",
                    kind: SymbolKind.Method,
                    range: { start: child.startPosition, end: child.endPosition },
                    selectionRange: {
                        start: child.startPosition,
                        end: { line: child.startPosition.line, character: child.startPosition.character + nameNode.text.length },
                    },
                });
            }
        }
        if (child.type === "public_field_definition" || child.type === "property_signature") {
            const nameNode = child.children.find((c) => c.type === "property_identifier");
            if (nameNode) {
                const decorators = getDecoratorNames(child);
                children.push({
                    name: nameNode.text,
                    detail: decorators.length > 0 ? decorators.join(", ") : "field",
                    kind: SymbolKind.Property,
                    range: { start: child.startPosition, end: child.endPosition },
                    selectionRange: {
                        start: child.startPosition,
                        end: { line: child.startPosition.line, character: child.startPosition.character + nameNode.text.length },
                    },
                });
            }
        }
        if (child.type === "property_identifier" || child.type === "enum_assignment") {
            const nameNode = child.type === "property_identifier"
                ? child
                : child.children.find((c) => c.type === "property_identifier") ?? child;
            children.push({
                name: nameNode.text,
                detail: "enum member",
                kind: SymbolKind.EnumMember,
                range: { start: child.startPosition, end: child.endPosition },
                selectionRange: {
                    start: nameNode.startPosition,
                    end: nameNode.endPosition,
                },
            });
        }
    }
    return children;
}

function hierarchicalTypeSymbol(node, kind) {
    const name = findParserChildText(node, "type_identifier") ?? findParserChildText(node, "identifier") ?? "";
    if (!name) {
        return null;
    }
    return {
        name,
        detail: getDecoratorNames(node).join(", "),
        kind,
        range: { start: node.startPosition, end: node.endPosition },
        selectionRange: {
            start: { line: node.startPosition.line, character: 0 },
            end: { line: node.startPosition.line, character: name.length },
        },
        children: hierarchicalMemberSymbols(node),
    };
}

export function collectHierarchicalDocumentSymbols(document) {
    if (document.uri.endsWith(".json5")) {
        return collectJson5DocumentSymbols(document);
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const result = [];
    const seen = new Set();
    const pushType = (node, kind) => {
        if (!isParserTopLevelNode(node)) {
            return;
        }
        const symbol = hierarchicalTypeSymbol(node, kind);
        if (!symbol) {
            return;
        }
        const key = `${symbol.kind}:${symbol.name}:${symbol.range.start.line}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        result.push(symbol);
    };
    for (const struct of getStructDeclarations(tree)) {
        pushType(struct.node, SymbolKind.Struct);
    }
    for (const node of findNodesByType(tree, "class_declaration")) {
        pushType(node, SymbolKind.Class);
    }
    for (const node of findNodesByType(tree, "interface_declaration")) {
        pushType(node, SymbolKind.Interface);
    }
    for (const node of findNodesByType(tree, "enum_declaration")) {
        pushType(node, SymbolKind.Enum);
    }
    return result.sort((left, right) => left.range.start.line - right.range.start.line);
}

function json5Range(document, start, end) {
    return { start: document.positionAt(start), end: document.positionAt(Math.max(start, end)) };
}

function json5Kind(node) {
    if (node.type === "object") {
        return SymbolKind.Object;
    }
    if (node.type === "array") {
        return SymbolKind.Array;
    }
    return SymbolKind.Property;
}

function json5Children(document, node) {
    if (node.type === "object") {
        return node.properties.map((property) => ({
            name: property.key,
            detail: property.value.type,
            kind: json5Kind(property.value),
            range: json5Range(document, property.keyStart, property.value.end),
            selectionRange: json5Range(document, property.keyStart, property.keyEnd),
            children: json5Children(document, property.value),
        }));
    }
    if (node.type === "array") {
        return node.items.map((item, index) => ({
            name: `[${index}]`,
            detail: item.type,
            kind: json5Kind(item),
            range: json5Range(document, item.start, item.end),
            selectionRange: json5Range(document, item.start, item.end),
            children: json5Children(document, item),
        }));
    }
    return [];
}

function collectJson5DocumentSymbols(document) {
    try {
        return json5Children(document, parseJson5Tree(document.getText()));
    } catch {
        return [];
    }
}
