// Local validation exports; process-only public configuration leaves .env files intact.
const cp = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
function run(script, args = [], env = process.env) {
  const result = cp.spawnSync(
    process.execPath,
    [path.join(root, script), ...args],
    { cwd: root, env, stdio: "inherit" },
  );
  if (result.error || result.status !== 0)
    throw new Error("Foundation validation command failed.");
}
run("scripts/write-foundation-build-info.cjs");
for (const internal of [false, true]) {
  run(
    "node_modules/expo/bin/cli",
    [
      "export",
      "--platform",
      "web",
      "--clear",
      "--output-dir",
      internal ? "dist-foundation-internal" : "dist-foundation",
    ],
    {
      ...process.env,
      EXPO_PUBLIC_VOICE_ENGINE: "v2",
      EXPO_PUBLIC_DIAGNOSTICS: String(internal),
      EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT: "false",
      EXPO_PUBLIC_API_BASE_URL: "http://127.0.0.1:8000",
    },
  );
}
if (process.argv.includes("--check")) run("scripts/check-foundation-web.cjs");
