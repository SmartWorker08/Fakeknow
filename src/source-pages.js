import { captionBlocks, captionFormat, captionTypes, timedBlocks } from "./caption-formats.js";
import { fetchSourceText, isAccessGate, parsePage, sourceUrl } from "./source-fetch.js";
import { parseQuoteReview } from "./quote-review.js";
import { parseIndexedEpisode } from "./transcript-index.js";

const youtube = /(^|\.)(?:youtube\.com|youtu\.be)$/;
const mediaFile = /\.(?:mp3|m4a|mp4|ogg|opus|wav|webm)$/i;
const htmlType = /^(?:text\/html|application\/xhtml\+xml)$/;
const tedTalk = /^\/talks\/([a-z0-9_]+)(?:\/transcript)?\/?$/;
const isTed = (url) => /^(?:www\.)?ted\.com$/.test(url.hostname) && tedTalk.test(url.pathname);
const recording = (href, base) => {
  const url = sourceUrl(href, base);
  if (!url) return null;
  if (youtube.test(url.hostname)) {
    const id = url.hostname === "youtu.be" ? url.pathname.slice(1) :
      url.pathname.startsWith("/embed/") ? url.pathname.slice(7) :
        url.pathname === "/watch" ? url.searchParams.get("v") : "";
    return /^[\w-]{11}$/.test(id || "") ? "https://www.youtube.com/watch?v=" + id : null;
  }
  return url.href;
};

export function candidateUrl(value) {
  const url = sourceUrl(value);
  if (!url || youtube.test(url.hostname) || /\.(?:pdf|zip|m3u8|png|jpe?g|gif)$/i.test(url.pathname) ||
      mediaFile.test(url.pathname)) return null;
  if (isTed(url)) {
    const [, slug] = tedTalk.exec(url.pathname);
    // Resolve the publisher's documented transcript view without following
    // its legacy /transcript redirect or attaching a video player.
    const language = url.searchParams.get("language");
    const view = new URL("https://www.ted.com/talks/" + slug + "?view=transcript");
    if (/^[a-z]{2,3}(?:-[a-zA-Z]{2,8})?$/.test(language || "")) view.searchParams.set("language", language);
    return view.href;
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function tedSource(page, url) {
  if (!isTed(url)) return null;
  try {
    const props = JSON.parse(page.querySelector("script#__NEXT_DATA__")?.textContent).props.pageProps;
    const { videoData: video, transcriptData: data } = props;
    const translation = data?.translation;
    const original = sourceUrl(video?.canonicalUrl);
    if (!video?.id || video.id !== data?.video?.id || original?.origin !== url.origin || original.pathname !== url.pathname ||
        !video.audioInternalLanguageCode || video.audioInternalLanguageCode !== translation?.language?.internalLanguageCode ||
        !Array.isArray(translation.paragraphs)) return null;
    const paragraphs = timedBlocks(translation.paragraphs.slice(0, 1000).flatMap(({ cues }) =>
      Array.isArray(cues) ? cues.slice(0, 1000).map(({ time, text }) =>
        ({ time: typeof time === "number" ? time / 1000 : NaN, text })) : []));
    if (paragraphs.length < 14) return null;
    return { url: url.href, original: original.href, canSeek: false, title: video.title || "TED Talk",
      paragraphs, timed: true, related: [], kind: "publisher-transcript" };
  } catch { return null; }
}

function structuredRecordings(page, url) {
  const possible = new Set();
  for (const el of [...page.querySelectorAll('script[type="application/ld+json"]')].slice(0, 40)) {
    try {
      const json = JSON.parse(el.textContent);
      const entries = Array.isArray(json) ? json : Array.isArray(json["@graph"]) ? json["@graph"] : [json];
      for (const item of entries.slice(0, 100)) {
        const clips = [item, item?.video, item?.audio].flat().filter(Boolean);
        for (const clip of clips) {
          if (!["VideoObject", "AudioObject", "PodcastEpisode"].includes(clip["@type"])) continue;
          const link = recording(clip.embedUrl || clip.contentUrl || clip.associatedMedia?.contentUrl, url);
          if (link) possible.add(link);
        }
      }
    } catch { /* not structured data */ }
  }
  return possible.size === 1 ? possible.values().next().value : undefined;
}

function articleBlocks(page) {
  const root = page.querySelector("main, [role='main']") || page.querySelector("article") || page;
  const selector = "p, blockquote, pre, li";
  const segments = new Intl.Segmenter(undefined, { granularity: "sentence" });
  const blocks = [];
  for (const el of root.querySelectorAll(selector)) {
    if (el.closest("nav, aside, footer, header, form, [hidden], [aria-hidden='true']") || el.querySelector(selector)) continue;
    const content = el.textContent.slice(0, 20_000).replace(/\s+/gu, " ").trim();
    if (content.length <= 20) continue;
    // Keep quotes readable when an archive puts an entire speech in one
    // long paragraph, without discarding the later part of the paragraph.
    const text = content.length > 155 ? [...segments.segment(content)].map(({ segment }) => segment.trim()) : [content];
    for (const line of text) {
      if (line) blocks.push({ text: line.slice(0, 1600) });
      if (blocks.length >= 1800) return blocks;
    }
  }
  return blocks;
}

function articleReporting(page) {
  const published = page.querySelector('meta[property="article:published_time"]')?.getAttribute("content");
  if (!published || !Number.isFinite(Date.parse(published))) return null;
  const root = page.querySelector("article") || page.querySelector("main, [role='main']");
  if (!root) return null;
  const paragraphs = [];
  const events = [];
  for (const element of [...root.querySelectorAll("p")].slice(0, 100)) {
    if (element.closest("blockquote, aside, footer, [hidden]")) continue;
    const text = element.textContent.trim().slice(0, 1800);
    const quotes = [...text.matchAll(/"([^"\n]{3,250})"|“([^”\n]{3,250})”/gu)].map((hit) => hit[1] || hit[2]);
    if (quotes.length) paragraphs.push({ attribution: text, quotes });
    for (const [, event] of text.matchAll(/\b(?:at|during|from)\s+([\p{Lu}][\p{L}.-]+(?:\s+[\p{Lu}][\p{L}.-]+){1,4}\s+(?:19|20)\d{2})\b/gu)) {
      events.push({ event, attribution: text });
    }
  }
  return paragraphs.length ? { paragraphs, events } : null;
}

function relatedLinks(page, url) {
  const root = page.querySelector("main, [role='main']") || page.querySelector("article") || page;
  return [...root.querySelectorAll("a[href]")].slice(0, 1200).flatMap((el) => {
    const href = sourceUrl(el.getAttribute("href"), url);
    const title = el.textContent.trim().slice(0, 180);
    if (!href || href.origin !== url.origin || href.href === url.href || title.length < 7 ||
        !/\/(?:videos?|interviews?|podcasts?|episodes?|transcripts?|speeches|hearings?|briefings?|remarks|testimony|talks|events)\//i.test(href.pathname)) return [];
    return [{ url: href.href, title }];
  }).slice(0, 80);
}

async function publisherTrack(page, url, title, signal) {
  const elements = [...page.querySelectorAll("video, audio")];
  if (elements.length !== 1) return null;
  const media = elements[0];
  const tracks = [...media.querySelectorAll(":scope > track[src]")].filter((track) =>
    /^(?:captions|subtitles)$/i.test(track.getAttribute("kind") || "subtitles"));
  const track = tracks.length === 1 ? tracks[0] : tracks.filter((item) => item.hasAttribute("default")).length === 1 ?
    tracks.find((item) => item.hasAttribute("default")) : null;
  if (!track) return null;
  const href = sourceUrl(track.getAttribute("src"), url);
  const file = sourceUrl(media.getAttribute("src") || media.querySelector("source[src]")?.getAttribute("src"), url);
  if (!href || !file) return null;
  try {
    const { text, type } = await fetchSourceText(href, { signal, types: captionTypes });
    const format = captionFormat(href, type) || (text.trimStart().startsWith("WEBVTT") ? "timed-text" : null);
    const paragraphs = format ? captionBlocks(text, format) : [];
    if (paragraphs.length < 14) return null;
    const canSeek = mediaFile.test(file.pathname);
    return { url: href.href, original: canSeek ? file.href : url.href, canSeek, title,
      paragraphs, timed: true, related: [], kind: "publisher-captions" };
  } catch { return null; }
}

export async function fetchPage(hit, signal) {
  const url = new URL(hit.url);
  const rawCaption = /\.(?:vtt|srt)$/i.test(url.pathname);
  const { text } = await fetchSourceText(url, { signal, types: rawCaption ? captionTypes : htmlType });
  if (rawCaption) {
    const paragraphs = captionBlocks(text, "timed-text");
    return { url: url.href, title: hit.title, paragraphs, timed: paragraphs.length >= 14, related: [], kind: "caption-file" };
  }
  const page = parsePage(text);
  if (isAccessGate(page)) throw Error("Source requires access confirmation.");
  const indexed = parseIndexedEpisode(page, url);
  if (indexed) return indexed;
  const title = page.querySelector('meta[property="og:title"]')?.content?.trim() ||
    page.querySelector("title")?.textContent.trim() || hit.title;
  const publisher = tedSource(page, url);
  if (publisher) return publisher;
  const cues = [...page.querySelectorAll("[data-start]")].slice(0, 30_000).flatMap((el) => {
    const value = el.getAttribute("data-start").trim();
    return /^\d+(?:\.\d+)?$/.test(value) && el.textContent.trim().length > 14 ?
      [{ time: Number(value), text: el.textContent }] : [];
  });
  // Some public transcript sites ship cue records in hydration data.
  // Read only coordinate/text records; never evaluate the site's JavaScript.
  for (const script of page.querySelectorAll("script:not([src])")) {
    if (!script.textContent.includes("words") || cues.length >= 30_000) continue;
    const payload = script.textContent.replace(/\\+"/g, '"');
    for (const match of payload.matchAll(/\{"t":(\d+(?:\.\d+)?),"text":"(.{1,1600}?)","words":/gs)) {
      cues.push({ time: Number(match[1]), text: match[2].replace(/\\+n/g, " ") });
      if (cues.length >= 30_000) break;
    }
  }
  const blocks = timedBlocks(cues);
  const original = blocks.length >= 14 ? structuredRecordings(page, url) : undefined;
  if (!original) {
    const attachment = await publisherTrack(page, url, title, signal);
    if (attachment) return attachment;
  }
  const timed = blocks.length >= 14;
  const canSeek = original && (youtube.test(new URL(original).hostname) || mediaFile.test(new URL(original).pathname));
  return { url: url.href, original, canSeek, title, paragraphs: timed ? blocks : articleBlocks(page),
    timed, related: timed ? [] : relatedLinks(page, url), quoteReview: parseQuoteReview(page, url.href),
    reporting: !timed && articleReporting(page), kind: timed ? "indexed-transcript" : "publisher-page" };
}
