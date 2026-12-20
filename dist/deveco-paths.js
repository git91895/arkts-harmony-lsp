import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Shared DevEco Studio and HarmonyOS SDK discovery. SDK resolution, the
// compiler, and the Code Linter all read these helpers so DEVECO_HOME,
// OHOS_SDK_ROOT, and the platform defaults stay in one place.

function contextOf(overrides = {}) {
    return {
        platform: overrides.platform ?? process.platform,
        env: overrides.env ?? process.env,
        home: overrides.homedir ?? homedir(),
    };
}

function unique(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
        if (!value || seen.has(value)) {
            continue;
        }
        seen.add(value);
        result.push(value);
    }
    return result;
}

function trimEnv(env, name) {
    const value = env?.[name];
    return typeof value === "string" ? value.trim() : "";
}

// A macOS DEVECO_HOME may point at DevEco-Studio.app; the SDK and plugins live
// under Contents/. Other platforms already point at the install root.
export function normalizeDevEcoHome(candidate) {
    if (!candidate) {
        return null;
    }
    const trimmed = candidate.replace(/[/\\]+$/u, "");
    if (!trimmed) {
        return null;
    }
    if (trimmed.endsWith(".app")) {
        return join(trimmed, "Contents");
    }
    const contents = join(trimmed, "Contents");
    if (existsSync(join(contents, "sdk")) || existsSync(join(contents, "plugins"))) {
        return contents;
    }
    return trimmed;
}

export function defaultDevEcoHomes(overrides = {}) {
    const { platform, env, home } = contextOf(overrides);
    const roots = [];
    if (platform === "darwin") {
        roots.push("/Applications/DevEco-Studio.app/Contents");
        roots.push(join(home, "Applications/DevEco-Studio.app/Contents"));
    } else if (platform === "win32") {
        for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]) {
            if (base) {
                roots.push(join(base, "Huawei/DevEco Studio"));
                roots.push(join(base, "Huawei/DevecoStudio"));
            }
        }
        roots.push(join(home, "AppData/Local/Huawei/DevEco Studio"));
        roots.push(join(home, "AppData/Local/Huawei/DevecoStudio"));
        for (const drive of ["C:", "D:", "E:"]) {
            roots.push(`${drive}/Program Files/Huawei/DevEco Studio`);
            roots.push(`${drive}/Program Files (x86)/Huawei/DevEco Studio`);
            roots.push(`${drive}/Application/Huawei/DevEco Studio`);
            roots.push(`${drive}/Huawei/DevEco Studio`);
        }
    } else {
        roots.push("/opt/DevEco-Studio");
        roots.push("/opt/deveco-studio");
        roots.push(join(home, "DevEco-Studio"));
        roots.push("/usr/local/DevEco-Studio");
    }
    return unique(roots);
}

export function devEcoHomeCandidates(overrides = {}) {
    const { env } = contextOf(overrides);
    const configured = normalizeDevEcoHome(trimEnv(env, "DEVECO_HOME"));
    return unique([configured, ...defaultDevEcoHomes(overrides)]);
}

export function sdkRootCandidates(overrides = {}) {
    const { platform, env, home } = contextOf(overrides);
    const roots = [];
    const configuredSdk = trimEnv(env, "OHOS_SDK_ROOT");
    if (configuredSdk) {
        roots.push(configuredSdk);
    }
    for (const deveco of devEcoHomeCandidates(overrides)) {
        roots.push(join(deveco, "sdk/default"));
        roots.push(join(deveco, "sdk"));
    }
    if (platform === "darwin") {
        roots.push(join(home, "Library/OpenHarmony/Sdk"));
    }
    roots.push(join(home, "OpenHarmony/Sdk"));
    return unique(roots);
}

export function describeSdkSearch(overrides = {}) {
    return sdkRootCandidates(overrides);
}

export function describeDevEcoSearch(overrides = {}) {
    return devEcoHomeCandidates(overrides);
}
