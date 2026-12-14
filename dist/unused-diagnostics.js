import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
import { collectDeclarations, resolveDeclaration, scopeChainAt } from "./scopes.js";

// Unused imports, locals, and parameters. References are resolved to the
// declaration they bind to (function scope first, then the file scope) so a
// shadowed name in one function does not count as a use of another declaration.

const FUNCTION_TYPES = new Set(["function_declaration", "function_expression", "method_definition", "arrow_function"]);

function isDeclarationNode(node) {
    const parent = node.parent;
    if (!parent) {
        return false;
    }
    switch (parent.type) {
        case "variable_declarator":
            return parent.children[0] === node;
        case "function_declaration":
        case "function_signature":
        case "class_declaration":
        case "interface_declaration":
        case "struct_declaration":
        case "enum_declaration":
        case "type_alias_declaration":
        case "internal_module":
        case "public_field_definition":
            // Only the field name is a declaration; initializer identifiers are uses.
            return parent.children[0] === node;
        case "required_parameter":
        case "optional_parameter":
            // Only the parameter name; a default value is still a use.
            return parent.children.find((child) => child.type === "identifier") === node;
        case "catch_clause":
            return parent.children.find((child) => child.type === "identifier") === node;
        case "for_in_statement":
            // The loop binding is a direct child in the ArkTS tree.
            return parent.children[0] === node;
        case "shorthand_property_identifier_pattern":
        case "decorator":
        case "import_specifier":
            return true;
        default:
            return false;
    }
}

function insideType(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "type_annotation" || current.type === "interface_body" || current.type === "type_alias_declaration") {
            return true;
        }
        if (current.type === "statement_block") {
            return false;
        }
        current = current.parent;
    }
    return false;
}

// A method parameter usually mirrors a framework signature (lifecycle callbacks,
// overrides), so it is not reported.
function insideMethod(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "method_definition") {
            return true;
        }
        if (current.type === "function_declaration" || current.type === "function_expression"
            || current.type === "arrow_function" || current.type === "program") {
            return false;
        }
        current = current.parent;
    }
    return false;
}

function insideExport(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "export_statement") {
            return true;
        }
        if (current.type === "statement_block" || current.type === "program"
            || current.type === "function_declaration" || current.type === "function_expression"
            || current.type === "method_definition" || current.type === "arrow_function") {
            return false;
        }
        current = current.parent;
    }
    return false;
}

function isCallbackArrow(node) {
    let current = node.parent;
    while (current && !["arrow_function", "function_expression", "function_declaration", "method_definition"].includes(current.type)) {
        current = current.parent;
    }
    return Boolean(current && current.type === "arrow_function" && current.parent?.type === "arguments");
}

export function collectUnusedImportDiagnostics(document, maxProblems = 50) {
    if (!document.uri.startsWith("file://") || !/\.(ets|ts)$/u.test(document.uri)) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const declarations = collectDeclarations(document, tree);
    const references = [];
    const collectReferences = (node, insideImport) => {
        if (node.type === "import_statement") {
            insideImport = true;
        }
        if (!insideImport && !isDeclarationNode(node)
            && (node.type === "identifier" || node.type === "type_identifier" || node.type === "shorthand_property_identifier")) {
            references.push({ name: node.text, position: node.startPosition, offset: document.offsetAt(node.startPosition) });
        }
        for (const child of node.children) {
            collectReferences(child, insideImport);
        }
    };
    collectReferences(tree.rootNode, false);

    const counts = new Map();
    for (const reference of references) {
        const chain = scopeChainAt(tree, document, reference.position);
        const target = resolveDeclaration(declarations, chain, reference.name, reference.offset);
        if (target) {
            counts.set(target.node, (counts.get(target.node) ?? 0) + 1);
        }
    }

    const diagnostics = [];
    const isExempt = (name) => name.startsWith("_") || name === "this";
    const report = (node, message, code = "unused-declaration") => {
        if (diagnostics.length >= maxProblems) {
            return;
        }
        diagnostics.push({
            severity: DiagnosticSeverity.Hint,
            range: { start: node.startPosition, end: node.endPosition },
            message,
            code,
            source: "arkts-lsp",
        });
    };
    for (const entry of declarations) {
        if (diagnostics.length >= maxProblems || isExempt(entry.name)) {
            continue;
        }
        if (entry.kind === "import") {
            if ((counts.get(entry.node) ?? 0) === 0) {
                report(entry.node, `Unused import '${entry.name}'.`, "unused-import");
            }
            continue;
        }
        if (entry.kind === "catch") {
            continue;
        }
        if (entry.kind === "variable") {
            if ((counts.get(entry.node) ?? 0) === 0 && !insideExport(entry.node)) {
                report(entry.node, `'${entry.name}' is declared but its value is never read.`);
            }
            continue;
        }
        if ((counts.get(entry.node) ?? 0) === 0
            && !insideExport(entry.node) && !insideType(entry.parameter ?? entry.node)
            && !insideMethod(entry.parameter ?? entry.node) && !isCallbackArrow(entry.parameter ?? entry.node)) {
            report(entry.node, `'${entry.name}' is declared but never used.`);
        }
    }
    return diagnostics;
}
