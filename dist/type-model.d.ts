import type { ArkTSNode, ArkTSTree } from "./parser.js";
/**
 * Extract the type_annotation child node from a variable_declarator,
 * parameter, or other typed node.
 *
 * Returns null if no type annotation is present.
 */
export declare function extractTypeAnnotation(node: ArkTSNode): ArkTSNode | null;
/**
 * Parse a type_annotation node into a human-readable type name string.
 *
 * Handles: predefined_type, union_type, intersection_type, array_type,
 * generic_type, type_identifier, literal_type, and simple nesting.
 */
export declare function parseTypeName(typeNode: ArkTSNode): string;
/**
 * Check if a type_annotation (or its inner type) is a union type.
 */
export declare function isUnionType(typeNode: ArkTSNode): boolean;
/**
 * Check if a type includes null or undefined (nullable).
 */
export declare function isNullable(typeNode: ArkTSNode): boolean;
/**
 * Get the direct union members from a type node.
 * For union types, returns the non-separator children.
 * For non-union types, returns the type itself as a single-element array.
 */
export declare function getUnionMembers(typeNode: ArkTSNode): ArkTSNode[];
/**
 * Flatten a union type, resolving nested union_type nodes.
 *
 * For `string | number | boolean`, tree-sitter produces:
 *   union_type { union_type { string, number }, boolean }
 * This function flattens that into [string, number, boolean].
 */
export declare function flattenUnionType(typeNode: ArkTSNode): ArkTSNode[];
/**
 * Find the nearest type_annotation ancestor for a given position.
 */
export declare function getTypeAtPosition(tree: ArkTSTree, line: number, character: number): ArkTSNode | null;
