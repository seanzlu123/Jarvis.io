// Pinned, hash-verified native repair. No downloads, shell or fuzzy matching.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const root = path.resolve(__dirname, ".."),
  dependency = path.join(root, "node_modules/expo-audio");
const manifest = JSON.parse(
  fs.readFileSync(
    path.join(root, "patches/expo-audio-57.0.5-manifest.json"),
    "utf8",
  ),
);
if (
  JSON.parse(fs.readFileSync(path.join(dependency, "package.json"), "utf8"))
    .version !== manifest.version ||
  manifest.version !== "57.0.5"
)
  throw new Error("Native patch requires exactly expo-audio 57.0.5.");
const patch = fs
  .readFileSync(path.join(root, "patches/expo-audio+57.0.5.patch"), "utf8")
  .replace(/\r\n/g, "\n");
const sections = patch.split(/(?=^diff --git )/m).filter((s) => s.trim());
if (sections.length !== manifest.files.length || manifest.files.length !== 2)
  throw new Error("Unexpected native patch targets.");
const check = process.argv.includes("--check"),
  hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
const changes = [];
for (const entry of manifest.files) {
  if (!["ios/AudioStream.swift", "ios/AudioModule.swift"].includes(entry.file))
    throw new Error("Unexpected native patch file.");
  const prefix =
    "diff --git a/node_modules/expo-audio/" +
    entry.file +
    " b/node_modules/expo-audio/" +
    entry.file;
  const section = sections.find((s) => s.startsWith(prefix + "\n"));
  if (!section) throw new Error("Missing native patch section.");
  const target = path.join(dependency, entry.file);
  let source = fs.readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  if (hash(source) === entry.patched_sha256) continue;
  if (check || hash(source) !== entry.original_sha256)
    throw new Error(
      "Native source hash mismatch. Reinstall the pinned dependency; do not apply a partial repair.",
    );
  for (const hunk of section.split(/^@@[^\n]*\n/gm).slice(1)) {
    // Standard unified patches allow unprefixed empty context lines. Remove
    // only the terminal newline; internal empty lines represent source blanks.
    const lines = hunk.replace(/\n$/, "").split("\n")
      .filter((line) => line === "" || /^[ +\-]/.test(line))
      .map((line) => line === "" ? " " : line);
    const before =
      lines
        .filter((l) => !l.startsWith("+"))
        .map((l) => l.slice(1))
        .join("\n") + "\n";
    const after =
      lines
        .filter((l) => !l.startsWith("-"))
        .map((l) => l.slice(1))
        .join("\n") + "\n";
    const index = source.indexOf(before);
    if (index < 0 || source.indexOf(before, index + 1) >= 0)
      throw new Error("Native patch context mismatch.");
    source =
      source.slice(0, index) + after + source.slice(index + before.length);
  }
  if (hash(source) !== entry.patched_sha256)
    throw new Error("Native patch output hash mismatch.");
  changes.push({ target, source });
}
// Validate every file first. Never leave a half-applied repair after mismatch.
if (!check)
  for (const change of changes) fs.writeFileSync(change.target, change.source);
console.log(
  "Verified expo-audio 57.0.5: clock conversion and native capture identity (native rebuild required).",
);
