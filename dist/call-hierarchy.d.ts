import { CallHierarchyIncomingCall, CallHierarchyItem, CallHierarchyOutgoingCall } from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { Position } from "vscode-languageserver-types";
export declare function prepareCallHierarchy(document: TextDocument, position: Position): CallHierarchyItem[];
export declare function incomingCalls(item: CallHierarchyItem, documents: TextDocument[]): CallHierarchyIncomingCall[];
export declare function outgoingCalls(item: CallHierarchyItem, documents: TextDocument[]): CallHierarchyOutgoingCall[];
