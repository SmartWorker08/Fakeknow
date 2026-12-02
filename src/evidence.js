// Deterministic evidence matching. Search snippets and repeated short phrases are
// not evidence. The timecode comes from the source, not the clip or the model.
export const words = (value) => value.normalize("NFKD").toLowerCase()
  .replace(/\p{M}|['’]/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
const COMMON = new Set("the a an are is of and it its this that there you we our your to from in on can be have has had i just like with was what how not im so die der das ein eine und oder ist sind im in am es zu von war auf ich wir mit fur nicht sich could might would guess something somewhere certainly sometimes does doesnt supposed suppose say said very really think seem make know".split(" "));
const SIZE = 5;
const phraseAt = (tokens, at, size = SIZE) => tokens.slice(at, at + size).join(" ");
const distinct = (phrase) => new Set(phrase.filter((word) => word.length > 2 && !COMMON.has(word))).size;
const namedSpeaker = (text) => /^\s*((?:[\p{Lu}][\p{L}.-]+[ ]){1,4}[\p{Lu}][\p{L}.-]+)\s*:/u.exec(text)?.[1];

export function searchQueries(text, post) {
  const spoken = words(text);
  const author = post.author.replace(/[^\p{L}\p{N} .-]/gu, " ").trim().slice(0, 55);
  const person = namedSpeaker(post.text);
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
    [person || author, ...hint, "interview transcript"].filter(Boolean).join(" "),
    first && ['"' + first.query + '"', person, "interview"].filter(Boolean).join(" "),
    second && ['"' + second.query + '"', person, "interview"].filter(Boolean).join(" "),
  ].filter(Boolean))];
}

// An archive index is a useful independent route when an unusual quote is
// not indexed by the search provider. Never assume that index is the source.
export function archiveQuery(post) {
  const person = namedSpeaker(post.text);
  return person ? person + " interview transcript archive" : null;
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
      best = { matched: covered.size, time: blocks[block].time, quote: blocks[block].text,
        context: blocks.slice(Math.max(0, block - 2), block).map(({ text }) => text).join(" ") };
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
