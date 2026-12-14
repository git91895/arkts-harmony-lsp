import { parseArkTS } from "./parser.js";
import { getWordAtPosition } from "./text.js";

// Definition fallback for local symbols: variables, parameters, fields, and
// top-level declarations that have no SDK or cross-module target.

const DECLARATIONS = new Set([
    "variable_declarator", "required_parameter", "optional_parameter", "public_field_definition",
    "function_declaration", "class_declaration", "interface_declaration", "struct_declaration",
    "enum_declaration", "type_alias_declaration",
]);

function* walk(node) {
    yield node;
    for (const child of node.children ?? []) {
        yield* walk(child);
    }
}

export function findLocalDeclaration(document, position) {
    const word = getWordAtPosition(document, position);
    if (!word) {
        return null;
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    let best = null;
    let hasInScope = false;
    const offset = document.offsetAt(position);
    // Prefer a declaration in the enclosing function; otherwise fall back to a
    // declaration outside of any function.
    let scope = null;
    const findScope = (node) => {
        const start = document.offsetAt(node.startPosition);
        const end = document.offsetAt(node.endPosition);
        if (offset < start || offset > end) {
            return;
        }
        if (["function_declaration", "function_expression", "method_definition", "arrow_function"].includes(node.type)) {
            scope = node;
        }
        for (const child of node.children) {
            findScope(child);
        }
    };
    findScope(tree.rootNode);
    const scopeRange = scope ? {
        start: document.offsetAt(scope.startPosition),
        end: document.offsetAt(scope.endPosition),
    } : null;
    for (const node of walk(tree.rootNode)) {
        if (!DECLARATIONS.has(node.type)) {
            continue;
        }
        const name = node.children.find((child) => child.type === "identifier" || child.type === "property_identifier");
        if (!name || name.text !== word) {
            continue;
        }
        const start = document.offsetAt(name.startPosition);
        if (start > offset) {
            continue;
        }
        if (scopeRange) {
            const inScope = start >= scopeRange.start && start <= scopeRange.end;
            if (inScope) {
                best = name;
                hasInScope = true;
            } else if (!hasInScope && !best) {
                best = name;
            }
        } else {
            best = name;
        }
    }
    if (!best) {
        return null;
    }
    return {
        uri: document.uri,
        range: { start: best.startPosition, end: best.endPosition },
    };
}
