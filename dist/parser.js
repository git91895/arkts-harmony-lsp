import Parser from "tree-sitter";
import ArkTSModule from "tree-sitter-arkts";
const parser = new Parser();
parser.setLanguage(ArkTSModule.ArkTS);
const parseCache = new Map();
const MAX_PARSE_CACHE = 128;
function rememberParse(cacheKey, entry) {
    parseCache.delete(cacheKey);
    parseCache.set(cacheKey, entry);
    while (parseCache.size > MAX_PARSE_CACHE) {
        parseCache.delete(parseCache.keys().next().value);
    }
}
export function clearParseCache(uri) {
    if (uri) {
        parseCache.delete(uri);
    }
    else {
        parseCache.clear();
    }
}
function contentHash(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    return hash;
}
/**
 * Apply LSP text document content changes to the cached tree for incremental re-parsing.
 * Must be called BEFORE parseArkTS() with the updated document.
 * @param uri - The document URI
 * @param changes - The content change events from the LSP
 * @param oldSource - The document text BEFORE the changes
 */
export function applyDocumentEdit(uri, changes, oldSource) {
    const cached = parseCache.get(uri);
    if (!cached?.rawTree) {
        return; // No cached tree — will fall back to full parse
    }
    const lines = oldSource.split("\n");
    for (const change of changes) {
        // Full content change (no range) — can't do incremental, invalidate rawTree
        if (!change.range) {
            cached.rawTree = null;
            return;
        }
        const { start, end } = change.range;
        // Convert LSP Position to byte offset
        const startIndex = positionToOffset(lines, start.line, start.character);
        const oldEndIndex = positionToOffset(lines, end.line, end.character);
        const newEndIndex = startIndex + change.text.length;
        // Convert LSP Position to tree-sitter Point (row, column)
        const startPosition = { row: start.line, column: start.character };
        const oldEndPosition = { row: end.line, column: end.character };
        // Compute new end position from the inserted text
        const newLines = change.text.split("\n");
        const newEndPosition = newLines.length === 1
            ? { row: start.line, column: start.character + change.text.length }
            : { row: start.line + newLines.length - 1, column: newLines[newLines.length - 1].length };
        cached.rawTree.edit({
            startIndex,
            oldEndIndex,
            newEndIndex,
            startPosition,
            oldEndPosition,
            newEndPosition,
        });
        // Update lines for subsequent edits (apply changes to our local copy)
        const before = oldSource.substring(0, startIndex);
        const after = oldSource.substring(oldEndIndex);
        const updatedSource = before + change.text + after;
        lines.splice(0, lines.length, ...updatedSource.split("\n"));
        // Note: oldSource can't be reassigned in a const context, but we track via lines array
        // For multi-edit, we need to update oldSource — use a mutable reference
        applyDocumentEdit._lastSource = updatedSource;
    }
}
function positionToOffset(lines, line, character) {
    let offset = 0;
    for (let i = 0; i < line && i < lines.length; i++) {
        offset += lines[i].length + 1; // +1 for newline
    }
    if (line < lines.length) {
        offset += Math.min(character, lines[line].length);
    }
    return offset;
}
// ─── Parse ──────────────────────────────────────────────────────────────────
// tree-sitter-arkts 0.3 models an ArkUI component as a plain call until it has a
// children block, and it names the struct body `struct_body`. The rest of this
// server was written against the older node names, so the wrapped tree is adapted
// back: `component_statement` / `style_statement` / `class_body`.
function adaptTree(root, source) {
    const buildComponent = (node, ui) => {
        node.type = "component_statement";
        const children = [];
        let pendingName = null;
        for (const child of node.children) {
            if (child.type === "property_identifier") {
                pendingName = child;
                continue;
            }
            if (pendingName && child.type === "arguments") {
                children.push(makeStyleStatement(pendingName, child, source, node));
                pendingName = null;
                continue;
            }
            if (child.type === "arkui_children") {
                child.type = "statement_block";
                adaptChildren(child, ui, source);
                children.push(child);
                continue;
            }
            adaptNode(child, ui, source);
            children.push(child);
        }
        node.children = children;
        for (const child of children) {
            child.parent = node;
        }
        return node;
    };
    const adaptNode = (node, ui, source) => {
        if (node.type === "struct_body") {
            node.type = "class_body";
        }
        if (node.type === "arkui_children") {
            node.type = "statement_block";
        }
        adaptChildren(node, ui, source);
        if (node.type === "class_body") {
            hoistMemberDecorators(node);
        }
        return node;
    };
    const adaptChildren = (node, ui, source) => {
        const childUi = ui || isUiContainer(node);
        const next = [];
        for (const child of node.children) {
            const replacement = adaptChild(child, childUi, source);
            if (replacement) {
                next.push(replacement);
            }
        }
        node.children = next;
        for (const child of next) {
            child.parent = node;
        }
    };
    const adaptChild = (child, ui, source) => {
        if (child.type === "expression_statement") {
            const [first, ...rest] = child.children;
            if (first && first.type === "arkui_component_expression") {
                const component = buildComponent(first, true);
                component.children.push(...rest);
                for (const extra of rest) {
                    extra.parent = component;
                }
                return component;
            }
            if (first && first.type === "call_expression" && ui) {
                first.type = "component_statement";
                first.children.push(...rest);
                for (const extra of rest) {
                    extra.parent = first;
                }
                adaptNode(first, ui, source);
                return first;
            }
        }
        return adaptNode(child, ui, source);
    };
    root.children = root.children.map((child) => adaptChild(child, false, source) ?? child);
    for (const child of root.children) {
        child.parent = root;
    }
}
// 0.3 keeps a method decorator as a sibling inside the body; the older tree kept
// it on the member, which is what the rest of the server expects.
function hoistMemberDecorators(body) {
    const members = [];
    let pending = [];
    for (const child of body.children) {
        if (child.type === "decorator") {
            pending.push(child);
            continue;
        }
        if (pending.length > 0 && (child.type === "method_definition" || child.type === "public_field_definition")) {
            child.children.unshift(...pending);
            for (const decorator of pending) {
                decorator.parent = child;
            }
            pending = [];
        } else if (pending.length > 0) {
            members.push(...pending);
            pending = [];
        }
        members.push(child);
    }
    members.push(...pending);
    body.children = members;
    for (const child of members) {
        child.parent = body;
    }
}

function makeStyleStatement(nameNode, argumentsNode, source, parent) {
    return {
        type: "style_statement",
        text: `${nameNode.text}${argumentsNode.text}`,
        startPosition: nameNode.startPosition,
        endPosition: argumentsNode.endPosition,
        children: [
            {
                type: "identifier",
                synthetic: true,
                text: nameNode.text,
                startPosition: nameNode.startPosition,
                endPosition: nameNode.endPosition,
                children: [],
                parent: null,
            },
            argumentsNode,
        ],
        parent,
    };
}
function isUiContainer(node) {
    if (node.type === "component_statement" || node.type === "arkui_component_expression") {
        return true;
    }
    if (node.type === "method_definition") {
        return node.children.find((child) => child.type === "property_identifier")?.text === "build";
    }
    return false;
}
export function parseArkTS(document) {
    const source = document.getText();
    if (!source.trim()) {
        return null;
    }
    // Return cached tree if document version and content haven't changed
    const cacheKey = document.uri;
    const cached = parseCache.get(cacheKey);
    const hash = contentHash(source);
    if (cached && cached.version === document.version && cached.contentHash === hash) {
        parseCache.delete(cacheKey);
        parseCache.set(cacheKey, cached);
        return cached.tree;
    }
    // Full re-parse (incremental path handled by parseArkTSIncremental)
    const rawTree = parser.parse(source);
    const rootNode = wrapNode(rawTree.rootNode, source, null);
    adaptTree(rootNode, source);
    const result = {
        rootNodeType: rawTree.rootNode.type,
        rootNode,
        document,
    };
    rememberParse(cacheKey, { version: document.version, contentHash: hash, tree: result, rawTree });
    return result;
}
/**
 * Incremental re-parse using an edited raw tree.
 * Call applyDocumentEdit() first to update the cached tree's positions,
 * then call this function to re-parse only the changed regions.
 * Falls back to parseArkTS() if no edited tree is available.
 */
export function parseArkTSIncremental(document) {
    const source = document.getText();
    if (!source.trim()) {
        return null;
    }
    const cacheKey = document.uri;
    const cached = parseCache.get(cacheKey);
    const hash = contentHash(source);
    // Exact cache hit
    if (cached && cached.version === document.version && cached.contentHash === hash) {
        parseCache.delete(cacheKey);
        parseCache.set(cacheKey, cached);
        return cached.tree;
    }
    // If we have a rawTree that was edited via applyDocumentEdit, do incremental parse
    if (cached?.rawTree) {
        const rawTree = parser.parse(source, cached.rawTree);
        const rootNode = wrapNode(rawTree.rootNode, source, null);
        adaptTree(rootNode, source);
        const result = {
            rootNodeType: rawTree.rootNode.type,
            rootNode,
            document,
        };
        rememberParse(cacheKey, { version: document.version, contentHash: hash, tree: result, rawTree });
        return result;
    }
    // Fallback to full parse
    return parseArkTS(document);
}
export function findNodesByType(tree, ...types) {
    const wanted = new Set(types);
    const matches = [];
    walk(tree.rootNode, (node) => {
        if (wanted.has(node.type)) {
            matches.push(node);
        }
    });
    return matches;
}
export function getDecoratorNames(node) {
    const decorators = [];
    for (const child of node.children) {
        if (child.type === "decorator") {
            const name = getDecoratorName(child);
            if (name) {
                decorators.push(name);
            }
        }
    }
    if (!node.parent) {
        return decorators;
    }
    const siblingDecorators = [];
    const index = node.parent.children.indexOf(node);
    for (let pointer = index - 1; pointer >= 0; pointer -= 1) {
        const sibling = node.parent.children[pointer];
        if (sibling.type !== "decorator") {
            break;
        }
        const name = getDecoratorName(sibling);
        if (name) {
            siblingDecorators.unshift(name);
        }
    }
    return [...siblingDecorators, ...decorators];
}
export function getStructDeclarations(tree) {
    // Normal path: direct struct_declaration nodes
    const directResults = findNodesByType(tree, "struct_declaration").map((node) => ({
        name: findChildText(node, "type_identifier") ?? "",
        decorators: getDecoratorNames(node),
        exported: isExportedNode(node),
        line: node.startPosition.line,
        node,
    }));
    if (directResults.length > 0) {
        return directResults;
    }
    // Recovery path: struct declaration may be buried inside ERROR nodes
    // When tree-sitter-arkts triggers heavy ERROR recovery, struct names may
    // appear as "identifier" nodes rather than "type_identifier"
    const results = [];
    // Search both type_identifier and identifier nodes
    const candidateNodes = [
        ...findNodesByType(tree, "type_identifier"),
        ...findNodesByType(tree, "identifier"),
    ];
    for (const ident of candidateNodes) {
        // Check if this identifier appears after "struct" keyword in source
        const sourceLine = tree.document.getText().split(/\r?\n/u)[ident.startPosition.line] ?? "";
        const beforeIdent = sourceLine.slice(0, ident.startPosition.character).trimEnd();
        if (!beforeIdent.endsWith("struct")) {
            continue;
        }
        // Avoid duplicate: skip if already found with same name at same line
        if (results.some((r) => r.name === ident.text && r.line === ident.startPosition.line)) {
            continue;
        }
        // Find the enclosing node (might be ERROR)
        let enclosingNode = ident.parent;
        while (enclosingNode && enclosingNode.type !== "struct_declaration" && enclosingNode !== tree.rootNode) {
            enclosingNode = enclosingNode.parent;
        }
        const name = ident.text;
        const decorators = [];
        // Collect leading decorators from the enclosing node or its siblings
        if (enclosingNode) {
            for (const child of enclosingNode.children) {
                if (child === ident || child.startPosition.line > ident.startPosition.line) {
                    break;
                }
                if (child.type === "decorator") {
                    const decoName = child.children.find((c) => c.type === "identifier")?.text;
                    if (decoName) {
                        decorators.push(decoName);
                    }
                }
            }
        }
        results.push({
            name,
            decorators,
            exported: false,
            line: ident.startPosition.line,
            node: enclosingNode ?? ident,
        });
    }
    return results;
}
export function getClassDeclarations(tree) {
    const classNodes = findNodesByType(tree, "class_declaration");
    return classNodes.map((node) => ({
        name: findChildText(node, "type_identifier") ?? "",
        decorators: getDecoratorNames(node),
        exported: isExportedNode(node),
        line: node.startPosition.line,
        node,
    }));
}
export function getBuilderFunctions(tree) {
    // 1) @Builder methods inside structs (method_definition)
    const methodBuilders = findNodesByType(tree, "method_definition")
        .filter((node) => getDecoratorNames(node).includes("Builder"))
        .map((node) => ({
        name: findChildText(node, "property_identifier") ?? "",
        line: node.startPosition.line,
        structName: findAncestorName(node, "struct_declaration", "type_identifier"),
        node,
    }));
    // 2) Global @Builder functions (function_declaration — may be inside export_statement)
    const funcBuilders = findNodesByType(tree, "function_declaration")
        .filter((node) => {
        // Check if the function or its parent (export_statement) has @Builder decorator
        return getDecoratorNames(node).includes("Builder") ||
            (node.parent?.type === "export_statement" && getDecoratorNames(node.parent).includes("Builder"));
    })
        .map((node) => ({
        name: findChildText(node, "identifier") ?? "",
        line: node.startPosition.line,
        structName: "", // global — no enclosing struct
        node,
    }));
    return [...methodBuilders, ...funcBuilders];
}
export function getBuilderParamFields(tree) {
    return findNodesByType(tree, "public_field_definition")
        .filter((node) => getDecoratorNames(node).includes("BuilderParam"))
        .map((node) => ({
        name: findChildText(node, "property_identifier") ?? "",
        line: node.startPosition.line,
        structName: findAncestorName(node, "struct_declaration", "type_identifier"),
        node,
    }));
}
export function getWatchDecorators(tree) {
    const results = [];
    const structs = getStructDeclarations(tree);
    // Helper: find struct name containing a given line
    const findStructNameAtLine = (line) => {
        for (const struct of structs) {
            if (line >= struct.line && line <= struct.node.endPosition.line) {
                return struct.name;
            }
        }
        return "";
    };
    // Pattern 1: decorator inside public_field_definition (normal parse)
    const fields = findNodesByType(tree, "public_field_definition");
    for (const field of fields) {
        const fieldName = findChildText(field, "property_identifier");
        if (!fieldName) {
            continue;
        }
        const structName = findAncestorName(field, "struct_declaration", "type_identifier")
            ?? findAncestorName(field, "class_declaration", "type_identifier")
            ?? findStructNameAtLine(field.startPosition.line);
        for (const child of field.children) {
            if (child.type !== "decorator") {
                continue;
            }
            const watchInfo = extractWatchFromDecorator(child);
            if (watchInfo) {
                results.push({
                    ...watchInfo,
                    fieldName,
                    structName: structName ?? "",
                });
            }
        }
    }
    // Pattern 2: ERROR recovery — decorator + property_identifier are siblings under ERROR
    const errorNodes = findNodesByType(tree, "ERROR");
    for (const errorNode of errorNodes) {
        const decoratorNodes = errorNode.children.filter((c) => c.type === "decorator");
        for (const deco of decoratorNodes) {
            const watchInfo = extractWatchFromDecorator(deco);
            if (!watchInfo) {
                continue;
            }
            // Find the closest property_identifier sibling (field name)
            const decoIndex = errorNode.children.indexOf(deco);
            let fieldName = "";
            for (let i = decoIndex + 1; i < errorNode.children.length; i += 1) {
                const sibling = errorNode.children[i];
                if (sibling.type === "property_identifier") {
                    fieldName = sibling.text;
                    break;
                }
            }
            // Also check the parent's children (decorator may be before a separate field)
            if (!fieldName && errorNode.parent) {
                const parentIndex = errorNode.parent.children.indexOf(errorNode);
                for (let i = parentIndex + 1; i < errorNode.parent.children.length; i += 1) {
                    const sibling = errorNode.parent.children[i];
                    if (sibling.type === "property_identifier") {
                        fieldName = sibling.text;
                        break;
                    }
                    if (sibling.type === "public_field_definition") {
                        fieldName = findChildText(sibling, "property_identifier") ?? "";
                        break;
                    }
                    if (sibling.type === "decorator") {
                        break;
                    }
                }
            }
            if (!fieldName) {
                continue;
            }
            const structName = findAncestorName(errorNode, "struct_declaration", "type_identifier")
                ?? findAncestorName(errorNode, "class_declaration", "type_identifier")
                ?? findStructNameAtLine(deco.startPosition.line);
            // Avoid duplicates with Pattern 1
            const isDup = results.some((r) => r.callbackName === watchInfo.callbackName && r.fieldName === fieldName);
            if (!isDup) {
                results.push({
                    ...watchInfo,
                    fieldName,
                    structName: structName ?? "",
                });
            }
        }
    }
    return results;
}
function extractWatchFromDecorator(deco, fieldName, structName) {
    const callExpr = deco.children.find((c) => c.type === "call_expression");
    if (!callExpr) {
        return null;
    }
    const decoratorName = findChildText(callExpr, "identifier");
    if (decoratorName !== "Watch") {
        return null;
    }
    const argsNode = findChildNode(callExpr, "arguments");
    const callbackName = extractFirstStringArgument(argsNode);
    if (!callbackName) {
        return null;
    }
    return {
        callbackName,
        line: deco.startPosition.line,
        node: deco,
    };
}
export function getDecoratorInfo(tree) {
    const results = [];
    const fields = findNodesByType(tree, "public_field_definition");
    for (const field of fields) {
        const fieldName = findChildText(field, "property_identifier");
        if (!fieldName) {
            continue;
        }
        const structName = findAncestorName(field, "struct_declaration", "type_identifier")
            ?? findAncestorName(field, "class_declaration", "type_identifier");
        for (const child of field.children) {
            if (child.type !== "decorator") {
                continue;
            }
            const callExpr = child.children.find((c) => c.type === "call_expression");
            if (!callExpr) {
                continue;
            }
            const decoratorName = findChildText(callExpr, "identifier");
            if (!decoratorName) {
                continue;
            }
            const argsNode = findChildNode(callExpr, "arguments");
            const args = argsNode
                ? argsNode.children
                    .filter((c) => c.type === "string")
                    .map((c) => c.children.find((sc) => sc.type === "string_fragment")?.text ?? c.text)
                : [];
            results.push({
                name: decoratorName,
                arguments: args,
                fieldName,
                structName: structName ?? "",
                line: child.startPosition.line,
            });
        }
    }
    return results;
}
export function getClassBodyMembers(tree, struct) {
    const classBody = struct.node.children.find((child) => child.type === "class_body");
    if (!classBody) {
        return { fields: [], methods: [] };
    }
    return {
        fields: classBody.children
            .filter((child) => child.type === "public_field_definition")
            .map((node) => ({
            name: findChildText(node, "property_identifier") ?? "",
            line: node.startPosition.line,
            decorator: getDecoratorNames(node).at(-1),
            node,
        })),
        methods: classBody.children
            .filter((child) => child.type === "method_definition")
            .map((node) => ({
            name: findChildText(node, "property_identifier") ?? "",
            line: node.startPosition.line,
            decorator: getDecoratorNames(node).at(-1),
            node,
        })),
    };
}
export function getTopLevelDeclarations(tree) {
    const groups = {
        functions: [],
        structs: [],
        variables: [],
        interfaces: [],
        imports: [],
    };
    for (const entry of getTopLevelEntries(tree.rootNode)) {
        switch (entry.node.type) {
            case "function_declaration":
                groups.functions.push({
                    name: findChildText(entry.node, "identifier") ?? "",
                    exported: entry.exported,
                    line: entry.node.startPosition.line,
                    node: entry.node,
                });
                break;
            case "struct_declaration":
                groups.structs.push({
                    name: findChildText(entry.node, "type_identifier") ?? "",
                    decorators: getDecoratorNames(entry.node),
                    exported: entry.exported,
                    line: entry.node.startPosition.line,
                    node: entry.node,
                });
                break;
            case "interface_declaration":
                groups.interfaces.push({
                    name: findChildText(entry.node, "type_identifier") ?? "",
                    exported: entry.exported,
                    line: entry.node.startPosition.line,
                    node: entry.node,
                });
                break;
            case "lexical_declaration":
                for (const variable of entry.node.children.filter((child) => child.type === "variable_declarator")) {
                    groups.variables.push({
                        name: findChildText(variable, "identifier") ?? "",
                        exported: entry.exported,
                        line: variable.startPosition.line,
                        node: variable,
                    });
                }
                break;
            case "import_statement":
                groups.imports.push({
                    specifier: getImportSpecifier(entry.node),
                    names: findNodes(entry.node, (node) => node.type === "import_specifier")
                        .map((node) => findChildText(node, "identifier") ?? "")
                        .filter(Boolean),
                    line: entry.node.startPosition.line,
                    node: entry.node,
                });
                break;
            default:
                break;
        }
    }
    return groups;
}
export function getBuildMethodComponentCalls(tree, structName) {
    const buildMethod = findBuildMethodNode(tree, structName);
    if (!buildMethod) {
        return [];
    }
    const seen = new Set();
    const calls = [];
    for (const node of findNodes(buildMethod, (candidate) => candidate.type === "component_statement" || candidate.type === "call_expression" || candidate.type === "method_definition")) {
        const name = findFirstCallName(node)
            ?? (node.type === "method_definition" ? findChildText(node, "property_identifier") : null);
        if (!name || seen.has(name) || !startsWithUppercase(name)) {
            continue;
        }
        seen.add(name);
        calls.push(name);
    }
    return calls;
}
export function getBuildMethodComponentTree(tree, structName) {
    const buildMethod = findBuildMethodNode(tree, structName);
    if (!buildMethod) {
        return [];
    }
    // Pattern 1: normal — build method has a statement_block child
    const statementBlock = buildMethod.children.find((child) => child.type === "statement_block");
    // Pattern 2: error-recovery — buildMethod is an object node (from ERROR recovery)
    const buildBody = statementBlock ?? buildMethod;
    const builderFunctions = getBuilderFunctions(tree).filter((item) => item.structName === structName);
    const builderContext = {
        builderNames: new Set(builderFunctions.map((item) => item.name)),
        builderParamNames: new Set(getBuilderParamFields(tree).filter((item) => item.structName === structName).map((item) => item.name)),
        builderFunctionNodes: new Map(builderFunctions.map((item) => [item.name, item.node])),
    };
    return buildComponentTreeFromNode(buildBody, [], builderContext);
}
function findBuildMethodNode(tree, structName) {
    const struct = getStructDeclarations(tree).find((item) => item.name === structName);
    if (!struct) {
        return null;
    }
    const classBody = struct.node.children.find((child) => child.type === "class_body");
    if (!classBody) {
        return null;
    }
    // Pattern 1: build() as a direct method_definition child of class_body
    const directMethod = classBody.children.find((child) => child.type === "method_definition" && findChildText(child, "property_identifier") === "build");
    if (directMethod) {
        return directMethod;
    }
    // Pattern 2: error-recovery — build() swallowed into public_field_definition
    // tree-sitter-arkts merges @State field + build() into one public_field_definition;
    // build() appears as call_expression inside an ERROR node, and its body as an object sibling
    for (const field of classBody.children) {
        if (field.type !== "public_field_definition") {
            continue;
        }
        for (const child of field.children) {
            if (child.type === "ERROR") {
                const hasBuildCall = child.children.some((ec) => ec.type === "call_expression" && findChildText(ec, "identifier") === "build");
                if (hasBuildCall) {
                    // The object node following ERROR is the build body
                    const objectBody = field.children.find((sibling) => sibling.type === "object");
                    if (objectBody) {
                        return objectBody;
                    }
                }
            }
        }
    }
    return null;
}
function buildComponentTreeFromNode(node, ancestorPath = [], builderContext) {
    const result = [];
    for (const child of node.children) {
        if (child.type === "component_statement") {
            const name = findChildText(child, "identifier");
            if (!name || !startsWithUppercase(name)) {
                continue;
            }
            const block = child.children.find((entry) => entry.type === "statement_block");
            const path = [...ancestorPath, name];
            result.push({
                name,
                path,
                arguments: extractArguments(findChildNode(child, "arguments")),
                modifiers: [],
                props: [],
                builderBindings: [],
                range: {
                    start: child.startPosition,
                    end: child.endPosition,
                },
                children: block ? buildComponentTreeFromNode(block, path, builderContext) : [],
            });
            continue;
        }
        // Error-recovery pattern: UI components appear as method_definition inside object
        // (tree-sitter-arkts ERROR recovery merges build() body into an object literal)
        if (child.type === "method_definition") {
            const name = findChildText(child, "property_identifier");
            if (!name || !startsWithUppercase(name)) {
                continue;
            }
            const block = child.children.find((entry) => entry.type === "statement_block");
            const path = [...ancestorPath, name];
            result.push({
                name,
                path,
                arguments: extractArguments(findChildNode(child, "formal_parameters") ?? findChildNode(child, "arguments")),
                modifiers: [],
                props: [],
                builderBindings: [],
                range: {
                    start: child.startPosition,
                    end: child.endPosition,
                },
                children: block ? buildComponentTreeFromNode(block, path, builderContext) : [],
            });
            continue;
        }
        if (child.type === "expression_statement") {
            const call = child.children.find((entry) => entry.type === "call_expression");
            const componentDetails = call ? extractComponentCallDetails(call, builderContext) : null;
            if (componentDetails && (startsWithUppercase(componentDetails.name) || componentDetails.builderBindings.some((binding) => binding.propName === "call"))) {
                const path = [...ancestorPath, componentDetails.name];
                result.push({
                    name: componentDetails.name,
                    path,
                    arguments: componentDetails.arguments,
                    modifiers: componentDetails.modifiers,
                    props: componentDetails.props,
                    builderBindings: componentDetails.builderBindings,
                    slots: buildHostSlots(componentDetails.builderBindings),
                    range: {
                        start: call?.startPosition ?? child.startPosition,
                        end: call?.endPosition ?? child.endPosition,
                    },
                    children: buildBuilderLinkedChildren(componentDetails.builderBindings, path, {
                        start: call?.startPosition ?? child.startPosition,
                        end: call?.endPosition ?? child.endPosition,
                    }, builderContext),
                });
            }
            continue;
        }
    }
    return result;
}
function extractComponentCallDetails(node, builderContext) {
    const chain = unwrapCallChain(node);
    const rootCall = chain.at(0);
    const rootName = rootCall ? findFirstCallName(rootCall) : null;
    if (!rootCall || !rootName) {
        return null;
    }
    const directBuilderBinding = inferDirectBuilderCallBinding(rootCall, builderContext);
    const props = chain.slice(1).flatMap((call) => {
        const modifierName = findPropertyNameFromCall(call);
        if (!modifierName) {
            return [];
        }
        return [{
                name: modifierName,
                arguments: formatArguments(findChildNode(call, "arguments")),
            }];
    });
    return {
        name: rootName,
        arguments: extractArguments(findChildNode(rootCall, "arguments")),
        modifiers: props.map((prop) => `${prop.name}(${prop.arguments.join(", ")})`),
        props,
        builderBindings: [
            ...props.flatMap((prop) => inferBuilderBinding(prop, builderContext) ? [inferBuilderBinding(prop, builderContext)] : []),
            ...(directBuilderBinding ? [directBuilderBinding] : []),
        ],
    };
}
function unwrapCallChain(node) {
    const chain = [];
    let current = node;
    while (current?.type === "call_expression") {
        chain.unshift(current);
        current = current.children.find((child) => child.type === "member_expression" || child.type === "call_expression");
        if (current?.type === "member_expression") {
            current = current.children.find((child) => child.type === "call_expression");
        }
    }
    return chain;
}
function extractArguments(node) {
    return formatArguments(node);
}
function formatArguments(node) {
    if (!node) {
        return [];
    }
    return node.children.map((child) => child.text.trim()).filter(Boolean);
}
function findChildNode(node, type) {
    return node.children.find((child) => child.type === type);
}
function findPropertyNameFromCall(node) {
    const memberExpression = node.children.find((child) => child.type === "member_expression");
    return memberExpression?.children.find((child) => child.type === "property_identifier")?.text ?? null;
}
function findDirectCallSource(node) {
    const memberExpression = node.children.find((child) => child.type === "member_expression");
    if (memberExpression) {
        return memberExpression.text;
    }
    return node.children.find((child) => child.type === "identifier")?.text ?? null;
}
function inferBuilderBinding(prop, builderContext) {
    const source = prop.arguments[0]?.trim();
    if (!source) {
        return null;
    }
    const targetName = extractBuilderTargetName(source);
    if (!targetName) {
        return null;
    }
    if (builderContext.builderNames.has(targetName)) {
        return {
            propName: prop.name,
            source,
            sourceKind: "Builder",
            targetName,
        };
    }
    if (builderContext.builderParamNames.has(targetName)) {
        return {
            propName: prop.name,
            source,
            sourceKind: "BuilderParam",
            targetName,
        };
    }
    if (/builder$/i.test(prop.name) || /builder$/i.test(targetName)) {
        return {
            propName: prop.name,
            source,
            sourceKind: "Unknown",
            targetName,
        };
    }
    return null;
}
function inferDirectBuilderCallBinding(node, builderContext) {
    const source = findDirectCallSource(node)?.trim();
    if (!source) {
        return null;
    }
    const targetName = extractBuilderTargetName(source);
    if (!targetName) {
        return null;
    }
    if (builderContext.builderNames.has(targetName)) {
        return {
            propName: "call",
            source,
            sourceKind: "Builder",
            targetName,
        };
    }
    if (builderContext.builderParamNames.has(targetName)) {
        return {
            propName: "call",
            source,
            sourceKind: "BuilderParam",
            targetName,
        };
    }
    return null;
}
function buildHostSlots(bindings) {
    const slots = [];
    for (const binding of bindings) {
        if (binding.propName === "call" || binding.sourceKind === "Unknown" || !binding.targetName) {
            continue;
        }
        slots.push({
            propName: binding.propName,
            source: binding.source,
            sourceKind: binding.sourceKind,
            targetName: binding.targetName,
        });
    }
    return slots.length > 0 ? slots : undefined;
}
function buildBuilderLinkedChildren(bindings, path, ownerRange, builderContext) {
    const directBuilderCall = bindings.find((binding) => binding.propName === "call" && binding.sourceKind === "Builder");
    if (directBuilderCall?.targetName) {
        const builderNode = builderContext.builderFunctionNodes.get(directBuilderCall.targetName);
        const block = builderNode?.children.find((child) => child.type === "statement_block");
        return block ? buildComponentTreeFromNode(block, path, builderContext) : [];
    }
    return bindings.flatMap((binding) => {
        if ((binding.sourceKind !== "Builder" && binding.sourceKind !== "BuilderParam") || !binding.targetName) {
            return [];
        }
        const builderNode = binding.sourceKind === "Builder" ? builderContext.builderFunctionNodes.get(binding.targetName) : null;
        const block = builderNode?.children.find((child) => child.type === "statement_block");
        const childPath = [...path, binding.targetName];
        return [{
                name: binding.targetName,
                path: childPath,
                arguments: [],
                modifiers: [],
                props: [],
                builderBindings: [binding],
                slot: {
                    propName: binding.propName,
                    source: binding.source,
                    sourceKind: binding.sourceKind,
                    targetName: binding.targetName,
                },
                range: ownerRange,
                children: block ? buildComponentTreeFromNode(block, childPath, builderContext) : [],
            }];
    });
}
function extractBuilderTargetName(source) {
    const match = source.match(/(?:this\.)?([A-Za-z_]\w*)$/u);
    return match?.[1] ?? null;
}
function wrapNode(node, source, parent) {
    const wrapped = {
        type: node.type,
        text: source.slice(node.startIndex, node.endIndex),
        startPosition: { line: node.startPosition.row, character: node.startPosition.column },
        endPosition: { line: node.endPosition.row, character: node.endPosition.column },
        children: [],
        parent,
    };
    wrapped.children = Array.from({ length: node.namedChildCount }, (_, index) => wrapNode(node.namedChild(index), source, wrapped));
    return wrapped;
}
function walk(node, visit) {
    visit(node);
    for (const child of node.children) {
        walk(child, visit);
    }
}
function findNodes(node, predicate) {
    const matches = [];
    walk(node, (candidate) => {
        if (predicate(candidate)) {
            matches.push(candidate);
        }
    });
    return matches;
}
export function getDecoratorName(node) {
    const identifier = node.children.find((child) => child.type === "identifier");
    if (identifier) {
        return identifier.text;
    }
    // `@Entry()` / `@Entry(storage)` wrap the name in a call expression.
    const call = node.children.find((child) => child.type === "call_expression");
    const callee = call?.children[0];
    if (callee?.type === "identifier") {
        return callee.text;
    }
    if (callee?.type === "member_expression") {
        return callee.children[callee.children.length - 1]?.text ?? null;
    }
    return null;
}
function findChildText(node, childType) {
    return node.children.find((child) => child.type === childType)?.text ?? null;
}
function findAncestorName(node, ancestorType, nameChildType) {
    let current = node.parent;
    while (current) {
        if (current.type === ancestorType) {
            return findChildText(current, nameChildType) ?? undefined;
        }
        current = current.parent;
    }
    return undefined;
}
function findFirstCallName(node) {
    if (node.type === "component_statement") {
        return findChildText(node, "identifier");
    }
    if (node.type === "call_expression") {
        return findChildText(node, "identifier")
            ?? node.children
                .find((child) => child.type === "member_expression")
                ?.children.find((child) => child.type === "property_identifier")
                ?.text
            ?? null;
    }
    return null;
}
function startsWithUppercase(value) {
    return /^[A-Z]/u.test(value);
}
function isExportedNode(node) {
    return node.parent?.type === "export_statement";
}
function getImportSpecifier(node) {
    const stringNode = node.children.find((child) => child.type === "string");
    const fragment = stringNode?.children.find((child) => child.type === "string_fragment")?.text;
    return fragment ?? stringNode?.text.replace(/^['"]|['"]$/gu, "") ?? "";
}
function getTopLevelEntries(root) {
    const entries = [];
    for (const child of root.children) {
        if (child.type === "export_statement") {
            for (const nested of child.children) {
                if (nested.type === "decorator") {
                    continue;
                }
                entries.push({ node: nested, exported: true });
            }
            continue;
        }
        entries.push({ node: child, exported: false });
    }
    return entries;
}
function extractFirstStringArgument(argsNode) {
    if (!argsNode) {
        return null;
    }
    const stringNode = argsNode.children.find((child) => child.type === "string");
    if (!stringNode) {
        return null;
    }
    const fragment = stringNode.children.find((child) => child.type === "string_fragment");
    return fragment?.text ?? null;
}
// ─── V2 Decorator Extraction ────────────────────────────────────────────────
/**
 * Extract @Monitor decorator info from @ComponentV2 structs.
 * @Monitor('field1', 'field2') onFieldChange(mon: IMonitor) {}
 * Same AST pattern as @Watch: decorator as leading sibling of method_definition.
 */
export function getMonitorDecorators(tree) {
    const results = [];
    const structs = getStructDeclarations(tree);
    const findStructNameAtLine = (line) => {
        for (const struct of structs) {
            if (line >= struct.line && line <= struct.node.endPosition.line) {
                return struct.name;
            }
        }
        return "";
    };
    // Pattern 1: decorator as leading sibling of method_definition (normal parse)
    const methods = findNodesByType(tree, "method_definition");
    for (const method of methods) {
        const methodName = findChildText(method, "property_identifier");
        if (!methodName) {
            continue;
        }
        // Check if method has @Monitor decorator as leading sibling in class_body
        const parent = method.parent;
        if (!parent) {
            continue;
        }
        const methodIndex = parent.children.indexOf(method);
        let monitorDeco = null;
        for (let i = methodIndex - 1; i >= 0; i -= 1) {
            const sibling = parent.children[i];
            if (sibling.type === "decorator") {
                const name = getDecoratorCallName(sibling);
                if (name === "Monitor") {
                    monitorDeco = sibling;
                }
                break; // only check immediate preceding decorator
            }
            break; // non-decorator sibling means no @Monitor here
        }
        if (!monitorDeco) {
            continue;
        }
        const observedFields = extractStringArgumentsFromDecorator(monitorDeco);
        if (observedFields.length === 0) {
            continue;
        }
        const structName = findAncestorName(method, "struct_declaration", "type_identifier")
            ?? findStructNameAtLine(method.startPosition.line);
        results.push({
            callbackName: methodName,
            observedFields,
            structName: structName ?? "",
            line: monitorDeco.startPosition.line,
            node: monitorDeco,
        });
    }
    return results;
}
/**
 * Extract @Provider and @Consumer decorator info with key aliases.
 * @Provider('storeKey') data: number = 0
 * @Consumer('storeKey') received: number = 0
 * Both appear as decorator inside public_field_definition (or ERROR recovery).
 */
export function getProviderConsumerPairs(tree) {
    const results = [];
    const structs = getStructDeclarations(tree);
    const findStructNameAtLine = (line) => {
        for (const struct of structs) {
            if (line >= struct.line && line <= struct.node.endPosition.line) {
                return struct.name;
            }
        }
        return "";
    };
    const processDecoratorNode = (deco, fieldName) => {
        const decoName = getDecoratorCallName(deco);
        if (decoName !== "Provider" && decoName !== "Consumer") {
            return;
        }
        const stringArgs = extractStringArgumentsFromDecorator(deco);
        // Key alias: first string arg, or field name as default
        const key = stringArgs[0] ?? fieldName;
        const structName = findAncestorName(deco, "struct_declaration", "type_identifier")
            ?? findStructNameAtLine(deco.startPosition.line);
        results.push({
            kind: decoName,
            key,
            fieldName,
            structName: structName ?? "",
            line: deco.startPosition.line,
            node: deco,
        });
    };
    // Pattern 1: decorator inside public_field_definition
    const fields = findNodesByType(tree, "public_field_definition");
    for (const field of fields) {
        const fieldName = findChildText(field, "property_identifier");
        if (!fieldName) {
            continue;
        }
        // Direct children
        for (const child of field.children) {
            if (child.type === "decorator") {
                processDecoratorNode(child, fieldName);
            }
        }
        // ERROR recovery: decorator buried inside ERROR child
        for (const child of field.children) {
            if (child.type === "ERROR") {
                for (const errChild of child.children) {
                    if (errChild.type === "decorator") {
                        processDecoratorNode(errChild, fieldName);
                    }
                }
            }
        }
    }
    // Pattern 2: decorator as sibling in ERROR nodes (ERROR recovery)
    const errorNodes = findNodesByType(tree, "ERROR");
    for (const errorNode of errorNodes) {
        const decoratorNodes = errorNode.children.filter((c) => c.type === "decorator");
        for (const deco of decoratorNodes) {
            const decoName = getDecoratorCallName(deco);
            if (decoName !== "Provider" && decoName !== "Consumer") {
                continue;
            }
            // Find closest property_identifier sibling
            const decoIndex = errorNode.children.indexOf(deco);
            let fieldName = "";
            for (let i = decoIndex + 1; i < errorNode.children.length; i += 1) {
                if (errorNode.children[i].type === "property_identifier") {
                    fieldName = errorNode.children[i].text;
                    break;
                }
            }
            if (!fieldName) {
                continue;
            }
            // Avoid duplicates with Pattern 1
            const isDup = results.some((r) => r.kind === decoName && r.fieldName === fieldName);
            if (!isDup) {
                processDecoratorNode(deco, fieldName);
            }
        }
    }
    return results;
}
/**
 * Get all struct declarations with V2 classification.
 * @ComponentV2 → isV2: true, @Component → isV2: false
 */
export function getV2ComponentInfo(tree) {
    return getStructDeclarations(tree).map((struct) => ({
        name: struct.name,
        isV2: struct.decorators.includes("ComponentV2"),
        decorators: struct.decorators,
        line: struct.line,
        node: struct.node,
    }));
}
/**
 * Extract @Computed getter methods from @ComponentV2 structs.
 * @Computed get doubleCount(): number { ... }
 * @Computed appears as decorator leading sibling of method_definition.
 */
export function getComputedMethods(tree) {
    const results = [];
    const structs = getStructDeclarations(tree);
    const findStructNameAtLine = (line) => {
        for (const struct of structs) {
            if (line >= struct.line && line <= struct.node.endPosition.line) {
                return struct.name;
            }
        }
        return "";
    };
    const methods = findNodesByType(tree, "method_definition");
    for (const method of methods) {
        const methodName = findChildText(method, "property_identifier");
        if (!methodName) {
            continue;
        }
        // Check if method has @Computed decorator as leading sibling
        const parent = method.parent;
        if (!parent) {
            continue;
        }
        const methodIndex = parent.children.indexOf(method);
        let hasComputed = false;
        for (let i = methodIndex - 1; i >= 0; i -= 1) {
            const sibling = parent.children[i];
            if (sibling.type === "decorator") {
                const name = getDecoratorCallName(sibling);
                if (name === "Computed") {
                    hasComputed = true;
                }
                break;
            }
            break;
        }
        if (!hasComputed) {
            continue;
        }
        const structName = findAncestorName(method, "struct_declaration", "type_identifier")
            ?? findStructNameAtLine(method.startPosition.line);
        // Detect getter: method text starts with "get "
        const isGetter = method.text.startsWith("get ");
        results.push({
            name: methodName,
            structName: structName ?? "",
            isGetter,
            line: method.startPosition.line,
            node: method,
        });
    }
    return results;
}
/**
 * Identify @ObservedV2 classes and their @Trace fields.
 * @ObservedV2 class DataModel { @Trace name: string = '' }
 */
export function getObservedV2Classes(tree) {
    const results = [];
    const classNodes = findNodesByType(tree, "class_declaration");
    for (const classNode of classNodes) {
        const decorators = getDecoratorNames(classNode);
        if (!decorators.includes("ObservedV2")) {
            continue;
        }
        const name = findChildText(classNode, "type_identifier") ?? "";
        const classBody = classNode.children.find((c) => c.type === "class_body");
        const traceFields = [];
        if (classBody) {
            for (const child of classBody.children) {
                if (child.type === "public_field_definition") {
                    const fieldDecorators = getDecoratorNames(child);
                    if (fieldDecorators.includes("Trace")) {
                        const fieldName = findChildText(child, "property_identifier");
                        if (fieldName) {
                            traceFields.push(fieldName);
                        }
                    }
                }
            }
        }
        results.push({
            name,
            isObservedV2: true,
            traceFields,
            line: classNode.startPosition.line,
            node: classNode,
        });
    }
    return results;
}
// ─── V2 Helper Functions ────────────────────────────────────────────────────
function getDecoratorCallName(deco) {
    // Decorator without arguments: @Local → identifier child
    const directIdentifier = deco.children.find((c) => c.type === "identifier");
    if (directIdentifier) {
        return directIdentifier.text;
    }
    // Decorator with arguments: @Monitor('x') → call_expression → identifier
    const callExpr = deco.children.find((c) => c.type === "call_expression");
    if (callExpr) {
        return findChildText(callExpr, "identifier");
    }
    return null;
}
function extractStringArgumentsFromDecorator(deco) {
    const callExpr = deco.children.find((c) => c.type === "call_expression");
    if (!callExpr) {
        return [];
    }
    const argsNode = findChildNode(callExpr, "arguments");
    if (!argsNode) {
        return [];
    }
    return argsNode.children
        .filter((c) => c.type === "string")
        .map((c) => c.children.find((sc) => sc.type === "string_fragment")?.text ?? c.text);
}
