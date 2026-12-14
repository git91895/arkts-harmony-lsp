import { Hover, Position } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
/**
 * Build hover info for type annotations.
 *
 * When hovering over a variable that has a type annotation,
 * show the parsed type name with additional semantic tags
 * (nullable indicator, union indicator, etc.).
 */
export declare function buildTypeHover(document: TextDocument, position: Position): Hover | null;
