import { readFileSync } from "node:fs";
import { parseArkTS } from "./parser.js";
import { resolveSdkFile } from "./sdk-resolver.js";
import { containerInfo } from "./type-text.js";
import { elementTypeOfIterator } from "./member-types.js";
import { collectDeclarations, resolveDeclaration, scopeChainAt } from "./scopes.js";

// Type maps for a document: declared annotations, simple inference from
// `const x = makeClient(...)` / `const x = window.getLastWindow(...)`, and
// `for (const item of list)` loop variables.

const PRIMITIVES = new Set(["string", "number", "boolean", "void", "null", "undefined", "any", "unknown", "never", "object"]);

function* walk(node) {
    yield node;
    for (const child of node.children ?? []) {
        yield* walk(child);
    }
}

function annotationText(document, annotation) {
    try {
        return document.getText({ start: annotation.startPosition, end: annotation.endPosition }).replace(/^\s*:\s*/u, "").trim();
    } catch {
        return null;
    }
}

function typeNamesOf(text) {
    return [...String(text).matchAll(/[A-Za-z_$][\w$]*/gu)].map((match) => match[0]).filter((name) => !PRIMITIVES.has(name));
}

export function baseTypeName(raw) {
    if (!raw) {
        return null;
    }
    const parts = String(raw).split("|").map((part) => part.trim()).filter((part) => part && !PRIMITIVES.has(part));
    const chosen = parts[0] ?? String(raw).trim();
    return chosen.split("<")[0].split(".").pop() || null;
}

export function typeConstraints(tree) {
    const constraints = new Map();
    if (!tree) {
        return constraints;
    }
    for (const node of walk(tree.rootNode)) {
        if (node.type !== "type_parameter") {
            continue;
        }
        const name = node.children.find((child) => child.type === "type_identifier");
        const constraint = node.children.find((child) => child.type === "constraint");
        const base = constraint?.children?.find((child) => child.type === "type_identifier");
        if (name && base) {
            constraints.set(name.text, base.text);
        }
    }
    return constraints;
}

const typeTextsCache = new WeakMap();
const declaredTypesCache = new WeakMap();

export function typeTexts(document) {
    if (typeTextsCache.has(document)) {
        return typeTextsCache.get(document);
    }
    const texts = new Map();
    const tree = parseArkTS(document);
    if (!tree) {
        return texts;
    }
    for (const node of walk(tree.rootNode)) {
        if (!["variable_declarator", "required_parameter", "optional_parameter", "public_field_definition"].includes(node.type)) {
            continue;
        }
        const nameNode = node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
        const annotation = node.children.find((child) => child.type === "type_annotation");
        if (!nameNode || !annotation) {
            continue;
        }
        const text = annotationText(document, annotation);
        if (text) {
            texts.set(nameNode.text, text);
        }
    }
    typeTextsCache.set(document, texts);
    return texts;
}

export function declaredTypes(document) {
    if (declaredTypesCache.has(document)) {
        return declaredTypesCache.get(document);
    }
    const types = new Map();
    for (const [name, text] of typeTexts(document)) {
        const names = typeNamesOf(text);
        if (names.length > 0) {
            types.set(name, names[names.length - 1]);
        }
    }
    declaredTypesCache.set(document, types);
    return types;
}

function returnTypeOfFunction(node) {
    if (!["function_declaration", "method_definition", "function_expression", "arrow_function"].includes(node.type)) {
        return null;
    }
    const annotation = node.children.find((child) => child.type === "type_annotation");
    if (!annotation) {
        return null;
    }
    const text = annotation.text ?? null;
    const names = text ? typeNamesOf(text) : [];
    return names.length > 0 ? names[names.length - 1] : null;
}

function functionNamed(tree, name) {
    for (const node of walk(tree.rootNode)) {
        if (!["function_declaration", "method_definition"].includes(node.type)) {
            continue;
        }
        const named = node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
        if (named?.text === name) {
            return node;
        }
    }
    return null;
}

function sdkFunctionReturnType(specifier, functionName) {
    try {
        const file = resolveSdkFile(specifier);
        if (!file) {
            return null;
        }
        const text = readFileSync(file, "utf8");
        const pattern = new RegExp(`function\\s+${functionName}\\s*\\([^)]*\\)\\s*:\\s*([A-Za-z_$][\\w$]*\\s*(?:<[^>]*>)?)`, "gu");
        let found = null;
        // Callback overloads return void; keep the last usable return type.
        for (const match of text.matchAll(pattern)) {
            const names = typeNamesOf(match[1]);
            if (names.length > 0) {
                found = names[names.length - 1];
            }
        }
        return found;
    } catch {
        return null;
    }
}

function sdkNamespaceReturnType(document, functionName) {
    for (const match of document.getText().matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"](@[^'"]+)['"]/gu)) {
        if (!/^@ohos\.|^@kit\./u.test(match[2])) {
            continue;
        }
        const typeName = sdkFunctionReturnType(match[2], functionName);
        if (typeName) {
            return typeName;
        }
    }
    return null;
}

function importedFunction(document, name, resolveImportTarget) {
    if (!resolveImportTarget) {
        return null;
    }
    for (const match of document.getText().matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gu)) {
        const names = match[1].split(",").map((item) => item.trim().split(/\s+as\s+/u)[0].trim());
        if (names.includes(name)) {
            const target = resolveImportTarget(document.uri, match[2]);
            if (target) {
                return target;
            }
        }
    }
    for (const match of document.getText().matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/gu)) {
        if (match[1] !== name) {
            continue;
        }
        const target = resolveImportTarget(document.uri, match[2]);
        if (target) {
            return target;
        }
    }
    return null;
}

function callTarget(initializer) {
    if (!initializer) {
        return null;
    }
    if (initializer.type === "await_expression") {
        return callTarget(initializer.children.find((child) => child.type !== "await"));
    }
    if (initializer.type === "non_null_expression" || initializer.type === "parenthesized_expression") {
        return callTarget(initializer.children[0]);
    }
    if (initializer.type !== "call_expression") {
        return null;
    }
    const callee = initializer.children[0];
    if (callee?.type === "identifier") {
        return { name: callee.text, namespace: null };
    }
    if (callee?.type === "member_expression") {
        const object = callee.children[0];
        const property = callee.children[1];
        if (object?.type === "identifier" && property?.type === "property_identifier") {
            return { name: property.text, namespace: object.text };
        }
    }
    return null;
}

function identifierType(name, types, texts) {
    return types.get(name) ?? (texts.get(name) ? typeNamesOf(texts.get(name)).pop() : null);
}

function inferInitializerType(initializer, types, texts) {
    if (!initializer) {
        return null;
    }
    if (initializer.type === "as_expression") {
        const declared = initializer.children.find((child) => child.type === "type_identifier");
        return declared?.text ?? null;
    }
    if (initializer.type === "non_null_expression" || initializer.type === "parenthesized_expression") {
        return inferInitializerType(initializer.children[0], types, texts);
    }
    if (initializer.type === "new_expression") {
        const created = initializer.children.find((child) => child.type === "type_identifier" || child.type === "identifier");
        return created?.text ?? null;
    }
    if (initializer.type === "ternary_expression") {
        const [, left, right] = initializer.children;
        const leftType = left?.type === "identifier" ? identifierType(left.text, types, texts) : null;
        const rightType = right?.type === "identifier" ? identifierType(right.text, types, texts) : null;
        if (leftType && leftType === rightType) {
            return leftType;
        }
        return leftType ?? rightType;
    }
    if (initializer.type === "subscript_expression") {
        const object = initializer.children[0];
        if (object?.type === "identifier") {
            const raw = texts.get(object.text);
            const info = raw ? containerInfo(raw) : null;
            if (info && (info.kind === "array" || info.kind === "record")) {
                return info.element ?? null;
            }
        }
        return null;
    }
    if (initializer.type === "identifier") {
        return identifierType(initializer.text, types, texts);
    }
    return null;
}

// Resolves the type of `name` at `position` through the lexical scope chain
// (block → function → file), so a block-local shadow wins over an outer name.
export function typeAt(document, name, position) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const declarations = collectDeclarations(document, tree);
    const chain = scopeChainAt(tree, document, position);
    const found = resolveDeclaration(declarations, chain, name, document.offsetAt(position));
    if (found) {
        const declaration = found.node.parent;
        const annotation = declaration?.children?.find((child) => child.type === "type_annotation");
        if (annotation) {
            return annotationText(document, annotation);
        }
        const forNode = declaration?.type === "for_in_statement" ? declaration : null;
        if (forNode) {
            const types = forLoopElementTypes(document, tree, forNode);
            if (!types) {
                return null;
            }
            const parent = found.node.parent;
            if (parent?.type === "array_pattern" && types.pair) {
                const index = parent.children.filter((child) => child.type === "identifier").indexOf(found.node);
                return types.pair[index] ?? null;
            }
            return types.element ?? null;
        }
        if (declaration?.type === "variable_declarator") {
            const initializer = declaration.children[1];
            const inferred = inferInitializerType(initializer, declaredTypes(document), typeTexts(document));
            if (inferred) {
                return inferred;
            }
            const call = callTarget(initializer);
            if (call && !call.namespace) {
                const fn = functionNamed(tree, call.name);
                const typeName = fn ? returnTypeOfFunction(fn) : null;
                if (typeName) {
                    return typeName;
                }
            }
        }
    }
    return typeTexts(document).get(name) ?? inferredTypes(document).get(name) ?? null;
}

// Annotation-only lookup that honours function-local shadowing without calling
// back into inferredTypes (which would recurse).
function scopedAnnotationType(document, tree, name, position) {
    const offset = document.offsetAt(position);
    let scope = null;
    const findScope = (node) => {
        const start = document.offsetAt(node.startPosition);
        const end = document.offsetAt(node.endPosition);
        if (offset < start || offset > end) {
            return;
        }
        if (["function_declaration", "method_definition", "arrow_function", "function_expression"].includes(node.type)) {
            scope = node;
        }
        for (const child of node.children) {
            findScope(child);
        }
    };
    if (tree) {
        findScope(tree.rootNode);
    }
    if (scope) {
        let best = null;
        const visit = (node) => {
            if (!["required_parameter", "optional_parameter", "variable_declarator", "public_field_definition"].includes(node.type)) {
                for (const child of node.children) {
                    visit(child);
                }
                return;
            }
            const named = node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
            if (named?.text !== name) {
                return;
            }
            const annotation = node.children.find((child) => child.type === "type_annotation");
            const text = annotation ? annotationText(document, annotation) : null;
            if (text && document.offsetAt(node.startPosition) <= offset) {
                best = text;
            }
        };
        visit(scope);
        if (best) {
            return best;
        }
    }
    return typeTexts(document).get(name) ?? null;
}

function forLoopElementTypes(document, tree, forNode) {
    const right = forNode.children[forNode.children.length - 2];
    if (!right) {
        return null;
    }
    if (right.type === "identifier") {
        const raw = scopedAnnotationType(document, tree, right.text, right.startPosition);
        const info = raw ? containerInfo(raw) : null;
        if (!info) {
            return null;
        }
        if (info.kind === "map") {
            return { element: info.args[1] ?? null, pair: [info.args[0], info.args[1]] };
        }
        if (info.kind === "array") {
            return { element: info.element, pair: ["number", info.element] };
        }
        if (info.kind === "set") {
            return { element: info.element, pair: [info.element, info.element] };
        }
        return { element: info.element ?? null, pair: null };
    }
    if (right.type === "call_expression") {
        const callee = right.children[0];
        const object = callee?.children?.[0];
        const method = callee?.children?.[1];
        if (callee?.type === "member_expression" && object?.type === "identifier" && method?.type === "property_identifier") {
            const raw = scopedAnnotationType(document, tree, object.text, object.startPosition);
            if (!raw) {
                return null;
            }
            const info = containerInfo(raw);
            if (method.text === "keys") {
                return { element: elementTypeOfIterator(raw, "keys"), pair: null };
            }
            if (method.text === "values") {
                return { element: elementTypeOfIterator(raw, "values"), pair: null };
            }
            if (method.text === "entries") {
                if (info?.kind === "map") {
                    return { element: null, pair: [info.args[0], info.args[1]] };
                }
                if (info?.kind === "array") {
                    return { element: null, pair: ["number", info.element] };
                }
            }
        }
    }
    return null;
}

export function inferredTypes(document, documents = [], resolveImportTarget = null) {
    const tree = parseArkTS(document);
    const types = new Map();
    if (!tree) {
        return types;
    }
    for (const [name, type] of declaredTypes(document)) {
        types.set(name, type);
    }
    for (const node of walk(tree.rootNode)) {
        if (node.type !== "variable_declarator") {
            continue;
        }
        const nameNode = node.children.find((child) => child.type === "identifier");
        if (!nameNode || types.has(nameNode.text)) {
            continue;
        }
        const initializer = node.children[1];
        const inferredType = inferInitializerType(initializer, types, typeTexts(document));
        if (inferredType) {
            types.set(nameNode.text, inferredType);
            continue;
        }
        const target = callTarget(initializer);
        if (!target) {
            continue;
        }
        let typeName = null;
        if (target.namespace) {
            const receiverType = scopedAnnotationType(document, tree, target.namespace, initializer.startPosition);
            if (receiverType) {
                if (["keys", "values", "entries"].includes(target.name)) {
                    typeName = elementTypeOfIterator(receiverType, target.name);
                } else {
                    typeName = containerInfo(receiverType)?.element ?? null;
                }
            } else {
                typeName = sdkNamespaceReturnType(document, target.name);
            }
        } else {
            typeName = returnTypeOfFunction(functionNamed(tree, target.name) ?? { type: "none", children: [] });
        }
        if (!typeName && !target.namespace) {
            const targetDocument = importedFunction(document, target.name, resolveImportTarget);
            const targetTree = targetDocument ? parseArkTS(targetDocument) : null;
            const targetFunction = targetTree ? functionNamed(targetTree, target.name) : null;
            typeName = targetFunction ? returnTypeOfFunction(targetFunction) : null;
        }
        if (typeName) {
            types.set(nameNode.text, typeName);
        }
    }
    // `for (const item of list)` and `for (const key of map.keys())`.
    const texts = new Map(typeTexts(document));
    for (const node of walk(tree.rootNode)) {
        if (node.type !== "for_in_statement") {
            continue;
        }
        const left = node.children.find((child) => child.type === "lexical_declaration" || child.type === "variable_declaration");
        const declarator = left?.children.find((child) => child.type === "variable_declarator");
        const pattern = left?.children.find((child) => child.type === "array_pattern")
            ?? (node.children[0]?.type === "array_pattern" ? node.children[0] : null);
        const nameNode = declarator?.children.find((child) => child.type === "identifier")
            ?? (node.children[0]?.type === "identifier" ? node.children[0] : null);
        const right = node.children[node.children.length - 2] ?? null;
        if ((!nameNode && !pattern) || !right) {
            continue;
        }
        let typeName = null;
        if (pattern) {
            const names = pattern.children.filter((child) => child.type === "identifier");
            let pair = null;
            const raw = right.type === "identifier" ? scopedAnnotationType(document, tree, right.text, right.startPosition) : null;
            if (raw) {
                const info = containerInfo(raw);
                if (info?.kind === "map") {
                    pair = [info.args[0], info.args[1]];
                } else if (info?.kind === "array") {
                    pair = ["number", info.element];
                } else if (info?.kind === "set") {
                    pair = [info.element, info.element];
                }
            }
            if (!pair && right.type === "call_expression") {
                const callee = right.children[0];
                const object = callee?.children?.[0];
                const method = callee?.children?.[1];
                if (callee?.type === "member_expression" && object?.type === "identifier" && method?.type === "property_identifier") {
                    const info = containerInfo(texts.get(object.text));
                    if (info?.kind === "map") {
                        pair = [info.args[0], info.args[1]];
                    } else if (info?.kind === "array") {
                        pair = ["number", info.element];
                    }
                }
            }
            if (pair) {
                if (names[0] && pair[0]) {
                    types.set(names[0].text, pair[0]);
                }
                if (names[1] && pair[1]) {
                    types.set(names[1].text, pair[1]);
                }
            }
            continue;
        }
        if (right.type === "identifier") {
            const raw = texts.get(right.text);
            typeName = raw ? containerInfo(raw)?.element ?? null : null;
        } else if (right.type === "call_expression") {
            const callee = right.children[0];
            const object = callee?.children?.[0];
            const method = callee?.children?.[1];
            if (callee?.type === "member_expression" && object?.type === "identifier" && method?.type === "property_identifier") {
                const raw = texts.get(object.text);
                typeName = raw ? elementTypeOfIterator(raw, method.text) : null;
            }
        }
        if (typeName) {
            types.set(nameNode.text, typeName);
        }
    }
    return types;
}
