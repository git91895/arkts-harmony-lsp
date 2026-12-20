import { fileURLToPath, pathToFileURL } from "node:url";
import { collectImportBindings } from "./text.js";
import { getStructDeclarations, getV2ComponentInfo, parseArkTS } from "./parser.js";
import { loadDocumentFromUri, resolveImportedDocument } from "./project.js";
import { findExportedSymbol } from "./harmony-project.js";
// ─── Main Resolver ─────────────────────────────────────────────────────────
/**
 * Resolve all imported component structs for a given document.
 * Collects import bindings → resolves specifier → checks if imported name
 * is a @Component/@ComponentV2 struct in the target document.
 */
export function resolveImportedComponents(document, projectDocuments, resolveModule = resolveImportedDocument) {
    const results = [];
    const bindings = collectImportBindings(document);
    for (const binding of bindings) {
        const resolved = resolveComponentTarget(document, binding, projectDocuments, resolveModule);
        if (!resolved) {
            continue;
        }
        results.push({
            localName: binding.localName,
            importedName: binding.importedName,
            structName: resolved.component.name,
            isV2: resolved.component.isV2,
            decorators: resolved.component.decorators,
            targetUri: resolved.document.uri,
            targetLine: resolved.component.line,
        });
    }
    return results;
}

function resolveComponentTarget(document, binding, projectDocuments, resolveModule) {
    const targetDoc = resolveModule(document.uri, binding.specifier, projectDocuments);
    if (!targetDoc) {
        return null;
    }
    const direct = findComponentInDocument(targetDoc, binding.importedName);
    if (direct) {
        return { document: targetDoc, component: direct };
    }
    const exported = followExportedDocument(targetDoc, binding.importedName, projectDocuments);
    if (!exported) {
        return null;
    }
    const component = findComponentInDocument(exported, binding.importedName);
    return component ? { document: exported, component } : null;
}

function followExportedDocument(targetDoc, name, projectDocuments) {
    if (!targetDoc.uri.startsWith("file://") || !name) {
        return null;
    }
    let hit = null;
    try {
        hit = findExportedSymbol(fileURLToPath(targetDoc.uri), name);
    } catch {
        return null;
    }
    if (!hit?.file) {
        return null;
    }
    return loadDocumentFromUri(pathToFileURL(hit.file).toString(), projectDocuments);
}
/**
 * Find a specific @Component/@ComponentV2 struct by name in a document.
 */
function findComponentInDocument(document, name) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const structs = getStructDeclarations(tree);
    const v2Info = getV2ComponentInfo(tree);
    const v2Names = new Set(v2Info.filter((s) => s.isV2).map((s) => s.name));
    const target = structs.find((s) => s.name === name);
    if (!target) {
        return null;
    }
    // Only return if it's a component (has @Component or @ComponentV2)
    if (!target.decorators.includes("Component") && !target.decorators.includes("ComponentV2")) {
        return null;
    }
    return {
        name: target.name,
        isV2: v2Names.has(target.name),
        decorators: target.decorators,
        line: target.line,
    };
}
/**
 * Lookup an imported component by local name.
 * Useful when resolving a component usage in build() back to its definition.
 */
export function lookupImportedComponent(localName, importedComponents) {
    return importedComponents.find((c) => c.localName === localName);
}
/**
 * Collect all component names available in a document's scope.
 * Combines locally-defined components with imported ones.
 */
export function collectAvailableComponentNames(document, projectDocuments, resolveModule = resolveImportedDocument) {
    const result = [];
    // Local components
    const tree = parseArkTS(document);
    if (tree) {
        const structs = getStructDeclarations(tree);
        const v2Info = getV2ComponentInfo(tree);
        const v2Names = new Set(v2Info.filter((s) => s.isV2).map((s) => s.name));
        for (const struct of structs) {
            if (struct.decorators.includes("Component") || struct.decorators.includes("ComponentV2")) {
                result.push({
                    name: struct.name,
                    source: "local",
                    isV2: v2Names.has(struct.name),
                });
            }
        }
    }
    // Imported components
    const imported = resolveImportedComponents(document, projectDocuments, resolveModule);
    for (const comp of imported) {
        result.push({
            name: comp.localName,
            source: "imported",
            isV2: comp.isV2,
            targetUri: comp.targetUri,
        });
    }
    return result;
}
