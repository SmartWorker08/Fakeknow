import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { basename, dirname, resolve } from "node:path";

export const runtimeDirectory = "whisper-win-x64-v1";
export const runtimeArchive = "whisper-1.9.2-win-x64.zip";
export const runtimeChecksum = runtimeArchive + ".sha256";
export const run = (program, args, options) => execFileSync(program, args, {
  stdio: "inherit", windowsHide: true, ...options
});

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function download(url, file, expected) {
  if (await sha256(file).catch(() => null) === expected) return file;
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    run("curl.exe", ["-fLsS", "--retry", "2", "--max-time", "180", url, "-o", basename(temporary)],
      { cwd: dirname(file) });
    if (await sha256(temporary) !== expected) throw Error("SHA-256 mismatch: " + url);
    await rename(temporary, file);
    return file;
  } finally { await rm(temporary, { force: true }); }
}

export const speechSample = (folder) => download(
  "https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.9.2/samples/jfk.wav",
  resolve(folder, "upstream-jfk.wav"), "59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e");
export const expectedSpeech = /ask not what your country can do for you/i;

export function whisper(exe, args, timeout, backend) {
  const env = { ...process.env };
  // Use only the bundled backend and the setup's explicit device choice.
  delete env.GGML_BACKEND_PATH;
  delete env.WHISPER_ARG_DEVICE;
  // Match the native host: the optional NVIDIA path produced unstable transcripts on Windows.
  if (backend === "Vulkan") env.GGML_VK_DISABLE_COOPMAT2 = "1";
  return spawnSync(exe, args, { env, encoding: "utf8", windowsHide: true, cwd: dirname(exe),
    timeout, maxBuffer: 2 * 1024 * 1024 });
}
