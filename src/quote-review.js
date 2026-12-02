import { align, mentionedSpeaker, searchQueries, words } from "./evidence.js";
import { fetchSourceText, isAccessGate, parsePage } from "./source-fetch.js";

// Only this publisher's editorial fact-check format is supported. A false
// rating, headline, search snippet, or low transcript match alone is not proof.
export function reviewUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !["politifact.com", "www.politifact.com"].includes(url.hostname) ||
        !/^\/factchecks\/\d{4}\/[a-z]{3}\/\d{1,2}\/[\w-]+\/[\w-]+\/$/i.test(url.pathname)) return null;
    return "https://politifact.com" + url.pathname;
  } catch { return null; }
}

function citedPost(link) {
  try {
    const url = new URL(link.getAttribute("href"));
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        !/^(?:www\.)?(?:x|twitter)\.com$/.test(url.hostname)) return null;
    return /^\/[\w]+\/status\/(\d+)\/?$/.exec(url.pathname)?.[1];
  } catch { return null; }
}

function originalVideo(link) {
  try {
    const url = new URL(link.getAttribute("href"));
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const id = url.hostname === "youtu.be" ? url.pathname.slice(1) :
      /^(?:www\.)?youtube\.com$/.test(url.hostname) && url.pathname === "/watch" ? url.searchParams.get("v") : "";
    return id && /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : null;
  } catch { return null; }
}

const line = (element) => element?.textContent.replace(/\s+/gu, " ").trim() || "";
const quote = (element) => /^[“"](.{40,1200})[”"]$/u.exec(line(element))?.[1];

export function parseQuoteReview(page, url) {
  if (!reviewUrl(url)) return null;
  const heading = page.querySelector("h1.pf-single-factcheck-title");
  const body = heading?.closest(".center-col")?.querySelector(".m-textblock");
  const rating = page.querySelector('meta[property="og:image"]')?.content;
  if (!body || !/^https:\/\/(?:www\.)?politifact\.com\/.*\/meter-(?:false|pants-fire)\.png$/.test(rating || "")) return null;

  const paragraphs = [...body.querySelectorAll("p")];
  for (let i = 1; i < paragraphs.length - 4; i++) {
    const speaker = /^In the (?:video|clip), (.{2,80}) appeared to say:$/u.exec(line(paragraphs[i]))?.[1];
    const disputed = speaker && quote(paragraphs[i + 1]);
    if (!disputed) continue;
    // The correction must cite the exact specimen being quoted, not a random
    // post from a sidebar, a sources list, or a link to the original recording.
    const posts = paragraphs.slice(Math.max(0, i - 2), i)
      .filter((p) => /\b(?:video|clip)\b/i.test(line(p)))
      .flatMap((p) => [...p.querySelectorAll("a[href]")])
      .filter((a) => /\b(?:video|clip)\b/i.test(line(a))).map(citedPost).filter(Boolean);
    if (!posts.length) continue;

    const person = words(speaker).join(" ");
    const names = new Set([person, person.split(" ").at(-1)].filter(Boolean));
    const correctionAt = paragraphs.slice(i + 2, i + 6).findIndex((p) => {
      const text = words(line(p)).join(" ");
      const namedDenial = [...names].some((name) => ["didnt", "did not"].some((negation) =>
        ["that", "this", "those words"].some((target) => text.startsWith("but " + name + " " + negation + " say " + target + " "))));
      return namedDenial && /\baltered from\b/.test(text);
    });
    if (correctionAt < 0) continue;
    const at = i + 2 + correctionAt;
    const correction = paragraphs[at];
    const original = [...correction.querySelectorAll("a[href]")].map(originalVideo).find(Boolean);
    if (!original) continue;
    const originalAt = paragraphs.slice(at + 1, at + 5).findIndex((p) => {
      const text = words(line(p)).join(" ");
      return [...names].some((name) => text === "this is what " + name + " really said");
    });
    const authentic = originalAt < 0 ? null : quote(paragraphs[at + 2 + originalAt]);
    if (!authentic || words(authentic).length < 18 || align(disputed, [{ text: authentic }])) continue;
    return { posts, disputed, authentic, original, denial: line(correction), title: line(heading) };
  }
  return null;
}

export async function findQuoteRefutation(transcript, post, discovery) {
  const [query] = searchQueries(transcript, post);
  const terms = query?.replace(/\s*interview transcript$/, "");
  if (!terms || words(transcript).length < 18) return null;
  const person = mentionedSpeaker(post.text);
  const topic = words(transcript).slice(0, 12).filter((word) => word.length > 3 &&
    !/^(?:like|just|really|will|should|would|could|absolutely|think|going|gonna|right|said|says)$/.test(word)).slice(0, 2).join(" ");
  const providers = await Promise.all([
    discovery.query(("site:politifact.com/factchecks/ " + terms + " altered video quote").slice(0, 300)),
    searchCorrections([person, topic].filter(Boolean).join(" "), discovery.signal)
  ]);
  const candidates = [...new Map(providers.flatMap(({ results }) => results || []).flatMap((hit) => {
    const url = reviewUrl(hit.url);
    return url ? [[url, { ...hit, url }]] : [];
  })).values()].slice(0, 4);
  const pages = (await Promise.all(candidates.map(discovery.page))).filter(Boolean);
  for (const page of pages) {
    const review = page.quoteReview;
    if (!review?.posts.includes(post.id)) continue;
    const match = align(transcript, [{ text: review.disputed }]);
    if (!match || match.matched < Math.max(18, words(review.disputed).length * 0.8, words(transcript).length * 0.6)) continue;
    return {
      state: "refuted", label: "Quote refuted",
      reason: "PolitiFact linked this exact post and refuted the spoken quote. " + review.denial,
      url: page.url, linkLabel: "Read the quote correction", title: review.title,
      sourceUrl: review.original, evidenceLabel: "Open the original recording",
      quote: review.disputed, context: "Original wording: " + review.authentic, matchedWords: match.matched,
      searchDiagnostics: { pagesChecked: pages.length, searchMode: "quote-refutation" }
    };
  }
  return null;
}

async function searchCorrections(query, signal) {
  if (!query) return { results: [] };
  const url = new URL("https://politifact.com/search/");
  url.searchParams.set("q", query.slice(0, 140));
  try {
    const { text } = await fetchSourceText(url, { signal, types: /^text\/html$/, maxBytes: 1_000_000 });
    const page = parsePage(text);
    if (isAccessGate(page)) return { results: [] };
    const results = [...page.querySelectorAll("a[href]")].slice(0, 500).flatMap((a) => {
      try {
        const href = reviewUrl(new URL(a.getAttribute("href"), url).href);
        return href ? [{ url: href, title: a.textContent.trim().slice(0, 180) }] : [];
      } catch { return []; }
    });
    return { results };
  } catch { return { results: [] }; }
}
