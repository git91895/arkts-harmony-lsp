import { TextDocument } from "vscode-languageserver-textdocument";
export type ProjectContext = {
    root: string | null;
    documents: TextDocument[];
};
export type ModuleApiMetadata = {
    exports: string[];
};
export type ModuleResolutionResult = {
    kind: "relative";
    specifier: string;
    document: TextDocument;
} | {
    kind: "kit";
    specifier: string;
    moduleName: string;
    api: ModuleApiMetadata;
    document: TextDocument;
} | {
    kind: "ohos";
    specifier: string;
    moduleName: string;
    api: ModuleApiMetadata;
    document: TextDocument;
};
export declare function detectArkTSProjectRoot(filePath: string): string | null;
export declare function isArkTSSourceFile(filePath: string): boolean;
export declare function listProjectSourceFiles(root: string): string[];
export declare function buildProjectContext(sourceUri: string, openDocuments: TextDocument[]): ProjectContext;
export declare function collectWorkspaceProjectContexts(openDocuments: TextDocument[]): ProjectContext[];
export declare function loadDocumentFromUri(uri: string, openDocuments: TextDocument[]): TextDocument | null;
export declare function resolveRelativeModule(fromUri: string, specifier: string, documents: TextDocument[]): TextDocument | null;
export declare function resolveModuleSpecifier(fromUri: string, specifier: string, documents: TextDocument[]): ModuleResolutionResult | null;
export declare function listRelativeModuleSpecifiers(fromUri: string, prefix: string, documents: TextDocument[]): string[];
