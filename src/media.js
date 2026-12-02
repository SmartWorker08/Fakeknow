const HOST = "video.twimg.com";
const MAX_SECONDS = 120;
const MAX_BYTES = 42_000_000;

// Overlap a TLS handshake with embed resolution. No video or audio is requested.
export function preconnectMedia() {
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = "https://" + HOST;
  link.crossOrigin = "anonymous";
  document.head.append(link);
  return () => link.remove();
}

function mediaUrl(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== "https:" || url.host !== HOST || url.username || url.password) {
    throw Error("Not a public X media URL.");
  }
  return url;
}

async function get(url, cap) {
  const res = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw Error(`X returned HTTP ${res.status}.`);
  const reader = res.body.getReader();
  const pieces = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return join(pieces, total);
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      throw Error("The clip exceeds the download limit.");
    }
    pieces.push(value);
  }
}

function join(parts, size = parts.reduce((n, p) => n + p.byteLength, 0)) {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes.buffer;
}

async function playlist(url) {
  const data = new TextDecoder().decode(await get(url, 160_000));
  if (!data.startsWith("#EXTM3U")) throw Error("X did not return a readable playlist.");
  return data.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

const uri = (line) => /(?:^|[:,])URI="([^"]+)"/.exec(line)?.[1];
async function hls(master) {
  const top = await playlist(master);
  const renditions = top.filter((l) => /^#EXT-X-MEDIA:/.test(l) && /[:,]TYPE=AUDIO(?:,|$)/.test(l) && uri(l));
  const streams = top.flatMap((l, i) => l.startsWith("#EXT-X-STREAM-INF:") && top[i + 1] ? [top[i + 1]] : []);
  const ref = uri(renditions.find((l) => /64000/.test(uri(l))) || renditions[0] || "") || streams[0];
  const url = ref ? mediaUrl(ref, master) : master;
  const lines = ref ? await playlist(url) : top;
  if (lines.some((l) => /^#EXT-X-(?:KEY|BYTERANGE|DISCONTINUITY)(?:[:$]|$)/.test(l))) {
    throw Error("This stream format is not supported.");
  }
  const init = uri(lines.find((l) => l.startsWith("#EXT-X-MAP:")) || "");
  const refs = init ? [init] : [];
  let length = 0;
  let truncated = false;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXTINF:")) continue;
    const seconds = Number(lines[i].slice(8).split(",")[0]);
    if (!Number.isFinite(seconds)) throw Error("Invalid segment duration.");
    if (length + seconds > MAX_SECONDS) { truncated = true; break; }
    if (!lines[i + 1] || lines[i + 1].startsWith("#")) throw Error("A stream segment is missing.");
    length += seconds;
    refs.push(lines[++i]);
  }
  if (!length || refs.length > 100) throw Error("No supported audio track was found.");
  const parts = [];
  let bytes = 0;
  for (let i = 0; i < refs.length; i += 16) {
    const batch = await Promise.all(refs.slice(i, i + 16).map((s) => get(mediaUrl(s, url), 2_500_000)));
    bytes += batch.reduce((n, b) => n + b.byteLength, 0);
    if (bytes > MAX_BYTES) throw Error("The stream exceeds the download limit.");
    parts.push(...batch.map((b) => new Uint8Array(b)));
  }
  return { bytes: join(parts), truncated };
}

export async function readAudio(value) {
  const url = mediaUrl(value);
  const stream = /\.m3u8$/.test(url.pathname);
  if (!stream && !/\.mp4$/.test(url.pathname)) throw Error("Unsupported video format.");
  const file = stream ? await hls(url) : { bytes: await get(url, MAX_BYTES), truncated: false };
  const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(file.bytes);
  if (decoded.duration < 1) throw Error("Not enough audio to check.");
  const count = Math.min(decoded.length, MAX_SECONDS * decoded.sampleRate);
  const samples = new Float32Array(count);
  for (let i = 0; i < decoded.numberOfChannels; i++) {
    const channel = decoded.getChannelData(i);
    for (let j = 0; j < count; j++) samples[j] += channel[j] / decoded.numberOfChannels;
  }
  if (!samples.some((sample) => Math.abs(sample) > 0.008)) throw Error("The audio track is silent.");
  return { samples, duration: count / decoded.sampleRate, truncated: file.truncated || count < decoded.length };
}
