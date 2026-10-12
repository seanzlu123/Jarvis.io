const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const cp = require("node:child_process");
const root = path.resolve(__dirname, "..");
const files = [];
function visit(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), {
    withFileTypes: true,
  })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (![".venv", "__pycache__", ".pytest_cache"].includes(entry.name))
        visit(relative);
    } else if (
      /\.(ts|tsx|py|swift|patch|json|cjs|podspec)$/.test(entry.name) &&
      relative !== "src\\foundationBuildInfo.ts" &&
      relative !== "src/foundationBuildInfo.ts" &&
      !entry.name.includes(".private.")
    )
      files.push(relative);
  }
}
for (const directory of ["src", "backend", "modules", "patches", "scripts"])
  visit(directory);
files.push(
  "App.tsx",
  "package.json",
  "package-lock.json",
  "app.json",
  "tsconfig.json",
  "backend/pyproject.toml",
  "backend/uv.lock",
  "shared/voice-personas.json",
);
const ordered = files.map((file) => file.replace(/\\/g, "/")).sort();
const hash = crypto.createHash("sha256");
for (const file of ordered) {
  hash.update(file);
  hash.update(
    fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n"),
  );
}
const versions = {};
for (const name of ["expo", "expo-audio", "expo-secure-store", "react-native"])
  versions[name] = require(
    path.join(root, "node_modules", name, "package.json"),
  ).version;
const baseline = cp
  .execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })
  .trim();
const info = {
  app_version: require(path.join(root, "app.json")).expo.version,
  revision: "foundation-1",
  source_fingerprint: hash.digest("hex").slice(0, 16),
  baseline_commit: baseline,
  dependencies: versions,
};
fs.writeFileSync(
  path.join(root, "src/foundationBuildInfo.ts"),
  "// Generated from source, excluding secrets and this file.\nexport const FOUNDATION_BUILD_INFO = " +
    JSON.stringify(info, null, 2) +
    " as const;\n",
);
console.log("Foundation source fingerprint: " + info.source_fingerprint);
