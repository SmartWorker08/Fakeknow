import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

for (const dir of ["src", "scripts"]) for (const file of await readdir(dir)) {
  if (!/\.(js|mjs)$/.test(file)) continue;
  const checked = spawnSync(process.execPath, ["--check", dir + "/" + file], { stdio: "inherit" });
  assert.equal(checked.status, 0, dir + "/" + file);
}
const manifest = JSON.parse(await readFile("src/manifest.json", "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.content_scripts.flatMap((s) => s.matches),
  ["https://x.com/*", "https://twitter.com/*", "https://platform.twitter.com/embed/Tweet.html*"]);
console.log("Syntax and manifest checks passed.");
