import { CodeLens, CodeLensParams } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
/**
 * Build CodeLens items for a document.
 * Shows component tree overview above each @Component/@ComponentV2 struct declaration.
 */
export declare function buildCodeLenses(document: TextDocument, _params: CodeLensParams): CodeLens[];
