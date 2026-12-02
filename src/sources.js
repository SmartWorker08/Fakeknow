import { align, alignReportedQuotes, archiveAnchors, archiveQuery, atTime, expansionQueries, matchingChapter, mentionedSpeaker, newsTopic,
  searchQueries, videoQueries, words } from "./evidence.js";
import { searchNews } from "./news-search.js";
import { searchPodcasts } from "./podcast-search.js";
import { parliamentaryContext, readHansard, searchHansard, searchWikisource } from "./public-records.js";
import { findQuoteRefutation } from "./quote-review.js";
import { candidateUrl, fetchPage } from "./source-pages.js";
import { recentTranscriptEpisodes, searchTranscriptShows, transcriptForVideo, videoDescribesEpisode } from "./transcript-index.js";
import { eventRecording, readVideo, searchVideos } from "./video-search.js";

const clockLabel = (time) => Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
const isArchive = (page) => /\b(archive|interviews|episodes|briefings|hearings|library)\b/i.test(page.title);
const priority = (hit) => /(?:\.srt$|\.vtt$|ted\.com\/talks\/)/i.test(hit.url) ? 2 :
  Number(/\b(transcript|archive|interview|podcast|remarks|hearing|speech|testimony|briefing)\b/i.test(hit.url + " " + hit.title));
const matchRank = { confirmed: 4, "transcript-match": 3, partial: 1, lead: 0 };
const strongWording = (hit, wordCount) => hit.matched >= Math.max(24, wordCount * 0.8);
const hasTime = ({ page, hit }) => page.timed && Number.isFinite(hit.time);

function matchState(match, wordCount) {
  const { page, hit } = match;
  const timed = hasTime(match);
  const full = hit.matched >= wordCount * 0.6;
  if (timed && page.original && full) return "confirmed";
  // A correction may reproduce the disputed words to rebut them, not to
  // present them as a transcript of the source recording.
  if (!page.quoteReview && strongWording(hit, wordCount)) return "transcript-match";
  return timed && !full ? "partial" : "lead";
}

function rankMatch(match, wordCount) {
  const state = matchState(match, wordCount);
  return state === "lead" && hasTime(match) ? 2 : matchRank[state];
}

function ranked(hits) {
  const unique = new Map();
  for (const hit of hits) {
    const url = candidateUrl(hit?.url);
    if (url && !unique.has(url)) unique.set(url, { ...hit, url });
  }
  return [...unique.values()].sort((a, b) => priority(b) - priority(a));
}

function mix(groups, limit) {
  const ordered = groups.map(ranked);
  const hits = new Map();
  for (let rank = 0; rank < Math.max(0, ...ordered.map((group) => group.length)); rank++) {
    for (const group of ordered) {
      const hit = group[rank];
      if (hit && !hits.has(hit.url)) hits.set(hit.url, hit);
    }
  }
  const hosts = new Map();
  const pool = [];
  const overflow = [];
  for (const hit of hits.values()) {
    const host = new URL(hit.url).hostname.replace(/^www\./, "");
    const used = hosts.get(host) || 0;
    hosts.set(host, used + 1);
    (used < 2 ? pool : overflow).push(hit);
  }
  return pool.concat(overflow).slice(0, limit);
}

// Short-lived per-job state. The same candidate is fetched at most once;
// optional work is canceled when a decisive early source has already won.
export function createDiscovery(search) {
  const abort = new AbortController();
  const queries = new Map();
  const replies = new Map();
  const pages = new Map();
  const completed = new Map();
  const pending = [];
  let running = 0;
  let failures = 0;
  function query(value) {
    if (!search) return Promise.resolve({ results: [], skipped: true });
    if (!queries.has(value)) {
      const task = abort.signal.aborted ? Promise.resolve({ blocked: true }) : Promise.resolve()
        .then(() => search(value)).catch(() => ({ results: [], blocked: true, reason: "unavailable" }));
      queries.set(value, task.then((reply) => {
        const result = reply && Array.isArray(reply.results) ? reply : { results: [], blocked: true };
        replies.set(value, result);
        return result;
      }));
    }
    return queries.get(value);
  }
  function dispatch() {
    while (pending.length && running < 7 && !abort.signal.aborted) {
      const { hit, resolve } = pending.shift();
      running++;
      void fetchPage(hit, abort.signal).then((document) => {
        completed.set(document.url, document);
        resolve(document);
      }, () => { failures++; resolve(null); }).finally(() => { running--; dispatch(); });
    }
  }
  function page(hit) {
    const url = candidateUrl(hit.url);
    if (!url || abort.signal.aborted) return Promise.resolve(null);
    if (!pages.has(url)) {
      if (pages.size >= 38) return Promise.resolve(null);
      pages.set(url, new Promise((resolve) => pending.push({ hit: { ...hit, url }, resolve })));
      dispatch();
    }
    return pages.get(url);
  }
  function prime(value) {
    void query(value).then(({ results }) => {
      for (const hit of ranked(results).slice(0, 3)) {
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
    return Promise.any(ranked(reply.results).slice(0, 3).map((hit) => probe(hit, true)));
  }
  return {
    query, page, prime, firstStrong, completed, replies, signal: abort.signal, hasWebSearch: !!search,
    lookupFailures: () => failures,
    close() {
      abort.abort();
      for (const { resolve } of pending.splice(0)) resolve(null);
    }
  };
}

export async function findEvidence(transcript, post, discovery) {
  const phrases = searchQueries(transcript, post);
  const seeds = [phrases[0], archiveQuery(post)].filter(Boolean);
  const queries = [...new Set([...seeds, ...phrases.slice(1)])];
  const wordCount = words(transcript).length;
  const aligned = new Map();
  let alignmentMs = 0;
  let podcast = { searched: false, pages: [], hits: [] };
  let news = { searched: false, hits: [] };
  let videos = { searched: false, hits: [] };
  let transcriptIndex = { searched: false, shows: [] };
  let wiki = { searched: false, hits: [] };
  let hansard = { searched: false, hits: [] };
  let debates = [];
  let directVideoSearches = 0;
  let directVideoCandidates = 0;
  let directVideoPages = 0;
  const indexedHits = new Map();
  const episodeRecordings = new Map();
  const directVideos = new Map();
  let chapterLead;
  let reporting;
  let refutation;
  let timedOut = false;
  const inspect = (page) => {
    if (!page.paragraphs.length) return null;
    if (!aligned.has(page.url)) {
      const start = performance.now();
      aligned.set(page.url, align(transcript, page.paragraphs));
      alignmentMs += performance.now() - start;
    }
    return aligned.get(page.url);
  };
  const checkEarly = (page) => {
    if (!page.timed || !page.original) return null;
    const hit = inspect(page);
    return hit && Number.isFinite(hit.time) && strongWording(hit, wordCount) ? { page, hit } : null;
  };
  const diagnostics = (searchMode) => {
    const replies = [...discovery.replies.values()];
    const links = new Set([...replies.flatMap(({ results }) => results), ...podcast.hits, ...news.hits,
      ...videos.hits, ...directVideos.values(), ...indexedHits.values(), ...wiki.hits, ...debates]
      .map(({ url }) => url));
    const pages = [...discovery.completed.values(), ...podcast.pages, ...debates];
    return {
      resultCount: links.size, pagesChecked: aligned.size, sourceFetchFailures: discovery.lookupFailures(),
      webSearches: replies.filter((reply) => !reply.blocked).length,
      webSearchFailures: replies.filter((reply) => reply.blocked).length,
      exaEnabled: discovery.hasWebSearch,
      sourceKinds: [...new Set(pages.map(({ kind }) => kind))],
      podcastCatalogSearched: podcast.searched, podcastLookupFailed: !!podcast.failed,
      newsSearched: news.searched, newsArticleCount: news.hits.length, newsLookupFailure: news.failure,
      videoSearchSearched: videos.searched,
      videoCandidateCount: videos.hits.length, directVideoSearches,
      directVideoCandidates, directVideoPages,
      transcriptIndexSearched: transcriptIndex.searched, transcriptIndexShows: transcriptIndex.shows.length,
      wikisourceSearched: wiki.searched, wikisourceCandidates: wiki.hits.length, wikisourceFailed: !!wiki.failed,
      hansardSearched: hansard.searched, hansardContributions: debates.length,
      hansardFailed: !!hansard.failed || (hansard.hits.length > 0 && !debates.length),
      indexedTranscriptCount: pages.filter((page) => page.kind === "indexed-podcast-transcript").length,
      alignmentMs: Math.round(alignmentMs), searchMode, searchTimedOut: timedOut
    };
  };
  const early = Promise.any(seeds.map((query) => discovery.firstStrong(query, checkEarly))).catch(() => null);
  // Give an already primed verified source a small head start.
  const initial = await Promise.race([early, new Promise((resolve) => setTimeout(resolve, 175))]);
  if (initial) return resultFor(initial, wordCount, diagnostics("strong-match"));

  const best = () => {
    const matches = [...discovery.completed.values(), ...podcast.pages, ...debates].flatMap((page) => {
      const hit = inspect(page);
      return hit ? [{ page, hit }] : [];
    });
    return matches.sort((a, b) => rankMatch(b, wordCount) - rankMatch(a, wordCount) ||
      b.hit.matched - a.hit.matched || Number(hasTime(b)) - Number(hasTime(a)))[0];
  };
  const lookup = (values) => Promise.all(values.map(async (query) => {
    const { results } = await discovery.query(query);
    for (const hit of ranked(results).slice(0, 2)) void discovery.page(hit);
    return results;
  }));
  const lookupIndexed = async (hit) => {
    if (!hit || discovery.signal.aborted) return;
    indexedHits.set(hit.url, hit);
    const page = await discovery.page(hit);
    if (page && hit.video && videoDescribesEpisode(hit.video, page)) episodeRecordings.set(page.url, hit.video.url);
  };
  const transcriptSearch = async () => {
    const anchors = archiveAnchors(transcript);
    const speaker = mentionedSpeaker(post.text);
    const showsTask = searchTranscriptShows(anchors, discovery.signal).then((result) => (transcriptIndex = result));
    const byQuote = (async () => {
      const { shows } = await showsTask;
      const recent = await recentTranscriptEpisodes(shows.slice(0, 2), post, discovery.signal);
      await Promise.all(recent.map(lookupIndexed));
    })();
    const byVideo = (async () => {
      function recordLead(video) {
        const chapter = matchingChapter(transcript, speaker, video);
        if (!chapter) return null;
        const prior = chapterLead?.video.url === video.url ? chapterLead : null;
        if (prior) return prior;
        const lead = { video, chapter };
        if (!chapterLead || chapter.words > chapterLead.chapter.words) chapterLead = lead;
        return lead;
      }
      const queries = videoQueries(transcript, post, anchors);
      const [results, { shows }] = await Promise.all([
        Promise.all(queries.map((query) => searchVideos(query, discovery.signal))), showsTask
      ]);
      directVideoSearches = results.filter((result) => result.searched).length;
      for (const result of results) for (const hit of result.hits) {
        directVideos.set(hit.url, hit);
        recordLead(hit);
      }
      const seriesName = (value) => words(value).join(" ");
      const matchingShow = (channel) => shows.some(({ title }) =>
        (" " + seriesName(channel) + " ").includes(" " + seriesName(title) + " "));
      const videos = new Map();
      const addVideo = (hit) => { if (!videos.has(hit.url) && videos.size < 8) videos.set(hit.url, hit); };
      if (chapterLead) addVideo(chapterLead.video);
      const given = words(speaker || "")[0];
      // Include results where the person is in the title and diversify the
      // two search batches; a single provider's first ranks are not evidence.
      if (given) for (const result of results) {
        for (const hit of result.hits.filter(({ title }) => words(title).includes(given)).slice(0, 3)) addVideo(hit);
      }
      // Interleave with candidates from the independently found shows.
      for (const result of results) {
        for (const hit of result.hits.filter(({ channel }) => matchingShow(channel)).slice(0, 2)) {
          addVideo(hit);
        }
      }
      for (let i = 0; i < 3; i++) for (const result of results) {
        if (result.hits[i]) addVideo(result.hits[i]);
      }
      directVideoCandidates = videos.size;
      const meta = new Map();
      const inspect = (hit) => {
        if (!meta.has(hit.url)) meta.set(hit.url, readVideo(hit, discovery.signal));
        return meta.get(hit.url);
      };
      await Promise.all([...videos.values()].map(async (hit) => {
        const video = await inspect(hit);
        if (!video) return matchingShow(hit.channel) ? lookupIndexed(transcriptForVideo(hit)) : null;
        directVideoPages++;
        const lead = recordLead(video);
        const own = matchingShow(video.channel) || lead ? lookupIndexed(transcriptForVideo(video)) : null;
        const parents = video.linkedEpisodes.map(async (link) => {
          const full = await inspect(link);
          if (!full) return;
          const family = " " + seriesName(full.channel) + " ";
          if (!(" " + seriesName(video.channel) + " ").startsWith(family)) return;
          if (lead) lead.parent = full;
          await lookupIndexed(transcriptForVideo(full));
        });
        await Promise.all([own, ...parents]);
      }));
    })();
    await Promise.all([byQuote, byVideo]);
  };
  const publicRecords = async () => {
    const [opening, distinctive] = archiveAnchors(transcript);
    if (!opening && !distinctive) return;
    const wikiTask = searchWikisource(distinctive || opening, discovery.signal).then(async (reply) => {
      wiki = reply;
      await Promise.all(ranked(reply.hits).slice(0, 3).map(discovery.page));
    });
    const hansardTask = parliamentaryContext(post.text + " " + transcript) ?
      searchHansard(distinctive || opening, discovery.signal).then(async (reply) => {
        hansard = reply;
        debates = (await Promise.all(reply.hits.map((hit) => readHansard(hit, discovery.signal)))).flat();
      }) : null;
    await Promise.all([wikiTask, hansardTask]);
  };
  const recentCoverage = async () => {
    const topic = newsTopic(transcript, post);
    const speaker = mentionedSpeaker(post.text);
    if (!topic || !speaker) return;
    news = await searchNews(topic, discovery.signal);
    await Promise.all(news.hits.map(discovery.page));
    const fullName = " " + words(speaker).join(" ") + " ";
    for (const page of discovery.completed.values()) {
      if (page.quoteReview) continue;
      const hit = alignReportedQuotes(transcript, page.reporting, speaker);
      if (!hit || (reporting && reporting.hit.matched >= hit.matched)) continue;
      const event = page.reporting.events.find(({ attribution }) =>
        (" " + words(attribution).join(" ") + " ").includes(fullName))?.event;
      reporting = { page, hit, event };
    }
    if (!reporting?.event || discovery.signal.aborted) return;
    // The independently published quotations establish the report's
    // connection to the clip. Only then link an organizer-titled stream.
    const results = await Promise.all([
      searchVideos(speaker + " " + reporting.event, discovery.signal),
      searchVideos(speaker + " " + reporting.event + " keynote", discovery.signal)
    ]);
    videos = { searched: results.some((result) => result.searched),
      hits: [...new Map(results.flatMap(({ hits }) => hits).map((hit) => [hit.url, hit])).values()] };
    reporting.recording = eventRecording(reporting.event, speaker, [...videos.hits, ...directVideos.values()]);
  };
  let startAlternates;
  const full = async (alternates) => {
    const primary = await lookup(queries);
    const first = mix(primary, 14);
    await Promise.all(first.map(discovery.page));
    const match = best();
    if (match && matchState(match, wordCount) === "confirmed") return { match, mode: "full" };
    if (discovery.signal.aborted) return {};

    const expansion = expansionQueries(transcript, post);
    const seen = new Set(first.map(({ url }) => url));
    const more = lookup(expansion.web).then((groups) => Promise.all(mix(groups.map((hits) =>
      hits.filter(({ url }) => !seen.has(candidateUrl(url)))), 8).map(discovery.page)));
    const feeds = searchPodcasts(expansion.podcast, discovery.signal).then(async (reply) => {
      podcast = reply;
      await Promise.all(ranked(reply.hits).slice(0, 3).map(discovery.page));
    });
    const trail = followLinks([...discovery.completed.values()], queries[0], seen);
    const correction = findQuoteRefutation(transcript, post, discovery).then((result) => { refutation = result; });
    startAlternates();
    await Promise.all([more, feeds, ...trail.map(discovery.page), correction, alternates]);
    return { match: best(), mode: "expanded" };
  };

  let timer;
  let alternateTimer;
  try {
    // Let already primed results win first, but don't wait for an entire
    // web-search batch before starting independent providers.
    const alternates = new Promise((resolve) => {
      let started = false;
      startAlternates = () => {
        if (started) return;
        if (discovery.signal.aborted) return resolve();
        started = true;
        clearTimeout(alternateTimer);
        Promise.allSettled([recentCoverage(), transcriptSearch(), publicRecords()]).then(resolve);
      };
      alternateTimer = setTimeout(startAlternates, 650);
    });
    const expanded = full(alternates);
    const winner = await Promise.race([
      early.then((match) => match ? { match, mode: "strong-match" } : expanded),
      expanded,
      new Promise((resolve) => { timer = setTimeout(() => { timedOut = true; resolve({ match: best(), mode: "expanded" }); }, 16_000); })
    ]);
    const searchDiagnostics = diagnostics(winner.mode);
    if (winner.match && matchState(winner.match, wordCount) === "confirmed") return resultFor(winner.match, wordCount, searchDiagnostics);
    if (refutation) return { ...refutation, searchDiagnostics: { ...searchDiagnostics, searchMode: "quote-refutation",
      correctionPagesChecked: refutation.searchDiagnostics.pagesChecked } };
    if (reporting && (!winner.match || matchState(winner.match, wordCount) !== "transcript-match")) {
      if (reporting.event && !reporting.recording) {
        reporting.recording = eventRecording(reporting.event, mentionedSpeaker(post.text), [...directVideos.values()]);
      }
      return reportedResult(reporting, searchDiagnostics);
    }
    if (chapterLead && (!winner.match || matchState(winner.match, wordCount) === "lead")) {
      return chapterResult(chapterLead, searchDiagnostics);
    }
    if (winner.match) return resultFor(winner.match, wordCount, searchDiagnostics, episodeRecordings.get(winner.match.page.url));
    return noMatch(searchDiagnostics, [...discovery.replies.values()]);
  } finally { clearTimeout(timer); clearTimeout(alternateTimer); }
}

function chapterResult({ video, chapter, parent }, searchDiagnostics) {
  return {
    state: "video-lead", label: "Possible video source",
    url: atTime(video.url, chapter.time), linkLabel: "Open candidate chapter",
    sourceUrl: parent?.url, evidenceLabel: "Open uploader's full episode", title: video.title,
    reason: "A chapter title contains wording heard in the clip. This is a lead, not a match against the recording's transcript.",
    context: "Published chapter: " + chapter.title + " (" + clockLabel(chapter.time) + ")",
    searchDiagnostics: { ...searchDiagnostics, searchMode: "video-chapter-lead" }
  };
}

function reportedResult({ page, hit, event, recording }, searchDiagnostics) {
  return {
    state: "source-report", label: recording ? "Likely source recording" : "Matching quotes in coverage",
    url: recording?.url || page.url, linkLabel: recording ? "Open likely recording" : "Read matching quotes",
    sourceUrl: page.url, evidenceLabel: "Read matching quotes", title: page.title,
    reason: "A published report quotes " + hit.matched + " words heard in the clip." +
      (recording ? " The organizer's video listing matches the speaker and event; the recording timestamp was not verified." :
        " The full recording and timestamp were not verified."),
    context: event ? "Reported event: " + event : "", quote: hit.quote, matchedWords: hit.matched,
    searchDiagnostics: { ...searchDiagnostics, searchMode: "reported-quotes", matchedSourceKind: page.kind }
  };
}

function followLinks(pages, query, seen) {
  const hints = new Set(words(query).filter((word) => word.length > 3 && !["interview", "transcript"].includes(word)));
  const archive = pages.filter(isArchive).flatMap(({ related }) => related.slice(0, 2));
  const relevance = (hit) => new Set(words(hit.title + " " + new URL(hit.url).pathname).filter((word) => hints.has(word))).size;
  const related = ranked(pages.flatMap((page) => page.related)).sort((a, b) => relevance(b) - relevance(a));
  const follow = new Map();
  for (const hit of [...archive, ...related]) {
    const url = candidateUrl(hit.url);
    if (url && !seen.has(url) && !follow.has(url)) follow.set(url, { ...hit, url });
  }
  return [...follow.values()].slice(0, 6);
}

function noMatch(searchDiagnostics, replies) {
  const { webSearches, webSearchFailures, sourceFetchFailures, pagesChecked, podcastCatalogSearched,
    podcastLookupFailed, newsSearched, transcriptIndexSearched, directVideoSearches, searchTimedOut,
    hansardSearched, wikisourceSearched, hansardFailed, wikisourceFailed } = searchDiagnostics;
  const rateLimited = replies.some((reply) => reply.reason === "rate-limited");
  if (!webSearches && !podcastCatalogSearched && !newsSearched && !transcriptIndexSearched && !directVideoSearches &&
      !hansardSearched && !wikisourceSearched && !pagesChecked && !searchTimedOut) {
    const reason = rateLimited ?
      "Web search is rate-limiting requests and no alternate search was available. Try again shortly." :
      "The search services did not return usable results. Check your connection and try again.";
    return { state: "error", label: "Online search unavailable", reason, searchDiagnostics };
  }
  const unavailable = webSearchFailures || sourceFetchFailures || podcastLookupFailed || hansardFailed || wikisourceFailed;
  if (!pagesChecked && (unavailable || searchTimedOut)) {
    return { state: "error", label: "Sources could not be checked",
      reason: (rateLimited ? "Web search was rate-limited, and the alternate searches did not yield a readable source." :
        "The lookup could not open any usable sources. Some sites may be unavailable, require access confirmation, or use unsupported formats.") +
        " Try again later.",
      searchDiagnostics };
  }
  const coverage = searchTimedOut ? " The lookup reached its time limit; some sources were not checked." :
    rateLimited ? " Web search was rate-limited; alternate sources did not establish a match." :
    unavailable ? " Some searches or source pages were unavailable." : "";
  const reason = pagesChecked
    ? "No sufficiently long passage matched the recognized speech in " + pagesChecked + " checked source" + (pagesChecked === 1 ? "." : "s.")
    : "The public search did not return a readable transcript or source to compare with the clip.";
  return { state: "unknown", label: "No matching source", reason: reason + coverage, searchDiagnostics };
}

function resultFor(match, wordCount, searchDiagnostics, episodeRecording) {
  const { page, hit } = match;
  const timed = hasTime(match);
  const original = timed && page.original;
  const state = matchState(match, wordCount);
  const labels = { confirmed: "Wording verified", "transcript-match": "Transcript match", partial: "Partial match", lead: "Possible source" };
  const time = timed ? clockLabel(hit.time) : "";
  const wording = hit.matched + " of " + wordCount + " recognized words match this source.";
  const transcriptUrl = timed && page.transcriptAnchor ? page.url + "#" + page.transcriptAnchor + hit.time : page.url;
  return {
    state, label: labels[state],
    url: original ? (page.canSeek ? atTime(original, hit.time) : original) : transcriptUrl,
    linkLabel: original ? (page.canSeek ? "Original at " + time : "Open original recording (match at " + time + ")") :
      timed ? "Open transcript (match at " + time + ")" : state === "transcript-match" ? "Open matching source" : "Open source",
    reason: state === "confirmed" ? "Multiple passages match a timestamped transcript linked to the source recording. " +
      "This does not prove that the audio or video is unaltered." :
      state === "transcript-match" ? wording + (timed ?
        " The timestamp is from the transcript only; the recording was not verified." :
        " No matching timestamp in the recording was verified.") :
        timed ? (state === "partial" ? "Only part of the clip matched the timestamped transcript." :
          "The wording matches a timestamped transcript, but it does not link to the original recording.") :
          wording + " No matching timestamp in the recording was verified.",
    title: page.title,
    context: hit.context ? "Earlier in the source: " + hit.context.slice(-290) : "",
    quote: hit.quote.slice(0, 155),
    matchedWords: hit.matched,
    sourceUrl: episodeRecording || (original ? page.url : transcriptUrl),
    evidenceLabel: episodeRecording ? "Open full recording" : undefined,
    sourceTime: hit.time,
    searchDiagnostics: { ...searchDiagnostics, matchedSourceKind: page.kind }
  };
}
