import { TextDocument } from "vscode-languageserver-textdocument";
export type ArkTSPoint = {
    line: number;
    character: number;
};
export type ArkTSNode = {
    type: string;
    text: string;
    startPosition: ArkTSPoint;
    endPosition: ArkTSPoint;
    children: ArkTSNode[];
    parent: ArkTSNode | null;
};
export type ArkTSTree = {
    rootNodeType: string;
    rootNode: ArkTSNode;
    document: TextDocument;
};
export type StructDeclarationInfo = {
    name: string;
    decorators: string[];
    exported: boolean;
    line: number;
    node: ArkTSNode;
};
export type ClassDeclarationInfo = {
    name: string;
    decorators: string[];
    exported: boolean;
    line: number;
    node: ArkTSNode;
};
export type MemberInfo = {
    name: string;
    line: number;
    decorator?: string;
    node: ArkTSNode;
};
export type BuilderFunctionInfo = {
    name: string;
    line: number;
    structName?: string;
    node: ArkTSNode;
};
export type BuilderParamFieldInfo = {
    name: string;
    line: number;
    structName?: string;
    node: ArkTSNode;
};
export type ImportInfo = {
    specifier: string;
    names: string[];
    line: number;
    node: ArkTSNode;
};
export type TopLevelDeclarationGroups = {
    functions: Array<{
        name: string;
        exported: boolean;
        line: number;
        node: ArkTSNode;
    }>;
    structs: StructDeclarationInfo[];
    variables: Array<{
        name: string;
        exported: boolean;
        line: number;
        node: ArkTSNode;
    }>;
    interfaces: Array<{
        name: string;
        exported: boolean;
        line: number;
        node: ArkTSNode;
    }>;
    imports: ImportInfo[];
};
export type BuildMethodComponentCall = {
    name: string;
    line: number;
    node: ArkTSNode;
};
export type BuildMethodComponentProp = {
    name: string;
    arguments: string[];
};
export type BuildMethodBuilderBinding = {
    propName: string;
    source: string;
    sourceKind: "Builder" | "BuilderParam" | "Unknown";
    targetName?: string;
};
export type BuildMethodComponentSlot = {
    propName: string;
    source: string;
    sourceKind: "Builder" | "BuilderParam";
    targetName: string;
};
export type BuildMethodComponentTreeNode = {
    name: string;
    path: string[];
    arguments: string[];
    modifiers: string[];
    props: BuildMethodComponentProp[];
    builderBindings: BuildMethodBuilderBinding[];
    slot?: BuildMethodComponentSlot;
    slots?: BuildMethodComponentSlot[];
    range: {
        start: ArkTSPoint;
        end: ArkTSPoint;
    };
    children: BuildMethodComponentTreeNode[];
};
export type WatchDecoratorInfo = {
    callbackName: string;
    fieldName: string;
    structName: string;
    line: number;
    node: ArkTSNode;
};
export type DecoratorCallInfo = {
    name: string;
    arguments: string[];
    fieldName: string;
    structName: string;
    line: number;
};
export type MonitorDecoratorInfo = {
    callbackName: string;
    observedFields: string[];
    structName: string;
    line: number;
    node: ArkTSNode;
};
export type ProviderConsumerInfo = {
    kind: "Provider" | "Consumer";
    key: string;
    fieldName: string;
    structName: string;
    line: number;
    node: ArkTSNode;
};
export type V2ComponentInfo = {
    name: string;
    isV2: boolean;
    decorators: string[];
    line: number;
    node: ArkTSNode;
};
export type ComputedMethodInfo = {
    name: string;
    structName: string;
    isGetter: boolean;
    line: number;
    node: ArkTSNode;
};
export type ObservedV2ClassInfo = {
    name: string;
    isObservedV2: boolean;
    traceFields: string[];
    line: number;
    node: ArkTSNode;
};
export declare function clearParseCache(uri?: string): void;
interface TextChange {
    range?: {
        start: {
            line: number;
            character: number;
        };
        end: {
            line: number;
            character: number;
        };
    };
    text: string;
}
/**
 * Apply LSP text document content changes to the cached tree for incremental re-parsing.
 * Must be called BEFORE parseArkTS() with the updated document.
 * @param uri - The document URI
 * @param changes - The content change events from the LSP
 * @param oldSource - The document text BEFORE the changes
 */
export declare function applyDocumentEdit(uri: string, changes: TextChange[], oldSource: string): void;
export declare function parseArkTS(document: TextDocument): ArkTSTree | null;
/**
 * Incremental re-parse using an edited raw tree.
 * Call applyDocumentEdit() first to update the cached tree's positions,
 * then call this function to re-parse only the changed regions.
 * Falls back to parseArkTS() if no edited tree is available.
 */
export declare function parseArkTSIncremental(document: TextDocument): ArkTSTree | null;
export declare function findNodesByType(tree: ArkTSTree, type: string): ArkTSNode[];
export declare function getDecoratorNames(node: ArkTSNode): string[];
export declare function getStructDeclarations(tree: ArkTSTree): StructDeclarationInfo[];
export declare function getClassDeclarations(tree: ArkTSTree): ClassDeclarationInfo[];
export declare function getBuilderFunctions(tree: ArkTSTree): BuilderFunctionInfo[];
export declare function getBuilderParamFields(tree: ArkTSTree): BuilderParamFieldInfo[];
export declare function getWatchDecorators(tree: ArkTSTree): WatchDecoratorInfo[];
export declare function getDecoratorInfo(tree: ArkTSTree): DecoratorCallInfo[];
export declare function getClassBodyMembers(tree: ArkTSTree, struct: StructDeclarationInfo): {
    fields: MemberInfo[];
    methods: MemberInfo[];
};
export declare function getTopLevelDeclarations(tree: ArkTSTree): TopLevelDeclarationGroups;
export declare function getBuildMethodComponentCalls(tree: ArkTSTree, structName: string): string[];
export declare function getBuildMethodComponentTree(tree: ArkTSTree, structName: string): BuildMethodComponentTreeNode[];
/**
 * Extract @Monitor decorator info from @ComponentV2 structs.
 * @Monitor('field1', 'field2') onFieldChange(mon: IMonitor) {}
 * Same AST pattern as @Watch: decorator as leading sibling of method_definition.
 */
export declare function getMonitorDecorators(tree: ArkTSTree): MonitorDecoratorInfo[];
/**
 * Extract @Provider and @Consumer decorator info with key aliases.
 * @Provider('storeKey') data: number = 0
 * @Consumer('storeKey') received: number = 0
 * Both appear as decorator inside public_field_definition (or ERROR recovery).
 */
export declare function getProviderConsumerPairs(tree: ArkTSTree): ProviderConsumerInfo[];
/**
 * Get all struct declarations with V2 classification.
 * @ComponentV2 → isV2: true, @Component → isV2: false
 */
export declare function getV2ComponentInfo(tree: ArkTSTree): V2ComponentInfo[];
/**
 * Extract @Computed getter methods from @ComponentV2 structs.
 * @Computed get doubleCount(): number { ... }
 * @Computed appears as decorator leading sibling of method_definition.
 */
export declare function getComputedMethods(tree: ArkTSTree): ComputedMethodInfo[];
/**
 * Identify @ObservedV2 classes and their @Trace fields.
 * @ObservedV2 class DataModel { @Trace name: string = '' }
 */
export declare function getObservedV2Classes(tree: ArkTSTree): ObservedV2ClassInfo[];
export {};
