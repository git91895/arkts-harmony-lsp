import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const groups = {
    unit: [
        "format-check.mjs",
        "diagnostics-check.mjs",
        "resource-check.mjs",
        "route-check.mjs",
        "unused-check.mjs",
        "json5-check.mjs",
        "config-check.mjs",
        "code-actions-check.mjs",
        "codelinter-cache-check.mjs",
        "definition-check.mjs",
        "project-check.mjs",
        "perf-check.mjs",
        "sdk-root-check.mjs",
        "deveco-paths-check.mjs",
        "dependency-map-check.mjs",
        "progress-check.mjs",
        "lsp-features-check.mjs",
        "security-check.mjs",
        "text-check.mjs",
        "type-check.mjs",
        "outline-check.mjs",
    ],
    sdk: [
        "apiversion-check.mjs",
        "component-args-check.mjs",
        "attribute-check.mjs",
        "completion-check.mjs",
        "hover-check.mjs",
        "page-diagnostics.mjs",
        "closed-diagnostics-check.mjs",
    ],
};

const group = process.argv[2];
if (!(group in groups)) {
    console.error("usage: node scripts/run-tests.mjs <unit|sdk>");
    process.exit(2);
}

if (group === "sdk") {
    const { listSdkModuleSpecifiers } = await import("../dist/sdk-resolver.js");
    if (listSdkModuleSpecifiers().length === 0) {
        console.log("SKIP: HarmonyOS SDK not found; set OHOS_SDK_ROOT to run the SDK-dependent tests.");
        if (process.env.REQUIRE_SDK === "1") {
            console.error("REQUIRE_SDK=1 was set, so a missing SDK is a failure.");
            process.exit(1);
        }
        process.exit(0);
    }
}

for (const script of groups[group]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${script}`, import.meta.url))], {
        stdio: "inherit",
        env: process.env,
    });
    if (result.error) {
        console.error(`failed to start ${script}: ${result.error.message}`);
        process.exit(1);
    }
    if (result.status !== 0) {
        process.exit(result.status ?? 1);
    }
}
