import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    defaultDevEcoHomes,
    devEcoHomeCandidates,
    normalizeDevEcoHome,
    sdkRootCandidates,
} from "../dist/deveco-paths.js";
import { findCodeLinterCli } from "../dist/code-linter.js";
import { sdkRoot } from "../dist/sdk-resolver.js";
import { resolveOhpmFile } from "../dist/harmony-project.js";

assert.equal(normalizeDevEcoHome("/Applications/DevEco-Studio.app"), "/Applications/DevEco-Studio.app/Contents");
assert.equal(normalizeDevEcoHome("/opt/DevEco-Studio"), "/opt/DevEco-Studio");

const linuxHomes = defaultDevEcoHomes({ platform: "linux", homedir: "/home/dev", env: {} });
assert.ok(linuxHomes.includes("/opt/DevEco-Studio"));
assert.ok(linuxHomes.includes("/home/dev/DevEco-Studio"));

const winHomes = defaultDevEcoHomes({
    platform: "win32",
    homedir: "C:/Users/dev",
    env: { ProgramFiles: "C:/Program Files", LOCALAPPDATA: "C:/Users/dev/AppData/Local" },
});
assert.ok(winHomes.some((entry) => entry.includes("Application/Huawei/DevEco Studio")));
assert.ok(winHomes.some((entry) => entry.includes("DevecoStudio")));
assert.ok(winHomes.some((entry) => entry.includes("D:/Program Files/Huawei/DevEco Studio")));

const linuxSdk = sdkRootCandidates({
    platform: "linux",
    homedir: "/home/dev",
    env: { DEVECO_HOME: "/opt/DevEco-Studio", OHOS_SDK_ROOT: "/custom/sdk" },
});
assert.equal(linuxSdk[0], "/custom/sdk");
assert.ok(linuxSdk.includes("/opt/DevEco-Studio/sdk/default"));
assert.ok(linuxSdk.includes("/home/dev/OpenHarmony/Sdk"));

const macCandidates = devEcoHomeCandidates({
    platform: "darwin",
    homedir: "/Users/dev",
    env: { DEVECO_HOME: "/Users/dev/DevEco-Studio.app" },
});
assert.equal(macCandidates[0], "/Users/dev/DevEco-Studio.app/Contents");

const root = mkdtempSync(join(tmpdir(), "arkts-deveco-"));
const app = join(root, "DevEco-Studio.app");
const contents = join(app, "Contents");
mkdirSync(join(contents, "sdk/default/openharmony/ets/api"), { recursive: true });
mkdirSync(join(contents, "plugins/codelinter/run"), { recursive: true });
writeFileSync(join(contents, "plugins/codelinter/run/index.js"), "export {}\n");

const previous = {
    DEVECO_HOME: process.env.DEVECO_HOME,
    OHOS_SDK_ROOT: process.env.OHOS_SDK_ROOT,
    DEVECO_CODELINTER_CLI: process.env.DEVECO_CODELINTER_CLI,
};
try {
    delete process.env.DEVECO_CODELINTER_CLI;
    process.env.OHOS_SDK_ROOT = join(root, "missing-sdk");
    process.env.DEVECO_HOME = app;
    assert.equal(sdkRoot(), join(contents, "sdk/default"));
    assert.equal(findCodeLinterCli(), join(contents, "plugins/codelinter/run/index.js"));
} finally {
    for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
}

const hvigorHome = [
    "/Applications/DevEco-Studio.app/Contents",
    process.env.DEVECO_HOME,
].find((home) => home && existsSync(join(home, "tools/hvigor/hvigor-ohos-plugin")));
if (hvigorHome) {
    const resolved = resolveOhpmFile(join(root, "Index.ets"), "@ohos/hvigor-ohos-plugin");
    assert.ok(resolved && resolved.includes("hvigor-ohos-plugin"), `hvigor plugin: ${resolved}`);
}

console.log("deveco path checks passed");
