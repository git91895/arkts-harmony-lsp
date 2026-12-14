import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { getDecoratorNames, parseArkTS } from "./parser.js";

// Checks mirror the ArkTS linter that DevEco Studio runs on .ets files. Messages
// follow the linter cookbook so an editor shows the same wording, and the rule id
// travels in `code`.

const ERROR = DiagnosticSeverity.Error;
const WARNING = DiagnosticSeverity.Warning;

const UTILITY_TYPES = new Set([
    "Partial", "Required", "Readonly", "Record", "Pick", "Omit", "Exclude", "Extract",
    "NonNullable", "Parameters", "ReturnType", "InstanceType", "ThisType", "Awaited",
    "Uppercase", "Lowercase", "Capitalize", "Uncapitalize",
]);

const ARKUI_DECORATORS = new Set([
    "Entry", "Component", "ComponentV2", "Reusable", "CustomDialog", "State", "Prop", "Link",
    "Provide", "Consume", "Observed", "ObjectLink", "Watch", "StorageLink", "StorageProp",
    "LocalStorageLink", "LocalStorageProp", "Builder", "BuilderParam", "Styles", "Extend",
    "AnimatableExtend", "Require", "Local", "Param", "Once", "Event", "Monitor", "Computed",
    "Trace", "Provider", "Consumer", "Sendable", "Concurrent", "Preview", "Recycle", "Track",
    "DecorateParam", "AnimatableExtend", "Type",
]);

const STATE_DECORATORS = new Set([
    "State", "Prop", "Link", "Provide", "Consume", "ObjectLink", "StorageLink", "StorageProp",
    "LocalStorageLink", "LocalStorageProp", "Local", "Param", "Once", "Event", "Provider",
    "Consumer", "Computed", "Trace", "Monitor",
]);

const NAMESPACE_ALLOWED = new Set([
    "lexical_declaration", "variable_declaration", "function_declaration", "class_declaration",
    "struct_declaration", "interface_declaration", "type_alias_declaration", "enum_declaration",
    "internal_module", "import_statement", "export_statement", "ambient_declaration",
    "empty_statement", "function_signature", "abstract_class_declaration", "comment",
]);

const FUNCTION_SCOPES = new Set([
    "function_declaration", "function_expression", "arrow_function", "generator_function",
    "generator_function_declaration", "method_definition", "function_signature",
]);

export function collectArkUIStructureDiagnostics(document, maxProblems = 100) {
    return collect(document, maxProblems, (rule) => rule.group === "arkui");
}

export function collectArkTSDiagnostics(document, maxProblems = 100) {
    return collect(document, maxProblems, () => true);
}

function collect(document, maxProblems, predicate) {
    if (!/\.ets$/iu.test(document.uri)) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const diagnostics = [];
    const context = { document, tree, diagnostics, maxProblems, text: document.getText() };
    for (const rule of RULES.filter(predicate)) {
        if (diagnostics.length >= maxProblems) {
            break;
        }
        rule.check(context);
    }
    return diagnostics;
}

function push(context, rule, node, message = rule.message) {
    if (context.diagnostics.length >= context.maxProblems || !isReliable(node)) {
        return;
    }
    context.diagnostics.push({
        severity: rule.severity,
        range: { start: node.startPosition, end: node.endPosition },
        message,
        code: rule.id,
        source: "arkts-lsp",
    });
}

// The bundled grammar mis-parses a few constructs (see parser.js). Anything inside
// or around an ERROR node is not trustworthy enough to report a lint rule on.
function isReliable(node) {
    let current = node;
    while (current) {
        if (current.type === "ERROR") {
            return false;
        }
        current = current.parent;
    }
    return node.text.length <= 400;
}

function walk(node, visit) {
    visit(node);
    for (const child of node.children) {
        walk(child, visit);
    }
}

function each(context, type, visit) {
    walk(context.tree.rootNode, (node) => {
        if (node.type === type) {
            visit(node);
        }
    });
}

function ancestorOfType(node, types, stopAt = "program") {
    let current = node.parent;
    while (current && current.type !== stopAt) {
        if (types.has(current.type)) {
            return current;
        }
        current = current.parent;
    }
    return null;
}

function decoratorNames(node) {
    return getDecoratorNames(node);
}

function textOf(node) {
    return node.text.replace(/\s+/gu, " ").trim();
}

const RULES = [
    {
        id: "arkts-no-var",
        severity: WARNING,
        message: 'Use "let" instead of "var" (arkts-no-var)',
        check(context) {
            each(context, "variable_declaration", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-any-unknown",
        severity: WARNING,
        message: 'Use explicit types instead of "any", "unknown" (arkts-no-any-unknown)',
        check(context) {
            each(context, "predefined_type", (node) => {
                if (node.text === "any" || node.text === "unknown") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-delete",
        severity: WARNING,
        message: '"delete" operator is not supported (arkts-no-delete)',
        check(context) {
            each(context, "unary_expression", (node) => {
                if (/^delete\b/u.test(textOf(node))) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-in",
        severity: WARNING,
        message: '"in" operator is not supported (arkts-no-in)',
        check(context) {
            each(context, "binary_expression", (node) => {
                if (binaryOperator(node) === "in" && !/\n/u.test(node.text)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-for-in",
        severity: WARNING,
        message: '"for .. in" is not supported (arkts-no-for-in)',
        check(context) {
            each(context, "for_in_statement", (node) => {
                if (/\bof\b/u.test(textOf(node))) {
                    return;
                }
                push(context, this, node);
            });
        },
    },
    {
        id: "arkts-no-with",
        severity: WARNING,
        message: '"with" statement is not supported (arkts-no-with)',
        check(context) {
            each(context, "with_statement", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-generators",
        severity: WARNING,
        message: "Generator functions are not supported (arkts-no-generators)",
        check(context) {
            each(context, "generator_function", (node) => push(context, this, node));
            each(context, "generator_function_declaration", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-nested-funcs",
        severity: WARNING,
        message: "Nested functions are not supported (arkts-no-nested-funcs)",
        check(context) {
            each(context, "function_declaration", (node) => {
                if (ancestorOfType(node, FUNCTION_SCOPES)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-func-expressions",
        severity: WARNING,
        message: "Use arrow functions instead of function expressions (arkts-no-func-expressions)",
        check(context) {
            each(context, "function_expression", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-generic-lambdas",
        severity: WARNING,
        message: "Use generic functions instead of generic arrow functions (arkts-no-generic-lambdas)",
        check(context) {
            each(context, "arrow_function", (node) => {
                if (node.children.some((child) => child.type === "type_parameters")) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-spread",
        severity: WARNING,
        message: "It is possible to spread only arrays or classes derived from arrays into the rest parameter or array literals (arkts-no-spread)",
        check(context) {
            each(context, "spread_element", (node) => {
                if (node.parent?.type === "object") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-definite-assignment",
        severity: WARNING,
        message: "Definite assignment assertions are not supported (arkts-no-definite-assignment)",
        check(context) {
            each(context, "variable_declarator", (node) => {
                if (/^[^=]*!:/u.test(node.text)) {
                    push(context, this, node);
                }
            });
            each(context, "public_field_definition", (node) => {
                if (/^[^=]*!:/u.test(node.text)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-ctor-prop-decls",
        severity: WARNING,
        message: 'Declaring fields in "constructor" is not supported (arkts-no-ctor-prop-decls)',
        check(context) {
            each(context, "method_definition", (node) => {
                if (node.children[0]?.text !== "constructor") {
                    return;
                }
                const parameters = node.children.find((child) => child.type === "formal_parameters");
                for (const parameter of parameters?.children ?? []) {
                    if (parameter.children.some((child) => child.type === "accessibility_modifier")) {
                        push(context, this, parameter);
                    }
                }
            });
        },
    },
    {
        id: "arkts-no-types-in-catch",
        severity: WARNING,
        message: "Type annotation in catch clause is not supported (arkts-no-types-in-catch)",
        check(context) {
            each(context, "catch_clause", (node) => {
                for (const child of node.children) {
                    if (child.type === "type_annotation") {
                        push(context, this, child);
                    }
                }
            });
        },
    },
    {
        id: "arkts-no-destruct-decls",
        severity: WARNING,
        message: "Destructuring variable declarations are not supported (arkts-no-destruct-decls)",
        check(context) {
            each(context, "variable_declarator", (node) => {
                if (node.children.length > 1 && ["array_pattern", "object_pattern"].includes(node.children[0]?.type)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-destruct-params",
        severity: WARNING,
        message: "Destructuring parameter declarations are not supported (arkts-no-destruct-params)",
        check(context) {
            each(context, "formal_parameters", (node) => {
                for (const parameter of node.children) {
                    const pattern = parameter.children.find((child) => child.type === "array_pattern" || child.type === "object_pattern");
                    if (pattern) {
                        push(context, this, pattern);
                    }
                }
            });
        },
    },
    {
        id: "arkts-no-destruct-assignment",
        severity: WARNING,
        message: "Destructuring assignment is not supported (arkts-no-destruct-assignment)",
        check(context) {
            each(context, "assignment_expression", (node) => {
                if (["array_pattern", "object_pattern"].includes(node.children[0]?.type)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-as-const",
        severity: WARNING,
        message: '"as const" assertions are not supported (arkts-no-as-const)',
        check(context) {
            each(context, "as_expression", (node) => {
                if (/\bas\s+const$/u.test(textOf(node))) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-as-casts",
        severity: WARNING,
        message: 'Only "as T" syntax is supported for type casts (arkts-as-casts)',
        check(context) {
            each(context, "type_assertion", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-utility-types",
        severity: WARNING,
        message: "Some of utility types are not supported (arkts-no-utility-types)",
        check(context) {
            each(context, "type_identifier", (node) => {
                if (UTILITY_TYPES.has(node.text)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-multiple-static-blocks",
        severity: WARNING,
        message: "Only one static block is supported (arkts-no-multiple-static-blocks)",
        check(context) {
            each(context, "class_body", (node) => {
                const blocks = node.children.filter((child) => child.type === "class_static_block");
                for (const block of blocks.slice(1)) {
                    push(context, this, block);
                }
            });
        },
    },
    {
        id: "arkts-no-indexed-signatures",
        severity: WARNING,
        message: "Indexed signatures are not supported (arkts-no-indexed-signatures)",
        check(context) {
            each(context, "index_signature", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-intersection-types",
        severity: WARNING,
        message: "Use inheritance instead of intersection types (arkts-no-intersection-types)",
        check(context) {
            each(context, "intersection_type", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-conditional-types",
        severity: WARNING,
        message: "Conditional types are not supported (arkts-no-conditional-types)",
        check(context) {
            each(context, "conditional_type", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-typing-with-this",
        severity: WARNING,
        message: 'Type notation using "this" is not supported (arkts-no-typing-with-this)',
        check(context) {
            each(context, "this_type", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-mapped-types",
        severity: WARNING,
        message: "Mapped type expression is not supported (arkts-no-mapped-types)",
        check(context) {
            each(context, "mapped_type_clause", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-props-by-index",
        severity: WARNING,
        message: "Indexed access is not supported for fields (arkts-no-props-by-index)",
        check(context) {
            each(context, "subscript_expression", (node) => {
                const index = node.children[1];
                if (index && (index.type === "string" || index.type === "template_string")) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-aliases-by-index",
        severity: WARNING,
        message: "Indexed access types are not supported (arkts-no-aliases-by-index)",
        check(context) {
            const TYPE_CONTEXT = new Set([
                "type_annotation", "type_alias_declaration", "type_arguments", "union_type", "intersection_type",
                "type_parameter", "array_type", "generic_type", "conditional_type", "parenthesized_type",
            ]);
            each(context, "lookup_type", (node) => {
                if (node.parent && TYPE_CONTEXT.has(node.parent.type)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-is",
        severity: WARNING,
        message: 'Type guarding is supported with "instanceof" and "as" (arkts-no-is)',
        check(context) {
            each(context, "type_predicate", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-type-query",
        severity: WARNING,
        message: '"typeof" operator is allowed only in expression contexts (arkts-no-type-query)',
        check(context) {
            each(context, "type_query", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-enum-mixed-types",
        severity: WARNING,
        message: "Enumeration members can be initialized only with compile time expressions of the same type (arkts-no-enum-mixed-types)",
        check(context) {
            each(context, "enum_declaration", (node) => {
                const body = node.children.find((child) => child.type === "enum_body");
                if (!body) {
                    return;
                }
                const kinds = new Set();
                for (const member of body.children) {
                    if (member.type !== "enum_assignment") {
                        kinds.add("number");
                        continue;
                    }
                    const value = member.children[1];
                    if (!value) {
                        continue;
                    }
                    kinds.add(value.type === "string" ? "string" : "number");
                }
                if (kinds.size > 1) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-enum-merging",
        severity: WARNING,
        message: '"enum" declaration merging is not supported (arkts-no-enum-merging)',
        check(context) {
            const seen = new Set();
            each(context, "enum_declaration", (node) => {
                const name = node.children[0]?.text;
                if (!name) {
                    return;
                }
                if (seen.has(name)) {
                    push(context, this, node.children[0]);
                }
                seen.add(name);
            });
        },
    },
    {
        id: "arkts-no-ns-statements",
        severity: WARNING,
        message: "Non-declaration statements in namespaces are not supported (single semicolons are considered as empty non-declaration statements) (arkts-no-ns-statements)",
        check(context) {
            each(context, "internal_module", (node) => {
                const body = node.children.find((child) => child.type === "statement_block");
                for (const child of body?.children ?? []) {
                    if (!NAMESPACE_ALLOWED.has(child.type)) {
                        push(context, this, child);
                    }
                }
            });
        },
    },
    {
        id: "arkts-no-side-effects-imports",
        severity: WARNING,
        message: "Importing a module for side-effects only is not supported (arkts-no-side-effects-imports)",
        check(context) {
            each(context, "import_statement", (node) => {
                if (node.children.length === 1 && node.children[0].type === "string") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-import-default-as",
        severity: WARNING,
        message: '"import default as ..." is not supported (arkts-no-import-default-as)',
        check(context) {
            each(context, "import_specifier", (node) => {
                if (node.children[0]?.text === "default") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-require",
        severity: WARNING,
        message: '"require" and "import" assignment are not supported (arkts-no-require)',
        check(context) {
            each(context, "call_expression", (node) => {
                if (node.children[0]?.type === "identifier" && node.children[0].text === "require") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-export-assignment",
        severity: WARNING,
        message: '"export = ..." assignment is not supported (arkts-no-export-assignment)',
        check(context) {
            each(context, "export_statement", (node) => {
                if (/^export\s*=/u.test(textOf(node))) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-ambient-decls",
        severity: WARNING,
        message: "Ambient module declaration is not supported (arkts-no-ambient-decls)",
        check(context) {
            each(context, "ambient_declaration", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-module-wildcards",
        severity: WARNING,
        message: "Wildcards in module names are not supported (arkts-no-module-wildcards)",
        check(context) {
            each(context, "ambient_declaration", (node) => {
                if (/module\s+["'][^"']*\*/u.test(node.text)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-prototype-assignment",
        severity: WARNING,
        message: "Prototype assignment is not supported (arkts-no-prototype-assignment)",
        check(context) {
            each(context, "assignment_expression", (node) => {
                if (/\.prototype\s*\./u.test(node.children[0]?.text ?? "")) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-globalthis",
        severity: WARNING,
        message: '"globalThis" is not supported (arkts-no-globalthis)',
        check(context) {
            each(context, "identifier", (node) => {
                if (node.text === "globalThis") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-func-apply-bind-call",
        severity: WARNING,
        message: '"Function.apply", "Function.bind", "Function.call" are not supported (arkts-no-func-apply-bind-call)',
        check(context) {
            each(context, "call_expression", (node) => {
                const callee = node.children[0];
                if (callee?.type !== "member_expression") {
                    return;
                }
                const property = callee.children[1]?.text;
                if (property === "apply" || property === "bind" || property === "call") {
                    push(context, this, callee);
                }
            });
        },
    },
    {
        id: "arkts-no-symbol",
        severity: WARNING,
        message: '"Symbol()" API is not supported (arkts-no-symbol)',
        check(context) {
            each(context, "call_expression", (node) => {
                if (node.children[0]?.type === "identifier" && node.children[0].text === "Symbol") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-comma-outside-loops",
        severity: WARNING,
        message: 'The comma operator "," is supported only in "for" loops (arkts-no-comma-outside-loops)',
        check(context) {
            each(context, "sequence_expression", (node) => {
                if (/[\n{}]/u.test(node.text) || ancestorOfType(node, new Set(["for_statement"]))) {
                    return;
                }
                push(context, this, node);
            });
        },
    },
    {
        id: "arkts-no-jsx",
        severity: WARNING,
        message: "JSX expressions are not supported (arkts-no-jsx)",
        check(context) {
            each(context, "jsx_expression", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-decorators-except-arkui",
        severity: ERROR,
        message: "No decorators except ArkUI decorators are currently allowed (arkts-no-decorators-except-arkui)",
        check(context) {
            each(context, "decorator", (node) => {
                const head = node.children[0];
                const name = head?.type === "call_expression" ? head.children[0]?.text ?? "" : head?.text ?? "";
                if (name && !ARKUI_DECORATORS.has(name)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-misplaced-imports",
        severity: WARNING,
        message: '"import" statements after other statements are not allowed (arkts-no-misplaced-imports)',
        check(context) {
            let seenStatement = false;
            for (const child of context.tree.rootNode.children) {
                if (child.type === "import_statement") {
                    if (seenStatement) {
                        push(context, this, child);
                    }
                    continue;
                }
                if (child.type === "empty_statement" || child.type === "comment") {
                    continue;
                }
                seenStatement = true;
            }
        },
    },
    {
        id: "arkts-no-class-literals",
        severity: WARNING,
        message: "Class literals are not supported (arkts-no-class-literals)",
        check(context) {
            each(context, "class", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-decl-merging",
        severity: WARNING,
        message: "Declaration merging is not supported (arkts-no-decl-merging)",
        check(context) {
            for (const type of ["class_declaration", "interface_declaration", "internal_module"]) {
                const seen = new Set();
                each(context, type, (node) => {
                    const name = declarationName(node);
                    if (!name) {
                        return;
                    }
                    if (seen.has(name)) {
                        push(context, this, node);
                    }
                    seen.add(name);
                });
            }
            const functions = new Map();
            each(context, "function_declaration", (node) => {
                if (!node.children.some((child) => child.type === "statement_block")) {
                    return;
                }
                const name = declarationName(node);
                if (!name) {
                    return;
                }
                if (functions.has(name)) {
                    push(context, this, node);
                }
                functions.set(name, node);
            });
        },
    },
    {
        id: "arkts-unique-names",
        severity: WARNING,
        message: "Use unique names for types and namespaces. (arkts-unique-names)",
        check(context) {
            const seen = new Map();
            for (const type of ["class_declaration", "interface_declaration", "type_alias_declaration", "struct_declaration"]) {
                each(context, type, (node) => {
                    const name = declarationName(node);
                    if (!name) {
                        return;
                    }
                    const previous = seen.get(name);
                    if (previous && previous !== type) {
                        push(context, this, node);
                    }
                    seen.set(name, type);
                });
            }
        },
    },
    {
        id: "arkts-no-call-signatures",
        severity: WARNING,
        message: 'Use "class" instead of a type with call signature (arkts-no-call-signatures)',
        check(context) {
            each(context, "call_signature", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-ctor-signatures-type",
        severity: WARNING,
        message: 'Use "class" instead of a type with constructor signature (arkts-no-ctor-signatures-type)',
        check(context) {
            each(context, "constructor_type", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-ctor-signatures-iface",
        severity: WARNING,
        message: "Construct signatures are not supported in interfaces (arkts-no-ctor-signatures-iface)",
        check(context) {
            each(context, "construct_signature", (node) => push(context, this, node));
        },
    },
    {
        id: "arkts-no-import-assertions",
        severity: WARNING,
        message: "Import assertions are not supported (arkts-no-import-assertions)",
        check(context) {
            each(context, "import_statement", (node) => {
                for (const child of node.children) {
                    if (child.type === "import_attribute") {
                        push(context, this, child);
                    }
                }
            });
        },
    },
    {
        id: "arkts-no-new-target",
        severity: WARNING,
        message: '"new.target" is not supported (arkts-no-new-target)',
        check(context) {
            each(context, "meta_property", (node) => {
                if (node.text === "new.target") {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-limited-throw",
        severity: WARNING,
        message: '"throw" statements cannot accept values of arbitrary types (arkts-limited-throw)',
        check(context) {
            each(context, "throw_statement", (node) => {
                const value = node.children[0];
                if (value && ["string", "number", "template_string", "true", "false", "null", "array", "object"].includes(value.type)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "arkts-no-untyped-obj-literals",
        severity: WARNING,
        message: "Object literal must correspond to some explicitly declared class or interface (arkts-no-untyped-obj-literals)",
        check(context) {
            each(context, "variable_declarator", (node) => {
                if (node.children.some((child) => child.type === "type_annotation")) {
                    return;
                }
                const value = node.children.find((child) => child.type === "object");
                if (value && value.children.length > 0) {
                    push(context, this, value);
                }
            });
        },
    },
    {
        id: "arkts-unknown-member",
        severity: ERROR,
        message: "Unknown member.",
        check(context) {
            const types = new Map();
            const collect = (node) => {
                const info = typeMembers(node);
                if (info) {
                    types.set(node, info);
                }
            };
            each(context, "struct_declaration", collect);
            each(context, "class_declaration", collect);
            each(context, "member_expression", (node) => {
                const object = node.children[0];
                const property = node.children[1];
                if (object?.type !== "this" || property?.type !== "property_identifier") {
                    return;
                }
                const owner = enclosingType(node);
                const info = owner ? types.get(owner) : null;
                if (!info || info.inherits || info.members.has(property.text)) {
                    return;
                }
                push(context, this, property, `Property '${property.text}' does not exist on type '${info.name}'.`);
            });
        },
    },
    {
        id: "styles-must-be-global",
        group: "arkui",
        severity: ERROR,
        message: "@Styles 和 @Extend 只能在全局定义。",
        check(context) {
            each(context, "class_body", (node) => {
                for (const member of node.children) {
                    const names = decoratorNames(member);
                    if (names.includes("Styles") || names.includes("Extend")) {
                        push(context, this, member);
                    }
                }
            });
        },
    },
    {
        id: "builder-must-be-struct-or-global",
        group: "arkui",
        severity: ERROR,
        message: "@Builder 只能写在 struct 或全局函数上。",
        check(context) {
            each(context, "class_declaration", (node) => {
                const body = node.children.find((child) => child.type === "class_body");
                for (const member of body?.children ?? []) {
                    if (member.type === "method_definition" && decoratorNames(member).includes("Builder")) {
                        push(context, this, member);
                    }
                }
            });
        },
    },
    {
        id: "const-without-initializer",
        severity: ERROR,
        message: "const 声明必须初始化。",
        check(context) {
            each(context, "lexical_declaration", (node) => {
                if (!/^const\b/u.test(textOf(node)) || ancestorOfType(node, new Set(["ambient_declaration"]))) {
                    return;
                }
                for (const declarator of node.children) {
                    const initializer = declarator.children.slice(1).filter((child) => child.type !== "type_annotation");
                    if (declarator.type === "variable_declarator" && initializer.length === 0) {
                        push(context, this, declarator);
                    }
                }
            });
        },
    },
    {
        id: "struct-missing-build",
        group: "arkui",
        severity: ERROR,
        message: "struct 缺少 build() 方法。",
        check(context) {
            each(context, "struct_declaration", (node) => pushIfMissingBuild(context, this, node));
        },
    },
    {
        id: "struct-build-parameters",
        group: "arkui",
        severity: ERROR,
        message: "build() 不能带参数。",
        check(context) {
            each(context, "struct_declaration", (node) => {
                const build = buildMethod(node);
                const parameters = build?.children.find((child) => child.type === "formal_parameters");
                if (parameters && parameters.children.length > 0) {
                    push(context, this, parameters);
                }
            });
        },
    },
    {
        id: "struct-build-return-type",
        group: "arkui",
        severity: ERROR,
        message: "build() 不能声明返回类型。",
        check(context) {
            each(context, "struct_declaration", (node) => {
                const build = buildMethod(node);
                const annotation = build?.children.find((child) => child.type === "type_annotation");
                if (annotation) {
                    push(context, this, annotation);
                }
            });
        },
    },
    {
        id: "entry-without-component",
        group: "arkui",
        severity: ERROR,
        message: "@Entry 必须和 @Component 一起使用。",
        check(context) {
            each(context, "struct_declaration", (node) => {
                const names = decoratorNames(node);
                if (names.includes("Entry") && !names.includes("Component") && !names.includes("ComponentV2")) {
                    push(context, this, node.children.find((child) => child.type === "decorator"));
                }
            });
        },
    },
    {
        id: "component-must-be-struct",
        group: "arkui",
        severity: ERROR,
        message: "@Component 只能修饰 struct。",
        check(context) {
            each(context, "class_declaration", (node) => {
                const names = decoratorNames(node);
                if (names.includes("Component") || names.includes("ComponentV2")) {
                    push(context, this, node.children.find((child) => child.type === "decorator"));
                }
            });
        },
    },
    {
        id: "single-entry-per-file",
        group: "arkui",
        severity: ERROR,
        message: "一个 .ets 文件只能有一个 @Entry 组件。",
        check(context) {
            const entries = [];
            each(context, "struct_declaration", (node) => {
                if (decoratorNames(node).includes("Entry")) {
                    entries.push(node);
                }
            });
            for (const node of entries.slice(1)) {
                push(context, this, node.children.find((child) => child.type === "decorator"));
            }
        },
    },
    {
        id: "struct-no-extends",
        group: "arkui",
        severity: ERROR,
        message: "struct 不支持继承。",
        check(context) {
            each(context, "struct_declaration", (node) => {
                const header = node.text.slice(0, Math.max(0, node.text.indexOf("{")));
                if (/\bextends\b/u.test(header)) {
                    push(context, this, node);
                }
            });
        },
    },
    {
        id: "state-decorator-outside-struct",
        group: "arkui",
        severity: ERROR,
        message: "状态装饰器只能在 struct 中使用。",
        check(context) {
            each(context, "public_field_definition", (node) => {
                const names = decoratorNames(node);
                if (!names.some((name) => STATE_DECORATORS.has(name))) {
                    return;
                }
                if (node.parent?.parent?.type !== "struct_declaration") {
                    push(context, this, node.children.find((child) => child.type === "decorator"));
                }
            });
        },
    },
];

// Members the ArkUI framework puts on every custom component.
const COMPONENT_MEMBERS = new Set([
    "getUIContext", "getUniqueId", "getHostContext", "getFocusController", "getPromptAction",
    "getRouter", "queryNavDestinationInfo", "queryNavigationInfo",
]);

function typeMembers(node) {
    const body = node.children.find((child) => child.type === "class_body");
    const nameNode = node.children.find((child) => child.type === "type_identifier");
    if (!body || !nameNode) {
        return null;
    }
    const members = new Set(["constructor", ...COMPONENT_MEMBERS]);
    for (const member of body.children) {
        if (member.type !== "public_field_definition" && member.type !== "method_definition" && member.type !== "accessor") {
            continue;
        }
        const named = member.children.find((child) => child.type === "property_identifier" || child.type === "identifier");
        if (named) {
            members.add(named.text);
        }
    }
    const header = node.text.slice(0, Math.max(0, node.text.indexOf("{")));
    return { name: nameNode.text, members, inherits: /\bextends\b/u.test(header) };
}

function enclosingType(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "function_declaration" || current.type === "function_expression"
            || current.type === "generator_function" || current.type === "generator_function_declaration") {
            return null;
        }
        if (current.type === "object") {
            return null;
        }
        if (current.type === "struct_declaration" || current.type === "class_declaration") {
            return current;
        }
        current = current.parent;
    }
    return null;
}

function declarationName(node) {
    const named = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
    return named?.text ?? null;
}

function binaryOperator(node) {
    const [left, right] = node.children;
    if (!left || !right) {
        return "";
    }
    const text = textOf(node);
    if (!text.startsWith(textOf(left)) || !text.endsWith(textOf(right))) {
        return "";
    }
    return text.slice(textOf(left).length, text.length - textOf(right).length).trim();
}

function buildMethod(structNode) {
    const body = structNode.children.find((child) => child.type === "class_body");
    return body?.children.find((child) => child.type === "method_definition" && child.children[0]?.text === "build") ?? null;
}

function pushIfMissingBuild(context, rule, node) {
    if (!buildMethod(node)) {
        push(context, rule, node.children.find((child) => child.type === "type_identifier") ?? node);
    }
}
