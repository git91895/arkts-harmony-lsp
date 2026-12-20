import { fileURLToPath, pathToFileURL } from "node:url";
import { collectImportBindings } from "./text.js";
import { getBuilderFunctions, parseArkTS } from "./parser.js";
import { loadDocumentFromUri, resolveImportedDocument } from "./project.js";
import { findExportedSymbol } from "./harmony-project.js";
// ─── Main Resolver ─────────────────────────────────────────────────────────
/**
 * Resolve all imported @Builder functions for a given document.
 * Collects import bindings → resolves specifier → checks if imported name
 * is a @Builder function in the target document.
 */
export function resolveImportedBuilders(document, projectDocuments, resolveModule = resolveImportedDocument) {
    const results = [];
    const bindings = collectImportBindings(document);
    for (const binding of bindings) {
        const resolved = resolveBuilderTarget(document, binding, projectDocuments, resolveModule);
        if (!resolved) {
            continue;
        }
        results.push({
            localName: binding.localName,
            importedName: binding.importedName,
            structName: resolved.builder.structName,
            isGlobal: resolved.builder.isGlobal,
            targetUri: resolved.document.uri,
            targetLine: resolved.builder.line,
            parameters: resolved.builder.parameters,
        });
    }
    return results;
}

function resolveBuilderTarget(document, binding, projectDocuments, resolveModule) {
    const targetDoc = resolveModule(document.uri, binding.specifier, projectDocuments);
    if (!targetDoc) {
        return null;
    }
    const direct = findBuilderInDocument(targetDoc, binding.importedName);
    if (direct) {
        return { document: targetDoc, builder: direct };
    }
    if (!targetDoc.uri.startsWith("file://")) {
        return null;
    }
    let hit = null;
    try {
        hit = findExportedSymbol(fileURLToPath(targetDoc.uri), binding.importedName);
    } catch {
        return null;
    }
    if (!hit?.file) {
        return null;
    }
    const exported = loadDocumentFromUri(pathToFileURL(hit.file).toString(), projectDocuments);
    if (!exported) {
        return null;
    }
    const builder = findBuilderInDocument(exported, binding.importedName);
    return builder ? { document: exported, builder } : null;
}
/**
 * Find a specific @Builder function by name in a document.
 */
function findBuilderInDocument(document, name) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const builders = getBuilderFunctions(tree);
    const target = builders.find((b) => b.name === name);
    if (!target) {
        return null;
    }
    // Extract parameter names from the builder's formal_parameters
    const parameters = extractBuilderParameters(target.node);
    return {
        name: target.name,
        structName: target.structName ?? "",
        isGlobal: !target.structName, // global if not inside a struct
        line: target.line,
        parameters,
    };
}
/**
 * Extract parameter names from a builder function's formal_parameters node.
 */
function extractBuilderParameters(node) {
    const params = [];
    const formalParams = node.children.find((c) => c.type === "formal_parameters");
    if (!formalParams) {
        return params;
    }
    for (const child of formalParams.children) {
        // required_parameter / optional_parameter / rest_parameter
        if (child.type === "required_parameter" || child.type === "optional_parameter") {
            const ident = child.children.find((c) => c.type === "identifier" || c.type === "property_identifier");
            if (ident) {
                params.push(ident.text);
            }
        }
        // shorthand: identifier directly in formal_parameters
        if (child.type === "identifier") {
            params.push(child.text);
        }
    }
    return params;
}
/**
 * Lookup an imported builder by local name.
 */
export function lookupImportedBuilder(localName, importedBuilders) {
    return importedBuilders.find((b) => b.localName === localName);
}
