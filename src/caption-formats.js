// Only explicit coordinate/text records can establish a timed passage.
const timestamp = /^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)[.,](\d{3})$/;
const limit = 30_000;

function seconds(value) {
  const found = timestamp.exec(value);
  return found ? Number(found[1] || 0) * 3600 + Number(found[2]) * 60 + Number(found[3]) + Number(found[4]) / 1000 : NaN;
}

export function timedBlocks(cues) {
  const blocks = new Map();
  for (const { time, text } of cues) {
    if (typeof time !== "number" || !Number.isFinite(time) || time < 0 || time > 7 * 86400 ||
        typeof text !== "string" || !text.trim() || text.length > 1600) continue;
    // Multiple speakers can share a cue start. Do not mix their text.
    if (!blocks.has(time)) blocks.set(time, { time, text: text.trim() });
    if (blocks.size >= limit) break;
  }
  return [...blocks.values()].sort((a, b) => a.time - b.time);
}

export function captionBlocks(text, type) {
  if (type === "application/json") {
    const data = JSON.parse(text);
    if (data.version !== "1.0.0" || !Array.isArray(data.segments)) return [];
    return timedBlocks(data.segments.slice(0, limit).flatMap((segment) => {
      if (!segment || typeof segment.endTime !== "number" || !(segment.endTime > segment.startTime)) return [];
      return [{ time: segment.startTime, text: segment.body }];
    }));
  }
  // WebVTT and SRT cues may contain formatting, but not active HTML.
  const cues = [];
  for (const block of text.replace(/^\uFEFF/, "").split(/\r?\n[\t ]*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    if (/^(?:WEBVTT\b|NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(lines[0])) continue;
    const timing = /^(\S+)\s+-->\s+(\S+)(?:\s|$)/.exec(lines[0]) ||
      /^(\S+)\s+-->\s+(\S+)(?:\s|$)/.exec(lines[1] || "");
    if (!timing) continue;
    const time = seconds(timing[1]);
    if (!(seconds(timing[2]) > time)) continue;
    const text = lines.slice(lines[0].includes("-->") ? 1 : 2).join(" ").replace(/<[^<>]*>/g, "").trim();
    cues.push({ time, text });
    if (cues.length >= limit) break;
  }
  return timedBlocks(cues);
}

export const captionTypes = /^(?:application\/(?:json|vtt|srt|x-subrip|octet-stream)|text\/(?:vtt|srt|plain))$/;

export function captionFormat(url, type = "") {
  if (type === "application/json" || url.pathname.endsWith(".json")) return "application/json";
  if (/^(?:application\/(?:vtt|srt|x-subrip)|text\/(?:vtt|srt))$/.test(type) || /\.(?:vtt|srt)$/i.test(url.pathname)) return "timed-text";
  return null;
}
