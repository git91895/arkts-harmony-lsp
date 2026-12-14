import { CodeAction, Diagnostic } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function buildCodeActions(document: TextDocument, diagnostics: Diagnostic[]): CodeAction[];
