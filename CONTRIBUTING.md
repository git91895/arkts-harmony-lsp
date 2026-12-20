# Contributing

Thanks for improving `arkts-harmony-lsp`.

## Development

- Node.js 22 or newer is required.
- Runtime sources live directly in `dist/*.js`; there is no build step. Please keep the formatting and
  style of the surrounding file.
- `npm ci` is the supported way to install dependencies.
- DevEco Studio is optional for development. Compiler checks use the local SDK when present and the
  bundled `ohos-typescript` package otherwise. DevEco is still required for the Code Linter and the
  SDK-dependent test group.

## Tests

```bash
npm test                 # unit/rule checks, no SDK required
npm run test:sdk         # 7 SDK checks; prints SKIP when no SDK is found
npm run smoke            # starts the real LSP process, no SDK required
npm run smoke:prebuild   # loads the tree-sitter-arkts prebuild for this platform
npm run test:lsp         # settings-change and watched-file LSP paths
npm run test:compiler    # compiler worker, local SDK or bundled ohos-typescript
npm run test:compiler:bundled  # force the bundled compiler
npm run test:codelinter  # Code Linter, needs DevEco; creates a temporary fixture
npm run test:all         # unit + sdk
```

Set `OHOS_SDK_ROOT` if the SDK is not in a standard DevEco location. Use `REQUIRE_SDK=1`,
`REQUIRE_COMPILER=1`, or `REQUIRE_CODELINTER=1` when a missing tool must fail the run.

## Pull requests

- Add or update tests for behavior changes.
- Do not add machine-specific absolute paths, credentials, or generated `node_modules`.
- Update `CHANGELOG.md` and both README files when user-facing behavior changes.
- Keep packaging in mind: `npm pack --dry-run` must not contain `node_modules` or `binding.gyp`.
