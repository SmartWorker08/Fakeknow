import { createHash, randomUUID } from "node:crypto";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { download, expectedSpeech, run, runtimeArchive, runtimeChecksum, runtimeDirectory, sha256,
  speechSample, whisper } from "./whisper-assets.mjs";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("Run setup with Node.js x64 on supported Windows.");
const args = process.argv.slice(2);
const preferences = args.filter((arg) => ["--auto", "--cpu", "--cuda", "--vulkan"].includes(arg));
const adapters = args.filter((arg) => arg.startsWith("--gpu-device="));
const requested = preferences[0]?.slice(2);
const index = adapters[0]?.slice("--gpu-device=".length);
if (preferences.length > 1 || adapters.length > 1 || args.length !== preferences.length + adapters.length ||
    (index !== undefined && (!["cuda", "vulkan"].includes(requested) || !/^\d{1,3}$/.test(index) || Number(index) > 255))) {
  throw Error("Use at most one of --auto, --cpu, --cuda or --vulkan; use --gpu-device=0 only with --cuda or --vulkan.");
}

const folder = resolve(".fakeknow-native");
const binaries = resolve(folder, "Release");
const config = resolve(binaries, "backend.txt");
const runtime = resolve(folder, runtimeDirectory);
await mkdir(binaries, { recursive: true });

async function installRuntime() {
  const archive = resolve("runtime", runtimeArchive);
  const expected = (await readFile(resolve("runtime", runtimeChecksum), "utf8").catch(() => "")).trim();
  if (!/^[a-f0-9]{64}$/.test(expected) || await sha256(archive).catch(() => null) !== expected) {
    throw Error("The bundled Whisper runtime is missing or damaged. Restore the runtime folder and rerun setup.");
  }
  const stage = await mkdtemp(resolve(folder, "runtime-stage-"));
  if (dirname(stage) !== folder) throw Error("Invalid runtime staging directory.");
  try {
    // Windows tar may translate its arguments through the system code page.
    run("tar.exe", ["-xf", relative(stage, archive)], { cwd: stage });
    const members = await readdir(stage);
    for (const required of ["whisper-cli.exe", "whisper.dll", "ggml.dll", "ggml-base.dll",
      "ggml-cpu-x64.dll", "ggml-vulkan.dll", "WHISPER-LICENSE.txt"]) {
      if (!members.includes(required)) throw Error("The bundled runtime is incomplete: " + required);
    }
    for (const backend of ["cpu", "vulkan"]) {
      const release = resolve(runtime, backend);
      await mkdir(release, { recursive: true });
      for (const name of members) {
        // Keep the CPU runner isolated from the driver, including during fallback.
        if (backend === "cpu" && name === "ggml-vulkan.dll") continue;
        const from = resolve(stage, name);
        const to = resolve(release, name);
        if (await sha256(from) !== await sha256(to).catch(() => null)) await copyFile(from, to);
      }
    }
  } finally { await rm(stage, { recursive: true, force: true }); }
}

function packaged(backend) { return resolve(runtime, backend, "whisper-cli.exe"); }
await installRuntime();
const model = await download("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
  resolve(binaries, "ggml-base-q5_1.bin"), "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898");
const sample = await speechSample(folder);

async function installCuda() {
  const cuda = resolve(folder, "cuda");
  await mkdir(cuda, { recursive: true });
  const engine = await download("https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-cublas-11.8.0-bin-x64.zip",
    resolve(cuda, "whisper-cuda.zip"), "1776668730f5594a0b15f930225779e863dd8280397f9ee7c6e47ccf82bbb203");
  const libraries = await download("https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-11.11.3.6-archive.zip",
    resolve(cuda, "nvidia-cublas.zip"), "67b0934a6359e4ee26fff823c356021589d392c4fd49ca12624f570edc08e2b9");
  run("tar.exe", ["-xf", relative(cuda, engine)], { cwd: cuda });
  run("tar.exe", ["-xf", relative(cuda, libraries), "--include", "*/bin/*.dll"], { cwd: cuda });
  const lib = resolve(cuda, "libcublas-windows-x86_64-11.11.3.6-archive", "bin");
  const release = resolve(cuda, "Release");
  for (const name of (await readdir(lib)).filter((name) => name.endsWith(".dll"))) {
    await copyFile(resolve(lib, name), resolve(release, name));
  }
  return resolve(release, "whisper-cli.exe");
}

async function verify(exe, name, device = 0) {
  const output = resolve(folder, "probe-" + randomUUID());
  const onCpu = name === "CPU";
  // Upstream's Windows CLI mixes encodings for narrow path arguments.
  // The working directory is wide; these paths within the install are ASCII.
  const local = (file) => relative(dirname(exe), file);
  console.log("Verifying " + name + (onCpu ? "" : " device " + device) + " with real speech.");
  try {
    const check = whisper(exe, ["-m", local(model), "-f", local(sample), "-l", "auto", "-bs", "1", "-bo", "1",
      ...(onCpu ? ["-ng"] : ["-dev", String(device)]), "-otxt", "-of", local(output)], 45000, name);
    const diagnostic = check.stderr || "";
    const gpu = new RegExp("^whisper_backend_init_gpu: using " + name + device + " backend\\r?$", "m");
    const transcript = await readFile(output + ".txt", "utf8").catch(() => "");
    const initialized = onCpu || (gpu.test(diagnostic) && !diagnostic.includes("failed to initialize " + name));
    if (check.status !== 0 || !initialized || !expectedSpeech.test(transcript)) {
      const line = diagnostic.trim().split(/\r?\n/).find((text) => /no GPU found|failed to initialize|does not support/i.test(text));
      const reason = check.error?.message || line || (check.status !== 0 ? "Exit status: " + check.status + "." :
        !initialized ? "Whisper did not confirm the requested GPU." : "The transcript did not match the reference speech.");
      throw Error(name + " could not transcribe the test sample" +
        (onCpu ? "." : " on device " + device + ". Check the graphics driver and device index.") +
        " " + reason);
    }
  } finally { await rm(output + ".txt", { force: true }); }
}

function listVulkan() {
  const probe = whisper(packaged("vulkan"), ["--version"], 12000, "Vulkan");
  return [...(probe.stderr || "").matchAll(/^ggml_vulkan: (\d{1,3}) = (.+)$/gm)]
    .map(([, id, name]) => ({ id: Number(id), name: name.replace(/ \|.*$/, "").trim() }))
    .filter(({ id }) => id <= 255)
    .sort((a, b) => Number(/AMD|Radeon/i.test(b.name)) - Number(/AMD|Radeon/i.test(a.name)));
}

async function choice() {
  if (requested) return { preference: requested, adapter: index === undefined ? undefined : Number(index) };
  const old = await readFile(config, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const saved = /^(cpu|cuda|vulkan):(\d{1,3})$/.exec(old?.trim());
  if (saved && Number(saved[2]) <= 255) return { preference: saved[1], adapter: Number(saved[2]) };
  if (old === null && await access(resolve(binaries, "cuda-ready")).then(() => true, () => false)) {
    return { preference: "cuda", adapter: 0 };
  }
  return { preference: "auto" };
}

await verify(packaged("cpu"), "CPU");
const { preference, adapter } = await choice();
let effective = "cpu";
let device = 0;
let gpuFailed = false;
if (preference === "cuda") {
  try {
    device = adapter ?? 0;
    await verify(await installCuda(), "CUDA", device);
    effective = "cuda";
  } catch (error) {
    gpuFailed = true;
    console.warn("CUDA unavailable; using CPU. " + error.message);
  }
} else if (preference !== "cpu") {
  const detected = listVulkan();
  if (detected.length) console.log("Vulkan devices:\n" + detected.map(({ id, name }) => "  " + id + ": " + name).join("\n"));
  const candidates = adapter === undefined ? detected : [{ id: adapter }];
  for (const { id } of candidates) {
    try {
      await verify(packaged("vulkan"), "Vulkan", id);
      effective = "vulkan";
      device = id;
      break;
    } catch (error) { console.warn(error.message); }
  }
  gpuFailed = effective !== "vulkan";
  if (gpuFailed) console.warn("No usable Vulkan GPU; using CPU. Install the graphics vendor's Vulkan driver to enable acceleration.");
}

const compiler = resolve(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
await access(compiler).catch(() => { throw Error("The Windows .NET Framework 4.x C# compiler is missing."); });
const exe = resolve(binaries, "FakeknowHost.exe");
run(compiler, ["/nologo", "/target:exe", "/platform:x64", "/optimize+", "/codepage:65001",
  "/out:" + exe, "/r:System.Web.Extensions.dll", resolve("native/Host.cs"), resolve("native/WhisperRun.cs")]);
const name = "org.fakeknow.asr";
const manifest = resolve(folder, "host.json");
const { key } = JSON.parse(await readFile("src/manifest.json", "utf8"));
const id = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32)
  .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
const configured = (preference === "auto" || gpuFailed ? "auto:" : "") + effective + ":" + (effective === "cpu" ? 0 : device);
const temporary = config + "." + randomUUID() + ".tmp";
try {
  await writeFile(temporary, configured + "\n");
  await rename(temporary, config);
} finally { await rm(temporary, { force: true }); }
await writeFile(manifest, JSON.stringify({
  name, description: "Fakeknow local speech recognition", path: exe,
  type: "stdio", allowed_origins: ["chrome-extension://" + id + "/"]
}, null, 2));
run("reg.exe", ["add", "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\" + name, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"]);
console.log("Registered Fakeknow host (" + effective.toUpperCase() + (effective === "cpu" ? "" : ", device " + device) + "):", exe);
if (gpuFailed && ["cuda", "vulkan"].includes(requested)) process.exitCode = 1;
