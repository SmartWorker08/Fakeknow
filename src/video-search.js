import { words } from "./evidence.js";
import { fetchSourceText, isAccessGate, parsePage } from "./source-fetch.js";

const htmlTypes = /^text\/html$/;
const videoId = /^[\w-]{11}$/;
const toText = (value) => value?.simpleText || value?.runs?.map(({ text }) => text).join("") || "";

function clockSeconds(clock) {
  if (!/^(?:\d{1,2}:)?\d{1,2}:[0-5]\d$/.test(clock)) return NaN;
  return clock.split(":").reduce((seconds, value) => seconds * 60 + Number(value), 0);
}

function listingChapters(clip) {
  const cards = clip.expandableMetadata?.expandableMetadataRenderer?.expandedContent?.horizontalCardListRenderer?.cards;
  if (!Array.isArray(cards)) return [];
  return cards.slice(0, 40).flatMap(({ macroMarkersListItemRenderer: chapter }) => {
    const time = clockSeconds(toText(chapter?.timeDescription));
    const title = toText(chapter?.title);
    const playback = chapter?.onTap?.watchEndpoint;
    return playback?.videoId === clip.videoId && playback.startTimeSeconds === time && Number.isFinite(time) &&
      title.length > 3 && title.length < 151 ? [{ title, time }] : [];
  });
}

// Read the JSON object already present on a public results page. Never
// execute the script, sign in, solve a challenge, or create a player.
function dataObject(html, name) {
  const match = new RegExp("\\b" + name + "\\s*=\\s*(\\{)").exec(html);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let string = false;
  for (let at = start; at < html.length; at++) {
    const ch = html[at];
    if (string) {
      if (ch === "\\") at++;
      else if (ch === '"') string = false;
    } else if (ch === '"') string = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(html.slice(start, at + 1));
  }
  return null;
}

function watchId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const id = ["www.youtube.com", "youtube.com"].includes(url.hostname) && url.pathname === "/watch" ?
      url.searchParams.get("v") : url.hostname === "youtu.be" ? url.pathname.slice(1) : null;
    return videoId.test(id || "") ? id : null;
  } catch { return null; }
}

function permittedPage(text) {
  const page = parsePage(text);
  return !isAccessGate(page) && !page.querySelector('form[action*="consent.google."]');
}

// Inspect only public watch-page metadata. It may name the full episode in
// a clip description; this never loads media, captions, or a player.
export async function readVideo(hit, signal) {
  const id = watchId(hit.url);
  if (!id) return null;
  const url = "https://www.youtube.com/watch?v=" + id;
  try {
    const { text } = await fetchSourceText(url, { signal, types: htmlTypes });
    if (!permittedPage(text)) return null;
    const data = dataObject(text, "ytInitialPlayerResponse");
    const video = data?.videoDetails;
    if (data?.playabilityStatus?.status !== "OK" || video?.videoId !== id || video.isPrivate || !video.title || !video.author) return null;
    const description = String(video.shortDescription || "").slice(0, 5000);
    const links = [...description.matchAll(/^\s*(?:episode\s+link|full\s+(?:episode|interview|podcast)|original\s+(?:episode|interview))[^\r\n]{0,80}?(https:\/\/[^\s<>]+)/gim)]
      .map(([, link]) => watchId(link)).filter((other) => other && other !== id);
    const duration = Number(video.lengthSeconds);
    const chapters = [...description.matchAll(/^\s*((?:\d{1,2}:)?\d{1,2}:\d{2})\s*(?:[-–—]\s*)?([^\r\n]{4,150})/gm)].flatMap(([, clock, title]) => {
      const time = clockSeconds(clock);
      return Number.isFinite(duration) && time < duration ? [{ title, time }] : [];
    }).slice(0, 40);
    return { url, title: video.title.slice(0, 260), channel: video.author.slice(0, 160),
      chapters,
      linkedEpisodes: [...new Set(links)].slice(0, 1).map((other) => ({ url: "https://www.youtube.com/watch?v=" + other })) };
  } catch { return null; }
}

export async function searchVideos(query, signal) {
  if (!query) return { searched: false, hits: [] };
  const url = new URL("https://www.youtube.com/results");
  url.searchParams.set("search_query", query);
  try {
    const { text } = await fetchSourceText(url, { signal, types: htmlTypes });
    if (!permittedPage(text)) throw Error("Video search needs access confirmation.");
    const sections = dataObject(text, "ytInitialData")?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (!Array.isArray(sections)) throw Error("Public video search is unavailable.");
    const hits = new Map();
    for (const item of sections.flatMap((section) => section.itemSectionRenderer?.contents || []).slice(0, 50)) {
      const clip = item.videoRenderer;
      const title = toText(clip?.title);
      if (!videoId.test(clip?.videoId || "") || !title) continue;
      hits.set(clip.videoId, { url: "https://www.youtube.com/watch?v=" + clip.videoId,
        title: title.slice(0, 240), channel: toText(clip.ownerText || clip.shortBylineText).slice(0, 120),
        chapters: listingChapters(clip) });
      if (hits.size >= 15) break;
    }
    return { searched: true, hits: [...hits.values()] };
  } catch { return { searched: false, failed: true, hits: [] }; }
}

export function eventRecording(event, speaker, hits) {
  const name = words(speaker).join(" ");
  const fullEvent = words(event).join(" ");
  const organizer = words(event).filter((word) => !/^\d+$/.test(word)).join(" ");
  if (!name || !organizer.includes(" ")) return null;
  const phrase = (text, term) => (" " + words(text).join(" ") + " ").includes(" " + term + " ");
  return hits.find((hit) => phrase(hit.title, name) && phrase(hit.title, fullEvent) && phrase(hit.channel, organizer)) || null;
}
