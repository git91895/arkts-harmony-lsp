import { CompletionItemKind, DocumentSymbol, Location, Position, SymbolInformation, SymbolKind, WorkspaceSymbol } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare function collectDocumentSymbols(document: TextDocument): SymbolInformation[];
export declare function collectWorkspaceSymbols(documents: TextDocument[], query: string): WorkspaceSymbol[];
export declare function collectExportedSymbolLocations(document: TextDocument): Map<string, Location[]>;
export declare function mapSymbolKindToCompletionKind(symbolKind: SymbolKind): CompletionItemKind;
export declare function mapTypeMemberKindToCompletionKind(memberKind: TypeMemberKind): CompletionItemKind;
export declare function symbolKindLabel(symbolKind: SymbolKind): string;
export declare function displayDocumentName(uri: string): string;
type TypeMemberKind = "field" | "method";
export type TypeMemberSymbol = {
    name: string;
    kind: TypeMemberKind;
    location: Location;
    containerName: string;
    declarationText: string;
    decorator?: string;
    scopeRange: {
        start: Position;
        end: Position;
    };
};
export declare function collectTypeMemberSymbols(document: TextDocument, typeName: string): TypeMemberSymbol[];
export declare function findDocumentMemberSymbolAtPosition(document: TextDocument, position: Position): TypeMemberSymbol | null;
export declare function collectAllTypeMemberSymbols(document: TextDocument): TypeMemberSymbol[];
export declare function typeMemberLabel(member: TypeMemberSymbol): string;
/**
 * Collect hierarchical document symbols where struct members are nested
 * as children under their parent struct.
 */
export declare function collectHierarchicalDocumentSymbols(document: TextDocument): DocumentSymbol[];
export {};
