import { Diagnostic } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { ServerSettings } from "./types.js";
export declare function collectDiagnostics(textDocument: TextDocument, settings: ServerSettings, projectDocuments?: TextDocument[]): Diagnostic[];
