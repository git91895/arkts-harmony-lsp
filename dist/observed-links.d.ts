import { Location, Position } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { TypeMemberSymbol } from "./symbols.js";
export declare function findObservedTypeDefinitions(documents: TextDocument[], declarationText: string): Location[];
export declare function findObservedTypeDeclarationLocations(documents: TextDocument[], typeName: string): Location[];
export declare function findObservedTypeNameAtPosition(document: TextDocument, position: Position): string | null;
export declare function findObjectLinkMembersByObservedType(documents: TextDocument[], typeName: string): TypeMemberSymbol[];
