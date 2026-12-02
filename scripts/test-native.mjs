import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { expectedSpeech, runtimeDirectory, speechSample } from "./whisper-assets.mjs";

const expected = process.argv[2]?.match(/^--expect=(CPU|Vulkan|CUDA)$/)?.[1];
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && expected), "Use --expect=CPU, --expect=Vulkan or --expect=CUDA.");
const folder = resolve(".fakeknow-native");
const installed = resolve(folder, "Release");
const wave = await readFile(await speechSample(folder));
assert.equal(wave.toString("ascii", 0, 4), "RIFF");
assert.equal(wave.toString("ascii", 8, 12), "WAVE");
let pcm;
let format;
for (let offset = 12; offset + 8 <= wave.length;) {
  const kind = wave.toString("ascii", offset, offset + 4);
  const size = wave.readUInt32LE(offset + 4);
  const end = offset + 8 + size;
  assert.ok(end <= wave.length);
  if (kind === "fmt ") format = wave.subarray(offset + 8, end);
  if (kind === "data") pcm = wave.subarray(offset + 8, end);
  offset = end + (size % 2);
}
assert.ok(pcm?.length && format?.length >= 16);
assert.equal(format.readUInt16LE(0), 1, "Expected PCM.");
assert.equal(format.readUInt16LE(2), 1, "Expected mono audio.");
assert.equal(format.readUInt32LE(4), 16000, "Expected 16 kHz audio.");
assert.equal(format.readUInt16LE(14), 16, "Expected 16-bit audio.");

function frame(object) {
  const bytes = Buffer.from(JSON.stringify(object));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(bytes.length);
  return Buffer.concat([header, bytes]);
}
const request = frame({ pcm: pcm.toString("base64") });
function exchange(dir, input) {
  const result = spawnSync(resolve(dir, "FakeknowHost.exe"), [], {
    cwd: dir, windowsHide: true, timeout: 85000, input
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  const replies = [];
  for (let offset = 0; offset < result.stdout.length;) {
    assert.ok(offset + 4 <= result.stdout.length);
    const size = result.stdout.readUInt32LE(offset);
    const end = offset + 4 + size;
    assert.ok(end <= result.stdout.length);
    replies.push(JSON.parse(result.stdout.toString("utf8", offset + 4, end)));
    offset = end;
  }
  return replies;
}
function transcribe(dir, stream) {
  const started = performance.now();
  const replies = exchange(dir, stream ? Buffer.concat([frame({ mode: "stream" }), request]) : request);
  if (stream) assert.deepEqual(replies.shift(), { ready: true });
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply.ok, true, reply.error);
  assert.match(reply.text, expectedSpeech);
  console.log(reply.device + " transcribed real speech in " + Math.round(performance.now() - started) + " ms.");
  return reply;
}

const preferred = transcribe(installed, true);
if (expected) assert.equal(preferred.device, "whisper.cpp " + expected, preferred.fallback);
assert.equal(preferred.fallback, null, "The installed backend must work without fallback.");

// Exercise the real speech runner from a directory outside the Windows ANSI alphabet.
const stage = await mkdtemp(resolve(folder, "native-test-\u00fc-\u6e2c-"));
if (dirname(stage) !== folder) throw Error("Invalid native test directory.");
try {
  const release = resolve(stage, "Release");
  await mkdir(release);
  for (const name of ["FakeknowHost.exe", "ggml-base-q5_1.bin"]) {
    await copyFile(resolve(installed, name), resolve(release, name));
  }
  const isolated = resolve(stage, runtimeDirectory);
  await mkdir(isolated);
  for (const backend of ["cpu", "vulkan"]) {
    const original = resolve(folder, runtimeDirectory, backend);
    const target = resolve(isolated, backend);
    await mkdir(target);
    for (const name of await readdir(original)) await copyFile(resolve(original, name), resolve(target, name));
  }
  const config = resolve(release, "backend.txt");
  await writeFile(config, "cpu:0\n");
  const cpu = transcribe(release, false);
  assert.equal(cpu.device, "whisper.cpp CPU");
  assert.equal(cpu.fallback, null);
  await writeFile(config, "vulkan:255\n");
  const fallback = transcribe(release, true);
  assert.equal(fallback.device, "whisper.cpp CPU");
  assert.match(fallback.fallback, /Vulkan/);
  console.log("The unavailable Vulkan device fell back to the isolated CPU runtime.");
  assert.deepEqual(exchange(release, frame({ mode: "stream" })), [{ ready: true }],
    "A closed stream must end without attempting to transcribe.");
  assert.deepEqual(await readdir(resolve(release, "transcripts")), [], "The host must clean up temporary transcripts.");
  console.log("The canceled stream closed without leaving transcript files.");
} finally { await rm(stage, { recursive: true, force: true }); }
