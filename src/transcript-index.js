import { words, mentionedSpeaker } from "./evidence.js";
import { fetchSourceText, isAccessGate, parsePage, sourceUrl } from "./source-fetch.js";

const origin = "https://podscripts.co";
const html = /^text\/html$/;
const showPath = /^\/podcasts\/([\w-]{2,130})\/?$/;
const episodePath = /^\/podcasts\/([\w-]{2,130})\/([\w-]{4,250})\/?$/;
const key = (value) => words(value).join(" ");
const slug = (value) => words(value).join("-");

async function publicPage(url, signal) {
  const { text } = await fetchSourceText(url, { signal, types: html, maxBytes: 2_500_000 });
  const page = parsePage(text);
  if (isAccessGate(page)) throw Error("The transcript index requires access confirmation.");
  return page;
}

// The public search lists shows, not individual episode hits for anonymous
// visitors. Use only those show links and the public episode directories.
export async function searchTranscriptShows(anchors, signal) {
  let searched = false;
  const groups = await Promise.all(anchors.slice(0, 2).map(async (phrase) => {
    const url = new URL("/mass-search/", origin);
    url.search = new URLSearchParams({ search_type: "basic", exact_match: "1", keywordsToSearch: phrase });
    try {
      const page = await publicPage(url, signal);
      if (!page.querySelector("title")?.textContent.startsWith("Mass Results")) return [];
      searched = true;
      return [...page.querySelectorAll("a.res-links[href]")].slice(0, 3).flatMap((a) => {
        const url = sourceUrl(a.getAttribute("href"), origin);
        const show = url?.origin === origin && showPath.exec(url.pathname)?.[1];
        return show ? [{ show, title: a.textContent.trim() }] : [];
      });
    } catch { return []; }
  }));
  const shows = new Map();
  for (const group of groups) for (const entry of group) {
    const count = (shows.get(entry.show)?.count || 0) + 1;
    shows.set(entry.show, { ...entry, count });
  }
  return { searched, shows: [...shows.values()].sort((a, b) => b.count - a.count).slice(0, 4) };
}

export async function recentTranscriptEpisodes(shows, post, signal) {
  const person = mentionedSpeaker(post.text);
  const name = key(person || "");
  const family = name.split(" ").at(-1);
  const hint = new Set(words(post.text.split(/\r?\n/, 1)[0]).filter((word) => word.length > 4));
  const episodes = await Promise.all(shows.slice(0, 3).map(async ({ show }) => {
    const base = new URL("/podcasts/" + show + "/", origin);
    try {
      const page = await publicPage(base, signal);
      const hits = new Map();
      for (const a of page.querySelectorAll("a[href]")) {
        const url = sourceUrl(a.getAttribute("href"), base);
        const title = a.textContent.trim();
        if (url?.origin !== origin || episodePath.exec(url.pathname)?.[1] !== show || title.length < 16 || hits.has(url.href)) continue;
        const titleKey = key(title);
        const score = (name && (" " + titleKey + " ").includes(" " + name + " ") ? 20 :
          family && words(title).includes(family) ? 6 : 0) + words(title).filter((word) => hint.has(word)).length;
        hits.set(url.href, { url: url.href, title, score });
      }
      return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 2);
    } catch { return []; }
  }));
  return episodes.flat();
}

// Resolve an indexed episode key from the independently published series and
// title. A guessed path is only a candidate, never proof of a match.
export function transcriptForVideo(video) {
  const show = slug(video.channel);
  const episode = slug(video.title);
  if (!showPath.test("/podcasts/" + show) || !episodePath.test("/podcasts/" + show + "/" + episode)) return null;
  return { url: origin + "/podcasts/" + show + "/" + episode, title: video.title, video };
}

export function videoDescribesEpisode(video, episode) {
  return !!episode.series && key(video.title) === key(episode.title) && key(video.channel) === key(episode.series);
}

export function parseIndexedEpisode(page, url) {
  if (url.origin !== origin || !episodePath.test(url.pathname)) return null;
  let info;
  for (const node of page.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const entry = JSON.parse(node.textContent);
      const canonical = sourceUrl(entry?.url);
      if (entry?.["@type"] === "PodcastEpisode" && canonical?.origin === origin &&
          canonical.pathname.replace(/\/$/, "") === url.pathname.replace(/\/$/, "") &&
          typeof entry.name === "string" && typeof entry.partOfSeries?.name === "string") {
        info = entry;
        break;
      }
    } catch { /* not structured episode data */ }
  }
  if (!info) return null;
  const paragraphs = [...page.querySelectorAll(".psb-ep__sentence[data-seconds]")].slice(0, 30_000).flatMap((node) => {
    const seconds = node.getAttribute("data-seconds");
    const time = Number(seconds);
    const text = node.textContent.trim();
    return /^\d{1,6}$/.test(seconds) && time <= 7 * 86400 && text && text.length <= 1600 ? [{ time, text }] : [];
  }).sort((a, b) => a.time - b.time);
  if (paragraphs.length < 14) return null;
  return { url: url.href, title: info.name, series: info.partOfSeries.name, paragraphs, timed: true, related: [],
    transcriptAnchor: "segment-", kind: "indexed-podcast-transcript" };
}
