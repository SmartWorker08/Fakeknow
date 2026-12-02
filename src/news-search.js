import { words } from "./evidence.js";
import { fetchSourceText, isAccessGate, parsePage, sourceUrl } from "./source-fetch.js";

const xmlTypes = /^(?:application\/(?:rss\+xml|xml|atom\+xml)|text\/xml)$/;
const htmlTypes = /^(?:text\/html|application\/xhtml\+xml)$/;
const plain = (value) => words(value).join(" ");
const feedOptions = { types: xmlTypes, maxBytes: 512_000 };

async function loadFeed(url, signal) {
  try { return await fetchSourceText(url, { ...feedOptions, signal }); }
  catch (error) {
    // Retry one transient request, never a rate limit, access denial, or
    // format error. The second request has the same no-redirect policy.
    if (signal?.aborted || (error.status ? error.status < 500 : !["TypeError", "TimeoutError"].includes(error.name))) throw error;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return fetchSourceText(url, { ...feedOptions, signal });
  }
}

function rssItems(text) {
  if (/<!DOCTYPE/i.test(text)) throw Error("Unsupported news feed.");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.documentElement.localName !== "rss" || doc.querySelector("parsererror")) throw Error("Invalid news feed.");
  return [...doc.querySelectorAll("rss > channel > item")].slice(0, 60);
}

function publisherLink(hits, candidates, home) {
  const titles = hits.map(({ title }) => plain(title));
  const scored = candidates.flatMap(({ title, href }) => {
    const url = sourceUrl(href, home);
    if (!url || url.origin !== home.origin || url.pathname === home.pathname) return [];
    const normalized = plain(title);
    if (normalized.length < 20) return [];
    for (const [index, headline] of titles.entries()) {
      if (headline === normalized) return [{ url: url.href, title, score: 100 - index }];
      if (normalized.split(" ").length >= 6 && (headline.startsWith(normalized + " ") ||
          normalized.startsWith(headline + " "))) return [{ url: url.href, title, score: 90 - index }];
    }
    return [];
  });
  return scored.sort((a, b) => b.score - a.score)[0];
}

async function publisherArticle(home, candidates, signal) {
  try {
    const { text } = await fetchSourceText(home, { signal, types: htmlTypes, maxBytes: 2_500_000 });
    const page = parsePage(text);
    if (isAccessGate(page)) return null;
    const links = [...page.querySelectorAll("a[href]")].slice(0, 1200).map((a) =>
      ({ title: a.textContent.trim(), href: a.getAttribute("href") }));
    const fromHome = publisherLink(candidates, links, home);
    if (fromHome) return fromHome;
    const feed = sourceUrl(page.querySelector('link[rel="alternate"][type="application/rss+xml"]')?.getAttribute("href"), home);
    if (feed?.origin !== home.origin) return null;
    const rss = await fetchSourceText(feed, { signal, types: xmlTypes });
    return publisherLink(candidates, rssItems(rss.text).map((item) =>
      ({ title: item.querySelector("title")?.textContent.trim() || "", href: item.querySelector("link")?.textContent.trim() })), home);
  } catch { return null; }
}

// Use the feed as a publisher/title index only. Never resolve its tracking
// links: those can lead to consent. Read matching links from the publisher.
export async function searchNews(query, signal) {
  if (!query) return { searched: false, hits: [] };
  const feed = new URL("https://news.google.com/rss/search");
  feed.search = new URLSearchParams({ q: query, hl: "en-US", gl: "US", ceid: "US:en" });
  try {
    const { text } = await loadFeed(feed, signal);
    const publishers = new Map();
    for (const item of rssItems(text)) {
      const source = item.querySelector("source[url]");
      const home = sourceUrl(source?.getAttribute("url"));
      const label = source?.textContent.trim();
      const title = item.querySelector("title")?.textContent.trim();
      if (!home || !title || !label || title.length > 300) continue;
      const suffix = " - " + label;
      const clean = title.endsWith(suffix) ? title.slice(0, -suffix.length) : title;
      if (!publishers.has(home.href) && publishers.size < 5) publishers.set(home.href, []);
      const entries = publishers.get(home.href);
      if (entries && entries.length < 3) entries.push({ title: clean });
    }
    const hits = (await Promise.all([...publishers].map(([home, entries]) =>
      publisherArticle(new URL(home), entries, signal)))).filter(Boolean);
    return { searched: true, hits };
  } catch (error) {
    const failure = error.status ? "http-" + error.status : error.name === "TypeError" ? "network-or-redirect" :
      error.name === "TimeoutError" ? "timeout" : "unsupported-response";
    return { searched: false, failure, hits: [] };
  }
}
