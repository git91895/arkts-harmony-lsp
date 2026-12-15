# Third-party notices

This package uses or contains the following third-party components:

- **ohos-typescript** (`ohos-typescript@4.9.5-r11`), Apache License 2.0. Used as the fallback
  ArkTS compiler/linter when no local DevEco SDK is available. See the license files in the
  installed `ohos-typescript` package.
- **tree-sitter** and **tree-sitter-arkts**, MIT License. The vendored grammar in
  `vendor/tree-sitter-arkts` is based on upstream 0.3.0 with a small export-shape shim and the
  missing upstream `common/` and `queries/` files restored.
- **vscode-languageserver**, MIT License.
- The ETS parser option list in `dist/ets-options.json` is derived from the ArkTS toolchain
  configuration bundled with DevEco Studio, so the fallback compiler can parse ArkUI component
  syntax without a local SDK.
