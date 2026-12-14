import { SemanticTokens, SemanticTokensLegend } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
export declare const semanticTokenLegend: SemanticTokensLegend;
export declare function buildSemanticTokens(document: TextDocument): SemanticTokens;
