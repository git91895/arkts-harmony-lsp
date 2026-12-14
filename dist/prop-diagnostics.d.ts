import { Diagnostic } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { type ModuleResolver } from "./component-resolver.js";
/**
 * Validate component call props:
 * 1. Unknown prop: prop name not in component's props list → Warning
 * 2. Missing required prop: @Link/@Param without default, not passed → Hint
 */
export declare function validateComponentCallProps(document: TextDocument, projectDocuments: TextDocument[], diagnostics: Diagnostic[], maxProblems: number, resolveModule?: ModuleResolver): void;
