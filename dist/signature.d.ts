import { SignatureHelp } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export type CallableSignature = {
    name: string;
    parameters: string[];
    label: string;
    documentation?: string;
};
export declare function buildSignatureHelp(documents: TextDocument[], document: TextDocument, position: {
    line: number;
    character: number;
}, resolveImportTarget: (documentUri: string, specifier: string) => TextDocument | null): SignatureHelp | null;
export declare function resolveCallableSignature(documents: TextDocument[], document: TextDocument, callee: string, resolveImportTarget: (documentUri: string, specifier: string) => TextDocument | null): CallableSignature | null;
