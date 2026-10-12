/// <reference types="node" />
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
const root = process.cwd();
const patch = readFileSync(
  path.join(root, "patches/expo-audio+57.0.5.patch"),
  "utf8",
).replace(/\r\n/g, "\n");
const manifest = JSON.parse(
  readFileSync(
    path.join(root, "patches/expo-audio-57.0.5-manifest.json"),
    "utf8",
  ),
);
const code = readFileSync(
  path.join(root, "scripts/apply-native-patch.cjs"),
  "utf8",
);
function run(
  pristine: boolean,
  version = "57.0.5",
  check = false,
  damage = false,
) {
  const fixture = path.resolve(root, "virtual-install");
  const files = new Map<string, string>();
  files.set(
    path.join(fixture, "node_modules/expo-audio/package.json"),
    JSON.stringify({ version }),
  );
  files.set(path.join(fixture, "patches/expo-audio+57.0.5.patch"), patch);
  files.set(
    path.join(fixture, "patches/expo-audio-57.0.5-manifest.json"),
    JSON.stringify(manifest),
  );
  for (const entry of manifest.files) {
    let source = readFileSync(
      path.join(root, "node_modules/expo-audio", entry.file),
      "utf8",
    ).replace(/\r\n/g, "\n");
    if (pristine) {
      const section = patch
        .split(/(?=^diff --git )/m)
        .find((s) =>
          s.startsWith("diff --git a/node_modules/expo-audio/" + entry.file),
        )!;
      for (const hunk of section.split(/^@@[^\n]*\n/gm).slice(1)) {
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
        source = source.replace(after, before);
      }
    }
    files.set(
      path.join(fixture, "node_modules/expo-audio", entry.file),
      source + (damage ? "// unexpected\n" : ""),
    );
  }
  const writes: string[] = [];
  vm.runInNewContext(code, {
    __dirname: path.join(fixture, "scripts"),
    process: { argv: check ? ["node", "script", "--check"] : [] },
    console: { log: () => {} },
    require: (name: string) =>
      name === "node:fs"
        ? {
            readFileSync: (file: string) => {
              if (!files.has(file)) throw new Error("unexpected_file");
              return files.get(file);
            },
            writeFileSync: (file: string, value: string) => {
              writes.push(file);
              files.set(file, value);
            },
          }
        : name === "node:path"
          ? path
          : require(name),
  });
  return { files, writes };
}
describe("fresh-install native patch, virtual filesystem", () => {
  it("applies both pristine files and passes an idempotent verification", () => {
    expect(run(true).writes).toHaveLength(2);
    expect(run(false, undefined, true).writes).toHaveLength(0);
  });
  it("fails closed on an unexpected version or source hash", () => {
    expect(() => run(true, "57.0.6")).toThrow();
    expect(() => run(true, "57.0.5", false, true)).toThrow("hash mismatch");
    expect(() => run(true, "57.0.5", true)).toThrow();
  });
});
