// Explicit build-time opt-in; runtime presentation flags cannot autolink Swift.
const fs = require("node:fs");
const path = require("node:path");
const argument = process.argv[2];
if (!["enable", "disable"].includes(argument))
  throw new Error(
    "Use enable or disable. Default source configuration excludes the uncompiled experiment.",
  );
const file = path.resolve(__dirname, "../package.json");
const pkg = JSON.parse(fs.readFileSync(file));
pkg.expo ??= {};
pkg.expo.autolinking ??= {};
const exclude = new Set(pkg.expo.autolinking.exclude ?? []);
if (argument === "enable") exclude.delete("jarvis-audio");
else exclude.add("jarvis-audio");
pkg.expo.autolinking.exclude = [...exclude];
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
console.log(
  argument === "enable"
    ? "Experimental native module enabled for the NEXT native build. Compile/test before runtime PCM opt-in."
    : "Experimental native module excluded from normal native builds.",
);
