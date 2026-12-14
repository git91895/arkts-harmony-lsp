import { Position, SelectionRange } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function buildSelectionRanges(document: TextDocument, positions: Position[]): SelectionRange[];
export declare function buildSelectionRangeResponse(document: TextDocument | null, positions: Position[]): SelectionRange[];
