import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import assert from "node:assert/strict";

for (const dir of ["src", "scripts"]) for (const file of await readdir(dir)) {
  if (!/\.(js|mjs)$/.test(file)) continue;
  const checked = spawnSync(process.execPath, ["--check", dir + "/" + file], { stdio: "inherit" });
  assert.equal(checked.status, 0, dir + "/" + file);
}
const manifest = JSON.parse(await readFile("src/manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, pkg.version);
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[""].version, pkg.version);
assert.equal(createPublicKey({ key: Buffer.from(manifest.key, "base64"), format: "der", type: "spki" }).type, "public");
assert.deepEqual(manifest.content_scripts.flatMap((s) => s.matches),
  ["https://x.com/*", "https://twitter.com/*", "https://platform.twitter.com/embed/Tweet.html*"]);
console.log("Syntax and manifest checks passed.");
