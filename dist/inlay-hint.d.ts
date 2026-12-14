import { InlayHint, Range } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function buildInlayHints(documents: TextDocument[], document: TextDocument, range: Range, resolveImportTarget: (documentUri: string, specifier: string) => TextDocument | null): InlayHint[];
