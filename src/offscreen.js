import { preconnectMedia, readAudio } from "./media.js";
import { createDiscovery, findEvidence } from "./sources.js";
import { archiveQuery, words, searchQueries } from "./evidence.js";
import { resolveEmbed } from "./embed.js";
import { startTranscription } from "./transcription.js";

const results = new Map();
const running = new Map();
let foreground = Promise.resolve();
let foregroundCount = 0;
let preparing = false;

function notify(job, result, preparation = false) {
  chrome.runtime.sendMessage({ type: "progress", to: "background", tabId: job.tabId,
    key: job.key, id: job.id, result, preparation }).catch(() => {});
}

const search = (query) => chrome.runtime.sendMessage({ type: "search", to: "background", query })
  .catch(() => ({ results: [], blocked: true }));
async function media(job) {
  if (job.prepare) {
    const url = await resolveEmbed(job.post.id, job.media);
    return url && { url, route: "public-embed" };
  }
  const cancel = new AbortController();
  const withRoute = (route) => (value) => {
    if (!value) throw Error("No matching media URL.");
    return { url: value, route };
  };
  try {
    return await Promise.any([
      resolveEmbed(job.post.id, job.media, cancel.signal).then(withRoute("public-embed")),
      chrome.runtime.sendMessage({ type: "observed-media", to: "background", key: job.key, tabId: job.tabId })
        .then(withRoute("x-player"))
    ]);
  } catch { return null; }
  finally { cancel.abort(); }
}
const identity = (job) => {
  const mediaKey = job.media ? job.key : job.source ? job.key + ":" + job.source : null;
  return mediaKey && mediaKey + (job.useExaSearch ? ":exa" : ":public");
};

async function verify(job, progress) {
  const began = performance.now();
  const discovery = createDiscovery(job.useExaSearch ? search : null);
  try { return await check(job, progress, began, discovery); }
  finally { discovery.close(); }
}

async function check(job, progress, began, discovery) {
  const prime = () => {
    if (words(job.post.text).length >= 10) discovery.prime(searchQueries("", job.post)[0]);
    const archive = archiveQuery(job.post);
    if (archive) discovery.prime(archive);
  };
  progress("Loading audio…");
  let audio;
  let mediaRoute;
  let mediaResolveMs;
  let recognizer = job.prepare ? null : startTranscription();
  const stopPreconnect = !job.prepare && !job.source ? preconnectMedia() : () => {};
  try {
    // Preparation must resolve through the public embed before sending any
    // post text to search, even if a visible player exposed a media URL.
    if (!job.prepare) prime();
    const track = !job.prepare && job.source ? { url: job.source, route: "x-player" } : await media(job);
    if (!track) throw Error("The public X player did not provide an identifiable audio track.");
    mediaRoute = track.route;
    mediaResolveMs = Math.round(performance.now() - began);
    if (job.prepare) prime();
    recognizer ??= startTranscription();
    audio = await readAudio(track.url);
  } catch (error) {
    recognizer?.close();
    return { state: "error", label: "Audio unavailable", reason: error.message };
  } finally { stopPreconnect(); }
  const elapsedMedia = performance.now() - began;
  progress("Transcribing locally…");
  const transcript = await recognizer.transcribe(audio.samples).finally(() => recognizer.close());
  const fallbackNote = transcript.fallback ? " " + transcript.fallback + " Transcription ran on CPU instead." : "";
  if (words(transcript.text).length < 12) {
    return { state: "unknown", label: "Not enough speech",
      reason: "The audio did not provide enough wording to compare with a source." + fallbackNote };
  }
  progress("Searching public sources…");
  const startedSearch = performance.now();
  const result = await findEvidence(transcript.text, job.post, discovery);
  if (audio.truncated) result.reason += " Only the first two minutes were checked.";
  if (fallbackNote) result.reason += fallbackNote;
  result.metrics = {
    post: job.post.id, analyzedSeconds: audio.duration, mediaRoute, mediaResolveMs, mediaMs: Math.round(elapsedMedia),
    transcriptionMs: transcript.ms, asrStartLeadMs: transcript.startLeadMs, device: transcript.device,
    asrFallback: transcript.fallback || undefined,
    searchAndMatchMs: Math.round(performance.now() - startedSearch), totalMs: Math.round(performance.now() - began),
    state: result.state, sourceTime: result.sourceTime, matchedWords: result.matchedWords,
    transcribedWords: words(transcript.text).length, ...result.searchDiagnostics
  };
  console.info("Fakeknow timings", JSON.stringify(result.metrics));
  return result;
}

function cached(key) {
  const saved = results.get(key);
  if (!saved) return null;
  if (saved.until > Date.now()) return saved;
  results.delete(key);
  return null;
}

function start(job, key) {
  const task = { listeners: new Set(), label: "Starting check…" };
  const launch = () => verify(job, (label) => {
    task.label = label;
    for (const listener of task.listeners) notify(listener, { busy: true, label });
  }).catch((error) => ({ state: "error", label: "Check failed", reason: error.message }));
  if (job.prepare) {
    preparing = true;
    task.promise = launch().finally(() => { preparing = false; });
  } else {
    foregroundCount++;
    task.promise = foreground.then(launch).finally(() => { foregroundCount--; });
    foreground = task.promise;
  }
  task.promise = task.promise.then((result) => {
    if (key) running.delete(key);
    const cacheable = key && (["confirmed", "transcript-match", "source-report", "video-lead"].includes(result.state) ||
      (job.prepare && result.state !== "error"));
    const short = ["unknown", "video-lead"].includes(result.state);
    const entry = { result, firstPrepared: job.prepare, until: Date.now() + (short ? 30000 : 120000) };
    if (cacheable) {
      if (results.size >= 32) results.delete(results.keys().next().value);
      results.set(key, entry);
    }
    return entry;
  });
  if (key) running.set(key, task);
  return task;
}

function deliver(job, entry, delivery) {
  const { result } = entry;
  if (entry.firstPrepared) entry.firstPrepared = false;
  notify(job, { ...result, metrics: { ...result.metrics, delivery, cached: delivery === "cache" } });
}

chrome.runtime.onMessage.addListener((job, sender, reply) => {
  if (!["analyze", "prepare"].includes(job?.type) || job.to !== "offscreen" || sender.tab) return;
  const preparation = job.type === "prepare";
  job.prepare = preparation;
  const key = identity(job);
  const saved = cached(key);
  const existing = running.get(key);
  if (preparation) {
    if (!key || (!saved && !existing && (preparing || foregroundCount))) {
      reply({ ok: true, started: false });
      return;
    }
    reply({ ok: true, started: true });
    const entry = saved ? Promise.resolve(saved) : (existing || start(job, key)).promise;
    void entry.then(({ result, until }) => notify(job, {
      ready: result.state !== "error", until
    }, true));
    return;
  }
  reply({ ok: true });
  if (saved) {
    deliver(job, saved, saved.firstPrepared ? "prepared" : "cache");
    return;
  }
  const task = existing || start(job, key);
  task.listeners.add(job);
  notify(job, { busy: true, label: task.label });
  void task.promise.then((entry) => deliver(job, entry, existing ? "joined" : "live"));
});
