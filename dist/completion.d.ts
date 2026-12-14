import { CompletionItem } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { getMemberAccessContextAtPosition } from "./text.js";
type MemberCompletionMode = "static" | "instance";
export declare function buildCompletionItems(documents: TextDocument[], document: TextDocument, position: {
    line: number;
    character: number;
}): CompletionItem[];
export declare function buildImportCompletionItems(specifiers: string[]): CompletionItem[];
export declare function buildNamedImportCompletionItems(document: TextDocument, position: {
    line: number;
    character: number;
}, targetDocument: TextDocument): CompletionItem[];
export declare function buildClassMemberCompletionItems(targetDocument: TextDocument, className: string, prefix?: string, mode?: MemberCompletionMode): CompletionItem[];
export { getMemberAccessContextAtPosition };
