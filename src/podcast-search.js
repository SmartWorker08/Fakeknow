import { words } from "./evidence.js";
import { captionBlocks, captionFormat, captionTypes } from "./caption-formats.js";
import { fetchSourceText, sourceUrl } from "./source-fetch.js";

const catalogUrl = "https://itunes.apple.com/search";
const feedTypes = /^(?:application\/(?:rss\+xml|xml|atom\+xml)|text\/xml)$/;
const namespaces = ["https://podcastindex.org/namespace/1.0", "https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/1.0.md"];
const child = (node, name) => [...node.children].find((item) => item.localName === name && !item.namespaceURI);
const value = (node, name) => child(node, name)?.textContent.trim();

function feedItems(text) {
  if (/<!DOCTYPE/i.test(text)) return [];
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.documentElement?.localName !== "rss" || doc.querySelector("parsererror")) return [];
  const channel = child(doc.documentElement, "channel");
  return channel ? [...channel.children].filter((el) => el.localName === "item" && !el.namespaceURI) : [];
}

async function episode(item, hit, feed, signal) {
  const landing = sourceUrl(value(item, "link"), feed);
  const tracks = [...item.children].flatMap((el) => {
    if (el.localName !== "transcript" || !namespaces.includes(el.namespaceURI) ||
        !["", "captions"].includes(el.getAttribute("rel") || "")) return [];
    const url = sourceUrl(el.getAttribute("url"), feed);
    const format = url && captionFormat(url, el.getAttribute("type") || "");
    const rank = /vtt/i.test(el.getAttribute("type") || "") || url?.pathname.endsWith(".vtt") ? 0 :
      format === "application/json" ? 2 : 1;
    return format ? [{ url, format, rank }] : [];
  }).sort((a, b) => a.rank - b.rank);
  const enclosure = child(item, "enclosure");
  const file = /^(?:audio|video)\//i.test(enclosure?.getAttribute("type") || "") &&
    sourceUrl(enclosure.getAttribute("url"), feed);
  for (const { url, format } of tracks.slice(0, 2)) {
    try {
      const { text } = await fetchSourceText(url, { signal, types: captionTypes });
      const paragraphs = captionBlocks(text, format);
      if (paragraphs.length < 14) continue;
      return { page: { url: url.href, original: file ? file.href : undefined, canSeek: !!file && /\.(?:mp3|m4a|mp4|ogg|opus|wav|webm)$/i.test(file.pathname),
        title: hit.title, paragraphs, timed: true, related: [], kind: "podcast-rss" } };
    } catch { /* a second published format may be available */ }
  }
  if (landing) return { hit: { url: landing.href, title: hit.title } };
  return {};
}

// The Apple catalog supplies episode identifiers, not evidence. Accept a
// transcript only from the same episode in its publisher's public RSS feed.
export async function searchPodcasts(query, signal) {
  if (!query) return { searched: false, pages: [], hits: [] };
  const url = new URL(catalogUrl);
  url.search = new URLSearchParams({ media: "podcast", entity: "podcastEpisode", limit: "12", term: query });
  let candidates;
  try {
    const { text } = await fetchSourceText(url, { signal, types: /^(?:application\/(?:json|javascript|x-javascript)|text\/(?:plain|javascript))$/, maxBytes: 512_000 });
    const { results } = JSON.parse(text);
    if (!Array.isArray(results)) throw Error("Invalid podcast results.");
    const terms = new Set(words(query).filter((word) => word.length > 2));
    candidates = results.flatMap((item) => {
      const feed = sourceUrl(item?.feedUrl);
      const title = item?.trackName;
      const guid = item?.episodeGuid;
      if (!feed || typeof title !== "string" || typeof guid !== "string" || !guid || guid.length > 500) return [];
      const score = new Set(words(title + " " + (item.collectionName || "")).filter((word) => terms.has(word))).size;
      return score >= 2 ? [{ feed, title: title.slice(0, 200), guid, score }] : [];
    }).sort((a, b) => b.score - a.score);
  } catch { return { searched: false, failed: true, pages: [], hits: [] }; }
  const feeds = new Map();
  for (const candidate of candidates) {
    const key = candidate.feed.href;
    if (!feeds.has(key) && feeds.size < 2) feeds.set(key, []);
    const entries = feeds.get(key);
    if (entries?.length < 2 && !entries.some(({ guid }) => guid === candidate.guid)) entries.push(candidate);
  }
  let failed = false;
  const items = (await Promise.all([...feeds.values()].map(async (entries) => {
    const feed = entries[0].feed;
    try {
      const { text } = await fetchSourceText(feed, { signal, types: feedTypes });
      const items = feedItems(text);
      return await Promise.all(entries.flatMap((hit) => {
        const matches = items.filter((item) => value(item, "guid") === hit.guid);
        return matches.length === 1 ? [episode(matches[0], hit, feed, signal)] : [];
      }));
    } catch { failed = true; return []; }
  }))).flat();
  return { searched: true, failed, pages: items.flatMap(({ page }) => page ? [page] : []),
    hits: items.flatMap(({ hit }) => hit ? [hit] : []) };
}
