import { Diagnostic } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
type ArkTSTree = Exclude<ReturnType<typeof parseArkTS>, null>;
type ArkTSNode = import("./parser.js").ArkTSNode;
interface FieldDecoratorEntry {
    decoratorName: string;
    fieldName: string;
    structName: string;
    line: number;
    node: ArkTSNode;
}
export declare function collectFieldDecorators(tree: ArkTSTree): FieldDecoratorEntry[];
export declare function validateV1V2Mixing(tree: ArkTSTree, diagnostics: Diagnostic[], maxProblems: number): void;
export declare function validateV2OnlyDecoratorScope(tree: ArkTSTree, diagnostics: Diagnostic[], maxProblems: number): void;
export declare function validateComputedGetter(tree: ArkTSTree, diagnostics: Diagnostic[], maxProblems: number): void;
export declare function validateTraceScope(tree: ArkTSTree, diagnostics: Diagnostic[], maxProblems: number): void;
export {};
