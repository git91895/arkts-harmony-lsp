import type { ArkTSTree } from "./parser.js";
/**
 * Infer a TypeScript/ArkTS type name from a literal initializer text.
 *
 * Supports: number literals, string literals, template literals,
 * boolean literals, and `new ClassName()` expressions.
 * Returns null if the type cannot be trivially inferred.
 */
export declare function inferTypeFromInitializer(initializerText: string): string | null;
/**
 * Build inlay hints for variables without explicit type annotations,
 * showing the inferred type from the initializer.
 *
 * Uses tree-sitter named children: for `let count = 42`,
 * the variable_declarator has named children [identifier, number].
 * The value node is the last child (skipping type_annotation if present).
 */
export declare function buildTypeInlayHints(tree: ArkTSTree): Array<{
    position: {
        line: number;
        character: number;
    };
    label: string;
}>;
