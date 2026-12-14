import { TextDocument } from "vscode-languageserver-textdocument";
import { type ModuleResolver } from "./component-resolver.js";
export type ImportedBuilder = {
    /** The local name used in the importing file (alias if `as` was used) */
    localName: string;
    /** The original exported name in the source file */
    importedName: string;
    /** The struct name the @Builder belongs to (empty string if global @Builder function) */
    structName: string;
    /** Whether the builder is a global @Builder function (not inside a struct) */
    isGlobal: boolean;
    /** The URI of the target document containing the builder definition */
    targetUri: string;
    /** The line number of the builder definition in the target file */
    targetLine: number;
    /** Parameter names extracted from the builder signature */
    parameters: string[];
};
/**
 * Resolve all imported @Builder functions for a given document.
 * Collects import bindings → resolves specifier → checks if imported name
 * is a @Builder function in the target document.
 */
export declare function resolveImportedBuilders(document: TextDocument, projectDocuments: TextDocument[], resolveModule?: ModuleResolver): ImportedBuilder[];
/**
 * Lookup an imported builder by local name.
 */
export declare function lookupImportedBuilder(localName: string, importedBuilders: ImportedBuilder[]): ImportedBuilder | undefined;
