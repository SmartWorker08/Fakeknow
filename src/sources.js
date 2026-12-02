import { align, archiveQuery, atTime, searchQueries, words } from "./evidence.js";
import { findQuoteRefutation, parseQuoteReview } from "./quote-review.js";

function sourceUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password || !/^[a-z0-9.-]+\.[a-z][a-z]+$/i.test(host)) return null;
    if (/(^|\.)(local|localhost|test|internal|onion|x\.com|twitter\.com|duckduckgo\.com|facebook\.com|instagram\.com|tiktok\.com)$/.test(host)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

async function textLimited(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let result = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return result + decoder.decode();
    total += value.byteLength;
    if (total > 5_000_000) {
      await reader.cancel();
      return result;
    }
    result += decoder.decode(value, { stream: true });
  }
}

function parsePage(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function parseSource(html, url, title) {
  const page = parsePage(html);
  title = page.querySelector("title")?.textContent.trim() || title;
  let original;
  for (const el of page.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const json = JSON.parse(el.textContent);
      const entries = Array.isArray(json) ? json : Array.isArray(json["@graph"]) ? json["@graph"] : [json];
      for (const item of entries) {
        const link = item?.isBasedOn || item?.video?.embedUrl || (item?.["@type"] === "VideoObject" && item.embedUrl);
        const found = typeof link === "string" && sourceUrl(link);
        if (found) {
          if (found.hostname === "www.youtube.com" && found.pathname.startsWith("/embed/")) {
            const id = found.pathname.slice(7);
            found.pathname = "/watch";
            found.search = "v=" + encodeURIComponent(id);
          }
          original ??= found.href;
        }
      }
    } catch { /* not structured data */ }
  }
  const blocks = new Map();
  for (const el of page.querySelectorAll("[data-start]")) {
    const time = Number(el.dataset.start);
    const text = el.textContent.trim();
    if (Number.isFinite(time) && text.length > 14 && text.length <= 1600) blocks.set(time, { time, text });
  }
  // Some public transcript sites ship their cue text in hydration data.
  // Read only coordinate/text records; do not evaluate the site's JavaScript.
  for (const script of page.querySelectorAll("script:not([src])")) {
    if (!script.textContent.includes("words")) continue;
    const payload = script.textContent.replace(/\\+"/g, '"');
    for (const match of payload.matchAll(/\{"t":(\d+(?:\.\d+)?),"text":"(.{1,1600}?)","words":/gs)) {
      blocks.set(Number(match[1]), { time: Number(match[1]), text: match[2].replace(/\\+n/g, " ") });
    }
  }
  const timed = blocks.size >= 14;
  const paragraphs = timed ? [...blocks.values()].sort((a, b) => a.time - b.time) :
    [...page.querySelectorAll("main p, article p, blockquote")].slice(0, 600)
      .map((el) => ({ text: el.textContent.trim().slice(0, 1600) })).filter(({ text }) => text.length > 20);
  const related = timed ? [] : [...page.querySelectorAll("main a[href], article a[href]")]
    .map((el) => {
      try {
        const href = sourceUrl(new URL(el.getAttribute("href"), url).href);
        const title = el.textContent.trim().slice(0, 180);
        if (href && href.origin === url.origin && /\/(video|interview|podcasts?|episodes?|transcripts?)\//.test(href.pathname) &&
          href.href !== url.href && title.length > 6) return { url: href.href, title };
      } catch { /* malformed link */ }
    }).filter(Boolean).slice(0, 80);
  return { url: url.href, original, title, paragraphs, timed, related, quoteReview: parseQuoteReview(page, url.href) };
}

async function fetchPage(hit) {
  const url = sourceUrl(hit.url);
  if (!url || /(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)) return null;
  try {
    // Redirects are rejected instead of handing an arbitrary source a trusted browser origin.
    const res = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4500) });
    if (!res.ok || !res.headers.get("content-type")?.includes("text/html")) return null;
    return parseSource(await textLimited(res), url, hit.title);
  } catch { return null; }
}

const clockLabel = (time) => Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
const isArchive = (page) => /\b(archive|interviews|episodes)\b/i.test(page.title);
const sourcePriority = (hit) => Number(/\b(transcript|archive|interview|podcast)\b/i.test(hit.url + " " + hit.title));
const prioritized = (hits) => hits.filter(({ url }) =>
  sourceUrl(url) && !/(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname))
  .sort((a, b) => sourcePriority(b) - sourcePriority(a));

// A job can start discovery from the public post text during media retrieval
// and ASR. Search replies and source fetches are shared with the final match.
export function createDiscovery(search) {
  const queries = new Map();
  const pages = new Map();
  function query(value) {
    if (!queries.has(value)) queries.set(value, search(value));
    return queries.get(value);
  }
  function page(hit) {
    if (!pages.has(hit.url)) pages.set(hit.url, fetchPage(hit));
    return pages.get(hit.url);
  }
  function prime(value) {
    void query(value).then(({ results }) => {
      for (const hit of prioritized(results || []).slice(0, 3)) {
        void page(hit).then((document) => {
          if (document && isArchive(document)) {
            for (const entry of document.related.slice(0, 2)) void page(entry);
          }
        });
      }
    });
  }
  async function firstStrong(value, check) {
    const reply = await query(value);
    async function probe(hit, mayExpand) {
      const source = await page(hit);
      if (source) {
        const winner = check(source);
        if (winner) return winner;
        if (mayExpand && isArchive(source)) return Promise.any(source.related.slice(0, 2).map((child) => probe(child, false)));
      }
      throw Error("No strong match on this page.");
    }
    return Promise.any(prioritized(reply.results || []).slice(0, 3).map((hit) => probe(hit, true)));
  }
  return { query, page, prime, firstStrong };
}

export async function findEvidence(transcript, post, discovery) {
  const phrases = searchQueries(transcript, post);
  const archive = archiveQuery(post);
  const seeds = [phrases[0], archive].filter(Boolean);
  const queries = [...new Set([...seeds, ...phrases.slice(1)])];
  const wordCount = words(transcript).length;
  let earlyChecked = 0;
  let alignmentMs = 0;
  const checkEarly = (page) => {
    if (!page.timed || !page.original) return null;
    earlyChecked++;
    const start = performance.now();
    const hit = align(transcript, page.paragraphs);
    alignmentMs += performance.now() - start;
    if (hit && Number.isFinite(hit.time) && hit.matched >= Math.max(24, wordCount * 0.8)) {
      return resultFor({ page, hit }, wordCount, {
        pagesChecked: earlyChecked, alignmentMs: Math.round(alignmentMs), searchMode: "strong-match"
      });
    }
    return null;
  };
  const early = Promise.any(seeds.map((query) => discovery.firstStrong(query, checkEarly))).catch(() => null);
  // Give an already primed verified source a small head start. If it is not
  // ready, race it against the unchanged comprehensive lookup.
  const initial = await Promise.race([early, new Promise((resolve) => setTimeout(resolve, 175))]);
  if (initial) return initial;
  const full = exhaustiveEvidence(transcript, wordCount, queries, discovery);
  const wording = await Promise.race([early.then((match) => match || full), full]);
  if (wording.state === "confirmed" || wording.state === "error") return wording;
  return await findQuoteRefutation(transcript, post, discovery) ?? wording;
}

async function exhaustiveEvidence(transcript, wordCount, queries, discovery) {
  const replies = await Promise.all(queries.map(async (query) => {
    const reply = await discovery.query(query);
    for (const hit of prioritized(reply.results || []).slice(0, 3)) void discovery.page(hit);
    return reply;
  }));
  const hits = [...new Map(replies.flatMap((r) => r.results || [])
    .map((hit) => [hit.url, hit])).values()];
  const sources = prioritized(hits).slice(0, 12);
  const pages = (await Promise.all(sources.map(discovery.page))).filter(Boolean);
  let alignMs = 0;
  const matchPages = (items) => items.flatMap((page) => {
    const start = performance.now();
    const hit = align(transcript, page.paragraphs);
    alignMs += performance.now() - start;
    return hit ? [{ page, hit }] : [];
  });
  const matches = matchPages(pages);
  if (!matches.some(({ page }) => page.timed)) {
    const seen = new Set(hits.map((hit) => hit.url));
    const hints = new Set(words(queries[0]).filter((word) => word.length > 3 && !["interview", "transcript"].includes(word)));
    const related = [...new Map(pages.flatMap((page) => page.related).map((hit) => [hit.url, hit])).values()]
      .filter((hit) => !seen.has(hit.url));
    const ranked = related.map((hit) => ({ hit, score: new Set(words(hit.title + " " + new URL(hit.url).pathname)
      .filter((word) => hints.has(word))).size }));
    ranked.sort((a, b) => b.score - a.score);
    // Archive and episode listings are usually newest-first. Reserve slots for
    // recent entries as well as wording-based ranking, since series titles can
    // lack the speaker's name or any words uttered in the clip.
    const newest = pages.filter(isArchive)
      .flatMap((page) => page.related.slice(0, 2));
    const follow = [...new Map([...newest, ...ranked.slice(0, 5).map(({ hit }) => hit)]
      .filter((hit) => !seen.has(hit.url)).map((hit) => [hit.url, hit])).values()].slice(0, 9);
    const extra = (await Promise.all(follow.map(discovery.page))).filter(Boolean);
    matches.push(...matchPages(extra));
  }
  matches.sort((a, b) => Number(b.page.timed) - Number(a.page.timed) || b.hit.matched - a.hit.matched);
  const winner = matches[0];
  const searchDiagnostics = {
    resultCount: hits.length,
    pagesChecked: pages.length,
    alignmentMs: Math.round(alignMs), searchMode: "full"
  };
  if (!winner) {
    return replies.every((r) => r.blocked)
      ? { state: "error", label: "Web search unavailable", reason: replies.some((r) => r.reason === "rate-limited") ?
        "The search provider is rate-limiting requests. Try again shortly." : "The search provider did not return usable results. Try again.", searchDiagnostics }
      : { state: "unknown", label: "No source found", reason: "None of the checked web results contained a sufficiently long matching passage.", searchDiagnostics };
  }
  return resultFor(winner, wordCount, searchDiagnostics);
}

function resultFor({ page, hit }, wordCount, searchDiagnostics) {
  const timed = page.timed && Number.isFinite(hit.time);
  const original = timed && page.original;
  const full = hit.matched >= wordCount * 0.6;
  const verified = !!original && full;
  const partial = timed && !full;
  return {
    state: verified ? "confirmed" : partial ? "partial" : "lead",
    label: verified ? "Wording verified" : partial ? "Partial match" : "Possible source",
    url: original ? atTime(page.original, hit.time) : page.url,
    linkLabel: original ? "Original at " + clockLabel(hit.time) : timed ? "Transcript at " + clockLabel(hit.time) : "Open source",
    reason: timed ? (verified ? "Multiple passages match a timestamped transcript linked to the original recording. " :
      partial ? "Only part of the clip matched the timestamped transcript. " :
        "The wording matches a timestamped transcript, but it does not link to the original recording. ") +
      "This does not prove that the audio or video is unaltered." :
      "A page contains matching wording, but no timestamp in the original was verified.",
    title: page.title,
    context: hit.context ? "Before the clip: " + hit.context.slice(-290) : "",
    quote: hit.quote.slice(0, 155),
    matchedWords: hit.matched,
    sourceUrl: page.url,
    sourceTime: hit.time,
    searchDiagnostics
  };
}
