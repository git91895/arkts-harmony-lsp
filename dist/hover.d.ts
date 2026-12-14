import { Hover, Position } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function buildHover(document: TextDocument, position: Position): Hover | null;
export declare function buildLinkedHover(documents: TextDocument[], document: TextDocument, position: Position, resolveImportTarget: (documentUri: string, specifier: string) => TextDocument | null): Hover | null;
