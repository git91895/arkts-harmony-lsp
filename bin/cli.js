#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
    console.log(`arkts-lsp ${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}

Usage: arkts-lsp [--stdio]

Starts the ArkTS language server over stdin/stdout. --stdio is accepted for
editor compatibility; the server always uses the stdio transport.`);
    process.exit(0);
}
if (args.includes("--version") || args.includes("-v")) {
    console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
    process.exit(0);
}
await import("../dist/index.js");
