import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeSdkRoot } from "../dist/sdk-resolver.js";

const root = mkdtempSync(join(tmpdir(), "arkts-sdk-"));
const sdk = join(root, "sdk");
mkdirSync(join(sdk, "default/openharmony/ets/api"), { recursive: true });
mkdirSync(join(sdk, "12/openharmony/ets/api"), { recursive: true });
mkdirSync(join(sdk, "9/openharmony/ets/api"), { recursive: true });

assert.equal(normalizeSdkRoot(sdk), join(sdk, "default"));
assert.equal(normalizeSdkRoot(join(sdk, "12")), join(sdk, "12"));
assert.equal(normalizeSdkRoot("/definitely/missing"), null);

const versioned = join(root, "versioned");
mkdirSync(join(versioned, "5.0.0/openharmony/ets"), { recursive: true });
mkdirSync(join(versioned, "6.0.0/openharmony/ets"), { recursive: true });
assert.equal(normalizeSdkRoot(versioned), join(versioned, "6.0.0"));

const direct = join(root, "direct");
mkdirSync(join(direct, "openharmony/ets"), { recursive: true });
assert.equal(normalizeSdkRoot(direct), direct);

writeFileSync(join(root, "file.txt"), "x");
assert.equal(normalizeSdkRoot(join(root, "file.txt")), null);

console.log("sdk root checks passed");
