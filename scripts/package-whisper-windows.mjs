import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { download, run, runtimeArchive, runtimeChecksum, sha256 } from "./whisper-assets.mjs";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("Run the packager on Windows x64.");
const sdk = process.env.VULKAN_SDK;
if (!sdk) throw Error("Set VULKAN_SDK to the LunarG Vulkan SDK before packaging.");
const folder = resolve(".fakeknow-native/vulkan");
await mkdir(folder, { recursive: true });
const archive = await download("https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.2",
  resolve(folder, "whisper-v1.9.2.tar.gz"), "a6abd064fcca8b85e794d205abf328c522e9451db43a3eadc178b883b7d0e9cd");
run("tar.exe", ["-xf", archive, "-C", folder]);
const source = resolve(folder, "whisper.cpp-1.9.2");
const build = resolve(".fakeknow-native/package-build/x64");
run("cmake.exe", ["-S", source, "-B", build, "-G", "Visual Studio 17 2022", "-A", "x64",
  "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW", "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>",
  "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", "-DBUILD_SHARED_LIBS=ON", "-DGGML_BACKEND_DL=ON",
  "-DGGML_CPU_ALL_VARIANTS=ON", "-DGGML_VULKAN=ON", "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_BUILD_SERVER=OFF"]);
run("cmake.exe", ["--build", build, "--config", "Release", "--target", "whisper-cli", "--parallel", "4"]);

const release = resolve(build, "bin", "Release");
const members = ["whisper-cli.exe", "whisper.dll", "ggml.dll", "ggml-base.dll", "ggml-vulkan.dll",
  ...(await readdir(release)).filter((name) => /^ggml-cpu-.*\.dll$/.test(name))];
if (!members.includes("ggml-cpu-x64.dll")) throw Error("The baseline x64 CPU backend was not built.");
await copyFile(resolve(source, "LICENSE"), resolve(release, "WHISPER-LICENSE.txt"));
members.push("WHISPER-LICENSE.txt");
const destination = resolve("runtime", runtimeArchive);
await mkdir(resolve("runtime"), { recursive: true });
run("tar.exe", ["-a", "-cf", destination, "-C", release, ...members]);
await writeFile(resolve("runtime", runtimeChecksum), (await sha256(destination)) + "\n");
console.log("Packaged Whisper CPU and Vulkan:", destination);
