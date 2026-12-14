import { TextDocument } from "vscode-languageserver-textdocument";
export type ImportedComponent = {
    /** The local name used in the importing file (alias if `as` was used) */
    localName: string;
    /** The original exported name in the source file */
    importedName: string;
    /** The struct name in the target file (same as importedName unless re-exported) */
    structName: string;
    /** Whether the component is V2 (@ComponentV2) */
    isV2: boolean;
    /** The struct decorators */
    decorators: string[];
    /** The URI of the target document containing the component definition */
    targetUri: string;
    /** The line number of the struct declaration in the target file */
    targetLine: number;
};
export type ModuleResolver = (fromUri: string, specifier: string, documents: TextDocument[]) => TextDocument | null;
/**
 * Resolve all imported component structs for a given document.
 * Collects import bindings → resolves specifier → checks if imported name
 * is a @Component/@ComponentV2 struct in the target document.
 */
export declare function resolveImportedComponents(document: TextDocument, projectDocuments: TextDocument[], resolveModule?: ModuleResolver): ImportedComponent[];
/**
 * Lookup an imported component by local name.
 * Useful when resolving a component usage in build() back to its definition.
 */
export declare function lookupImportedComponent(localName: string, importedComponents: ImportedComponent[]): ImportedComponent | undefined;
/**
 * Collect all component names available in a document's scope.
 * Combines locally-defined components with imported ones.
 */
export declare function collectAvailableComponentNames(document: TextDocument, projectDocuments: TextDocument[], resolveModule?: ModuleResolver): Array<{
    name: string;
    source: "local" | "imported";
    isV2: boolean;
    targetUri?: string;
}>;
