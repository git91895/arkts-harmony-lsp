// Force the bundled ohos-typescript fallback even when a local DevEco SDK exists.
process.env.ARKTS_FORCE_BUNDLED_COMPILER = "1";
await import("./compiler-check.mjs");
