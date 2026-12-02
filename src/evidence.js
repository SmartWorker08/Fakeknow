// Deterministic evidence matching. Search snippets and repeated short phrases are
// not evidence. The timecode comes from the source, not the clip or the model.
export const words = (value) => value.normalize("NFKD").toLowerCase()
  .replace(/\p{M}|['’]/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
const COMMON = new Set("the a an are is of and it its this that there you we our your to from in on can be have has had i just like with was what how not im so die der das ein eine und oder ist sind im in am es zu von war auf ich wir mit fur nicht sich could might would guess something somewhere certainly sometimes does doesnt supposed suppose say said very really think seem make know".split(" "));
const SIZE = 5;
const phraseAt = (tokens, at, size = SIZE) => tokens.slice(at, at + size).join(" ");
const distinct = (phrase) => new Set(phrase.filter((word) => word.length > 2 && !COMMON.has(word))).size;
const namedSpeaker = (text) => /^\s*((?:[\p{Lu}][\p{L}.-]+[ ]){1,4}[\p{Lu}][\p{L}.-]+)\s*:/u.exec(text)?.[1];
const roleSpeaker = (text) => /\b(?:CEO|[Ff]ounder|[Pp]resident|[Hh]ost|[Mm]inister)\s+([\p{Lu}][\p{Ll}\p{M}’'.-]+(?:\s+[\p{Lu}][\p{Ll}\p{M}’'.-]+){1,2})/u.exec(text)?.[1];
const attributedSpeaker = (text) => /^\s*["“]?([\p{Lu}][\p{Ll}\p{M}’'.-]+(?:\s+[\p{Lu}][\p{Ll}\p{M}’'.-]+){1,3})\s+(?:says|said|explains|reveals|announces|tells|talks|asks|argues|discusses)\b/u.exec(text)?.[1];
export const mentionedSpeaker = (text) => namedSpeaker(text) || roleSpeaker(text) || attributedSpeaker(text);

export function searchQueries(text, post) {
  const spoken = words(text);
  const author = post.author.replace(/[^\p{L}\p{N} .-]/gu, " ").trim().slice(0, 55);
  const person = mentionedSpeaker(post.text);
  const terms = new Map();
  const context = words(post.text);
  const ignored = new Set(words(person || author));
  for (const word of context.length >= 10 ? context.slice(0, 95) : context.concat(spoken.slice(0, 140))) {
    if (!COMMON.has(word) && word.length > 2 && !ignored.has(word)) terms.set(word, (terms.get(word) ?? 0) + 1);
  }
  const hint = [...terms].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([term]) => term);
  const candidates = [];
  let at = 0;
  for (const sentence of text.split(/[.!?;]\s*/)) {
    const sentenceWords = words(sentence);
    for (let i = 0; i + 7 <= sentenceWords.length; i++) {
      const slice = sentenceWords.slice(i, i + 7);
      if (new Set(slice).size < 6) continue;
      candidates.push({ i: at + i, query: slice.join(" "), rank: distinct(slice) + slice.join("").length / 70 });
    }
    at += sentenceWords.length;
  }
  candidates.sort((a, b) => b.rank - a.rank);
  const first = candidates[0];
  const second = candidates.find((candidate) => first && Math.abs(first.i - candidate.i) >= 13);
  return [...new Set([
    [person || (!hint.length ? author : ""), ...hint, "interview transcript"].filter(Boolean).join(" "),
    first && ['"' + first.query + '"', person, "interview"].filter(Boolean).join(" "),
    second && ['"' + second.query + '"', person, "interview"].filter(Boolean).join(" "),
  ].filter(Boolean))];
}

// Short, separate speech windows for an independent transcript index. Use
// the opening as well as a more distinctive later phrase; ASR can miss one.
export function archiveAnchors(transcript) {
  const clauses = transcript.split(/[.!?;]\s*/).flatMap((clause) => {
    const tokens = words(clause.replace(/^\s*(?:i think|you know|i mean|well)\b[\s,]*/i, ""));
    return tokens.length >= 5 ? [tokens] : [];
  });
  const first = clauses.find((tokens) => distinct(tokens.slice(0, 5)) >= 2)?.slice(0, 5).join(" ");
  const later = clauses.slice(1).flatMap((tokens) => tokens.slice(0, -4).map((_, i) => tokens.slice(i, i + 5)))
    .map((tokens) => ({ phrase: tokens.join(" "), rank: distinct(tokens) + tokens.join("").length / 45 }))
    .sort((a, b) => b.rank - a.rank)[0]?.phrase;
  return [...new Set([first, later].filter(Boolean))];
}

export function videoQueries(transcript, post, anchors) {
  const person = mentionedSpeaker(post.text);
  const context = new Set(words(post.text.split(/\r?\n/, 1)[0]));
  const excluded = new Set(words(person || ""));
  const content = (word) => word?.length > 3 && !COMMON.has(word) && !excluded.has(word) &&
    !/^(?:said|says|think|right|going|gonna|things?|people|really|about|their|because|years?)$/.test(word);
  const spoken = words(transcript).slice(0, 90);
  const pairs = spoken.slice(0, -1).map((word, i) => [word, spoken[i + 1]])
    .filter((pair) => pair.every(content) && pair.some((word) => context.has(word)));
  const host = /\b([\p{Lu}][\p{Ll}\p{M}’'-]{2,20})\s+and\s+(?:you|I)\b/u.exec(transcript)?.[1];
  const topic = pairs[0]?.join(" ") || spoken.filter((word) => content(word) && context.has(word)).slice(0, 3).join(" ");
  const format = /\b(?:host|podcast|episode|show)\b/i.test(transcript) ? "podcast" : "";
  return [...new Set([
    (topic || person) && [person, topic, host, format].filter(Boolean).join(" "),
    anchors[0] && [person, '"' + anchors[0] + '"'].filter(Boolean).join(" ")
  ].filter(Boolean))];
}

// Chapter titles are navigation metadata, not transcript evidence. Only
// offer them as leads when enough of the literal wording is in the audio.
export function matchingChapter(transcript, speaker, video) {
  const spoken = " " + words(transcript).join(" ") + " ";
  const givenName = words(speaker || "")[0];
  const named = givenName && words(video.title).includes(givenName);
  let best;
  for (const chapter of video.chapters) {
    const tokens = words(chapter.title);
    if (tokens.length < (named ? 5 : 8) || distinct(tokens) < 3 || !spoken.includes(" " + tokens.join(" ") + " ")) continue;
    if (!best || tokens.length > best.words) best = { ...chapter, words: tokens.length };
  }
  return best;
}

// An archive index is a useful independent route when an unusual quote is
// not indexed by the search provider. Never assume that index is the source.
export function archiveQuery(post) {
  const person = mentionedSpeaker(post.text);
  return person ? person + " interview transcript archive" : null;
}

// Query independent routes only if the fast lookup does not confirm the
// wording. A bare quote can find briefs or speeches that are not interviews.
export function expansionQueries(text, post) {
  const [context, quote] = searchQueries(text, post);
  const phrase = /^"[^"]+"/u.exec(quote || "")?.[0];
  const person = mentionedSpeaker(post.text);
  const ignored = new Set(words(person || post.author));
  const topic = [...new Set(words(post.text).filter((word) =>
    word.length > 2 && !COMMON.has(word) && !ignored.has(word) && !/^\d+$/.test(word)))].slice(0, 6);
  const hints = [person, ...topic].filter(Boolean).join(" ");
  const podcast = topic.length >= 2 ? topic.slice(0, 5).join(" ") :
    (person && phrase ? person + " " + words(phrase).filter((word) => !COMMON.has(word)).slice(0, 3).join(" ") : null);
  return {
    web: [...new Set([phrase, (hints || context.replace(/ interview transcript$/, "")) +
      " official speech press conference public hearing podcast transcript"].filter(Boolean))],
    podcast
  };
}

// Make a topic query, not an interview query. Downweight commentary before
// the action clause (e.g. what the speaker was wearing).
export function newsTopic(transcript, post) {
  const person = mentionedSpeaker(post.text);
  const context = words(post.text);
  const speaker = new Set(words(person || ""));
  const spoken = new Set(words(transcript));
  const noise = /^(?:announces?|announced|unveils?|reveals?|explains?|discusses?|said|says|talks?|coming|launch(?:es)?|ceo|founder|while|wearing|about|that|their|they|who|will|new)$/;
  const useful = (word) => word.length > 3 && !COMMON.has(word) && !noise.test(word) && !speaker.has(word);
  const action = /\b(?:announces?|announced|unveils?|reveals?|explains?|discusses?|says)\b\s*/i.exec(post.text);
  const focus = action ? words(post.text.slice(action.index + action[0].length)).filter(useful) : [];
  const shared = context.filter((word) => useful(word) && spoken.has(word));
  const terms = [...new Set([...shared, ...focus, ...context.filter(useful)])].slice(0, focus.length && shared.length ? 3 : 5);
  return terms.length >= 2 ? [person, ...terms].filter(Boolean).join(" ").slice(0, 130) : null;
}

// Two independently bounded direct quotations from a publisher must both
// appear verbatim, nearby and in order, in the locally recognized speech.
// This does not claim that the rest of the report is a transcript.
export function alignReportedQuotes(transcript, report, speaker) {
  if (!report || !speaker) return null;
  const query = words(transcript);
  const speakerName = words(speaker);
  const surname = speakerName.at(-1);
  if (speakerName.length < 2) return null;
  for (const paragraph of report.paragraphs) {
    if (!words(paragraph.attribution).includes(surname)) continue;
    const matches = [];
    for (const quote of paragraph.quotes) {
      const tokens = words(quote);
      if (tokens.length < 3 || tokens.length > 30 || distinct(tokens) < 1) continue;
      for (let at = 0; at <= query.length - tokens.length; at++) {
        if (tokens.every((word, i) => query[at + i] === word)) {
          matches.push({ quote, tokens, at });
          break;
        }
      }
    }
    for (const [i, first] of matches.entries()) {
      for (const next of matches.slice(i + 1)) {
        const end = first.at + first.tokens.length;
        const count = first.tokens.length + next.tokens.length;
        if (next.at < end || next.at - end > 36 || count < 9 || Math.max(first.tokens.length, next.tokens.length) < 6 ||
            distinct(first.tokens.concat(next.tokens)) < 2) continue;
        return { matched: count, quote: '“' + first.quote + '” … “' + next.quote + '”' };
      }
    }
  }
  return null;
}

export function align(text, blocks) {
  const query = words(text);
  if (query.length < 12 || !blocks.length) return null;
  const source = [];
  const owner = [];
  for (const [i, block] of blocks.entries()) {
    for (const word of words(block.text)) {
      source.push(word);
      owner.push(i);
    }
  }
  const queries = new Map();
  for (let q = 0; q <= query.length - SIZE; q++) {
    if (distinct(query.slice(q, q + SIZE)) < 2) continue;
    const phrase = phraseAt(query, q);
    const hits = queries.get(phrase) || [];
    if (hits.length < 4) hits.push(q);
    queries.set(phrase, hits);
  }
  const hits = [];
  for (let i = 0; i <= source.length - SIZE; i++) {
    const positions = queries.get(phraseAt(source, i));
    if (positions) for (const q of positions) hits.push({ q, i });
    if (hits.length > 1800) return null;
  }
  let best;
  for (let start = 0; start < hits.length; start++) {
    const first = hits[start];
    const covered = new Set();
    let tail = first;
    for (let j = start; j < hits.length; j++) {
      const hit = hits[j];
      if (hit.i - first.i > Math.min(query.length + 36, 380)) break;
      if (hit.q < tail.q || Math.abs((hit.i - first.i) - (hit.q - first.q)) > 28) continue;
      for (let k = hit.q; k < hit.q + SIZE; k++) covered.add(k);
      tail = hit;
    }
    if (covered.size >= 12 && (!best || covered.size > best.matched)) {
      const block = owner[first.i];
      const last = owner[Math.min(source.length - 1, tail.i + SIZE - 1)];
      const quoteEnd = blocks[block].text.length > 55 ? block + 1 : Math.min(last + 1, block + 25);
      best = { matched: covered.size, time: blocks[block].time,
        quote: blocks.slice(block, quoteEnd).map(({ text }) => text).join(" "),
        context: blocks.slice(Math.max(0, block - (quoteEnd > block + 1 ? 12 : 2)), block).map(({ text }) => text).join(" ") };
    }
  }
  return best;
}

export function atTime(url, time) {
  const link = new URL(url);
  if (!Number.isFinite(time)) return link.href;
  if (["www.youtube.com", "youtube.com", "youtu.be"].includes(link.hostname)) {
    link.searchParams.set("t", Math.floor(time) + "s");
  } else {
    link.hash = "t=" + Math.floor(time);
  }
  return link.href;
}
