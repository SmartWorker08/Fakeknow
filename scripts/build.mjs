import { cp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const out = resolve("dist");
await mkdir(out, { recursive: true });
await rm(resolve(out, "helper.html"), { force: true });
await Promise.all(["manifest.json", "offscreen.html", "popup.html"].map((file) => cp("src/" + file, resolve(out, file))));
await build({
  entryPoints: ["src/background.js", "src/content.js", "src/offscreen.js", "src/popup.js", "src/embed-observer.js"],
  outdir: out, platform: "browser", format: "esm", target: "chrome120",
  bundle: true, sourcemap: "linked", logLevel: "info"
});
console.log("Load unpacked:", out);
