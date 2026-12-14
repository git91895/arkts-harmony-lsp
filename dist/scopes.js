import { parseArkTS } from "./parser.js";

// Lexical scopes used by unused-reference resolution and type lookup:
// function bodies, blocks, for loops, catch clauses, and the file itself.

const FUNCTION_TYPES = new Set(["function_declaration", "function_expression", "method_definition", "arrow_function"]);
export const SCOPE_TYPES = new Set([
    "program",
    "statement_block",
    // TypeScript treats the whole switch body as one block; individual case
    // clauses do not introduce scopes of their own.
    "switch_body",
    "for_statement",
    "for_in_statement",
    "catch_clause",
    "function_declaration",
    "function_expression",
    "method_definition",
    "arrow_function",
]);

export function isFunctionNode(node) {
    return FUNCTION_TYPES.has(node.type);
}

export function scopeChainAt(tree, document, position) {
    const offset = document.offsetAt(position);
    const chain = [];
    const visit = (node) => {
        const start = document.offsetAt(node.startPosition);
        const end = document.offsetAt(node.endPosition);
        if (offset < start || offset > end) {
            return;
        }
        if (SCOPE_TYPES.has(node.type)) {
            chain.push(node);
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    return chain.reverse();
}

// Declarations with the scope node they belong to. Parameters belong to the
// function scope; variables to the block/for scope that contains them; imports
// to the file scope.
export function collectDeclarations(document, tree) {
    const declarations = [];
    const add = (nameNode, scope, kind, extra = {}) => {
        if (!nameNode) {
            return;
        }
        declarations.push({
            name: nameNode.text,
            node: nameNode,
            scope,
            start: document.offsetAt(nameNode.startPosition),
            kind,
            ...extra,
        });
    };
    const visit = (node, scope) => {
        if (FUNCTION_TYPES.has(node.type)) {
            const parameters = node.children.find((child) => child.type === "formal_parameters");
            for (const parameter of parameters?.children ?? []) {
                const name = parameter.children?.find((child) => child.type === "identifier");
                if (name) {
                    add(name, node, "parameter", { parameter });
                }
            }
            scope = node;
        }
        if (node.type === "catch_clause") {
            const name = node.children.find((child) => child.type === "identifier");
            if (name) {
                add(name, node, "catch");
            }
            scope = node;
        }
        if (node.type === "import_statement") {
            const clause = node.children.find((child) => child.type === "import_clause");
            for (const child of clause?.children ?? []) {
                if (child.type === "identifier") {
                    add(child, tree.rootNode, "import");
                } else if (child.type === "namespace_import") {
                    add(child.children.find((item) => item.type === "identifier"), tree.rootNode, "import");
                } else if (child.type === "named_imports") {
                    for (const specifier of child.children) {
                        if (specifier.type !== "import_specifier") {
                            continue;
                        }
                        const identifiers = specifier.children.filter((item) => item.type === "identifier");
                        add(identifiers[identifiers.length - 1], tree.rootNode, "import");
                    }
                }
            }
        }
        if (node.type === "variable_declarator") {
            const name = node.children[0];
            if (name?.type === "identifier") {
                add(name, scope ?? tree.rootNode, "variable");
            }
        }
        if (node.type === "for_in_statement") {
            // `for (const item of list)` keeps the binding as a direct child in
            // the ArkTS tree rather than a variable_declarator.
            const left = node.children[0];
            const addPatternNames = (pattern) => {
                for (const child of pattern.children ?? []) {
                    if (child.type === "identifier") {
                        add(child, node, "variable");
                    } else if (child.type === "array_pattern" || child.type === "object_pattern") {
                        addPatternNames(child);
                    }
                }
            };
            if (left?.type === "identifier") {
                add(left, node, "variable");
            } else if (left?.type === "array_pattern" || left?.type === "object_pattern") {
                addPatternNames(left);
            }
        }
        const childScope = SCOPE_TYPES.has(node.type) ? node : scope;
        for (const child of node.children) {
            visit(child, childScope);
        }
    };
    visit(tree.rootNode, tree.rootNode);
    return declarations;
}

export function resolveDeclaration(declarations, chain, name, offset) {
    for (const scope of chain) {
        const candidates = declarations.filter((entry) => entry.scope === scope && entry.name === name && entry.start <= offset);
        if (candidates.length > 0) {
            return candidates[candidates.length - 1];
        }
    }
    return null;
}

// Convenience for callers that only have a document.
export function resolveDeclarationAt(document, name, position) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const declarations = collectDeclarations(document, tree);
    const chain = scopeChainAt(tree, document, position);
    return resolveDeclaration(declarations, chain, name, document.offsetAt(position));
}
