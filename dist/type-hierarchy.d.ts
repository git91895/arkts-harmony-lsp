import { TypeHierarchyItem } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function prepareTypeHierarchy(document: TextDocument, position: {
    line: number;
    character: number;
}): TypeHierarchyItem[];
export declare function supertypes(item: TypeHierarchyItem, documents: TextDocument[]): TypeHierarchyItem[];
export declare function subtypes(item: TypeHierarchyItem, documents: TextDocument[]): TypeHierarchyItem[];
