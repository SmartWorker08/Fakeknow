import { createPreparation } from "./preparation.js";

// X adapter. Background preparation is disabled unless the user opts in.
const preparation = createPreparation();
const rows = new Set();
const jobs = new Map();
const actions = new WeakMap();
const keepPaused = new Set();
const mounts = new WeakMap();
const postCards = new WeakMap();
const playlists = new Map();
const badges = {
  confirmed: { tone: "verified", text: "Verified" },
  "transcript-match": { tone: "match", text: "Transcript Match" },
  "source-report": { tone: "match", text: "Source Found" },
  "video-lead": { tone: "inconclusive", text: "Video Candidate" },
  refuted: { tone: "fake", text: "Fake" },
  error: { tone: "error", text: "Error" }
};
const mediaId = (url) => /\/(?:amplify_video(?:_thumb)?|ext_tw_video(?:_thumb)?|tweet_video_thumb)\/(\d+)\//.exec(url)?.[1];
const playlist = /^https:\/\/video\.twimg\.com\/(?:amplify_video|ext_tw_video)\/\d+\/pl\/(?:mp4a\/(64000|128000)\/)?[^/?]+\.m3u8(?:\?|$)/;
const remember = (entry) => {
  const match = playlist.exec(entry.name);
  if (!match) return;
  const id = mediaId(entry.name);
  if (!playlists.has(id) && playlists.size >= 256) playlists.delete(playlists.keys().next().value);
  const variants = playlists.get(id) || {};
  variants[match[1] || "master"] = entry.name;
  playlists.set(id, variants);
};
const resources = new PerformanceObserver((batch) => batch.getEntries().forEach(remember));
resources.observe({ type: "resource", buffered: true });

document.addEventListener("click", (event) => {
  const action = event.composedPath().map((node) => actions.get(node)).find(Boolean);
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  void action();
}, true);

function mediaKey(video, post) {
  return post.id + ":" + (mediaId(video.poster || "") || video.currentSrc || "single");
}

document.addEventListener("play", (event) => {
  if (!(event.target instanceof HTMLVideoElement) || !keepPaused.size) return;
  for (const card of rows) {
    if (card.video === event.target && keepPaused.has(card.key)) {
      event.target.pause();
      return;
    }
  }
  const post = postFor(event.target);
  if (post && keepPaused.has(mediaKey(event.target, post))) event.target.pause();
}, true);

function releaseOnPlayerInput(event) {
  const path = event.composedPath();
  for (const card of rows) if (path.includes(card.anchor)) keepPaused.delete(card.key);
}
document.addEventListener("pointerdown", releaseOnPlayerInput, true);
document.addEventListener("keydown", (event) => {
  if (event.key === " " || event.key === "Enter") releaseOnPlayerInput(event);
}, true);

function findSource(video) {
  const src = video.currentSrc || video.src;
  if (/^https:\/\/video\.twimg\.com\/.+\.(mp4|m3u8)(?:\?|$)/.test(src)) return src;
  const id = mediaId(video.poster || "");
  if (!id) return null;
  resources.takeRecords().forEach(remember);
  const variants = playlists.get(id);
  return variants?.[64000] || variants?.[128000] || variants?.master || null;
}

function postFor(video) {
  const article = video.closest("article");
  if (!article) return null;
  const links = [...article.querySelectorAll("a[href*='/status/']")];
  const handle = article.querySelector('[data-post-avatar] img[alt^="@"]')?.alt.slice(1).toLowerCase();
  // X may place a link to the shared video's uploader before the outer
  // post's own link. Bind the attribution to the displayed post on detail pages.
  const opened = article === document.querySelector("article") && /^\/[\w]+\/status\/\d+\/?$/i.test(location.pathname) &&
    links.find((a) => a.origin === location.origin && a.pathname.replace(/\/$/, "").toLowerCase() ===
      location.pathname.replace(/\/$/, "").toLowerCase());
  const permalink = opened || links.find((a) => handle && a.pathname.toLowerCase().startsWith("/" + handle + "/status/") && /\/status\/\d+$/.test(a.pathname)) ||
    article.querySelector("time")?.closest("a[href*='/status/']") ||
    links.find((a) => /\/status\/\d+$/.test(a.pathname));
  const id = permalink?.pathname.match(/\/status\/(\d+)/)?.[1];
  if (!id) return null;
  return {
    id,
    text: article.querySelector('[data-testid="tweetText"], div[lang][dir]')?.innerText.trim().slice(0, 360) || "",
    author: article.querySelector('[data-testid="User-Name"] a, a div[dir]')?.innerText.trim().slice(0, 80) || "",
  };
}

function makeCard() {
  const host = document.createElement("div");
  host.dataset.fakeknow = "";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host{display:block;position:relative;z-index:1;color:inherit;font:inherit}
    [hidden]{display:none!important}
    .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:7px 0 3px;font:13px system-ui}
    button{font:600 12px system-ui;color:inherit;background:transparent;border:1px solid #71808e;border-radius:20px;padding:4px 10px;cursor:pointer}
    button:disabled{opacity:.55;cursor:progress}button:focus-visible,a:focus-visible{outline:2px solid #1d9bf0;outline-offset:3px}
    .check{color:#fff;background:#1d5fbc;border-color:#1d5fbc}
    .badge{color:#334155;background:#edf2f7;border-color:#94a3b8}
    .badge[data-tone="verified"]{color:#14532d;background:#dcfce7;border-color:#7bb391}
    .badge[data-tone="match"]{color:#1e3a8a;background:#dbeafe;border-color:#7aa6de}
    .badge[data-tone="fake"]{color:#991b1b;background:#fee2e2;border-color:#d58e8e}
    .evidence{margin:7px 0;font:13px system-ui}
    .evidence p{margin:5px 0;white-space:pre-wrap}
    .links{display:flex;gap:8px 14px;flex-wrap:wrap}
    a{color:#1d9bf0;text-decoration:underline;text-underline-offset:2px}
    .ready{opacity:.72}
    .announcement{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  </style>
  <div class="row">
    <button class="check" type="button" aria-label="Check video with Fakeknow">Check</button>
    <span class="ready" hidden>Ready to check</span>
    <span class="progress" hidden></span>
    <button class="badge" type="button" data-result aria-controls="evidence" aria-expanded="false" hidden></button>
  </div>
  <span class="announcement" role="status" aria-live="polite"></span>
  <div class="evidence" id="evidence" hidden>
    <strong></strong><p></p>
    <div class="links">
      <a class="source" hidden target="_blank" rel="noopener noreferrer"></a>
      <a class="transcript" hidden target="_blank" rel="noopener noreferrer">Open transcript evidence</a>
    </div>
  </div>`;
  const card = { host, button: root.querySelector(".check"), badge: root.querySelector(".badge"),
    progress: root.querySelector(".progress"), status: root.querySelector(".announcement"),
    ready: root.querySelector(".ready"), link: root.querySelector(".source"), details: root.querySelector(".evidence"),
    label: root.querySelector("strong"), note: root.querySelector("p"), evidence: root.querySelector(".transcript") };
  actions.set(card.badge, () => {
    card.details.hidden = !card.details.hidden;
    card.badge.setAttribute("aria-expanded", String(!card.details.hidden));
  });
  return card;
}

function render(card, state) {
  card.ready.hidden = true;
  delete card.ready.dataset.preparation;
  card.button.disabled = !!state.busy;
  card.progress.hidden = !state.busy;
  card.progress.textContent = state.busy ? state.label : "";
  card.status.textContent = state.label;
  card.details.hidden = true;
  card.badge.setAttribute("aria-expanded", "false");
  card.badge.hidden = !state.state;
  const { tone, text } = badges[state.state] ?? { tone: "inconclusive", text: "Inconclusive" };
  card.badge.textContent = state.state ? text : "";
  card.badge.title = state.state ? state.label + " — open details" : "";
  card.badge.dataset.tone = tone;
  card.badge.dataset.state = state.state || "";
  card.badge.dataset.delivery = state.metrics?.delivery || "";
  if (state.metrics) card.badge.dataset.metrics = JSON.stringify(state.metrics);
  else delete card.badge.dataset.metrics;
  card.link.hidden = !state.url;
  if (state.url) {
    card.link.href = state.url;
    card.link.textContent = state.linkLabel || "Open source";
  } else card.link.removeAttribute("href");
  card.label.textContent = state.state ? state.label : "";
  const showEvidence = state.sourceUrl && state.sourceUrl !== state.url;
  card.evidence.hidden = !showEvidence;
  card.evidence.textContent = state.evidenceLabel || "Open transcript evidence";
  if (showEvidence) card.evidence.href = state.sourceUrl;
  else card.evidence.removeAttribute("href");
  const quoteLabel = state.state === "refuted" ? "Disputed wording: " : "Matched passage: ";
  card.note.textContent = [state.reason, state.title, state.context, state.quote ? quoteLabel + state.quote : ""].filter(Boolean).join("\n\n");
}

function update(key, id, result, clickedAt) {
  const previous = jobs.get(key);
  const started = clickedAt ?? (previous?.id === id ? previous.started : undefined);
  if (!result.busy && started !== undefined) {
    result = { ...result, metrics: { ...result.metrics, uiClickToResultMs: Math.round(performance.now() - started) } };
  }
  if (!result.busy) keepPaused.delete(key);
  if (!jobs.has(key) && jobs.size >= 64) jobs.delete(jobs.keys().next().value);
  jobs.set(key, { id, result, started });
  for (const card of rows) if (card.key === key && card.host.isConnected) render(card, result);
}

function unmount(row) {
  row.host.remove();
  rows.delete(row);
  mounts.delete(row.anchor);
  postCards.get(row.article)?.delete(row.key);
  preparation.forget(row);
}

function playerAnchor(video, article) {
  const control = video.closest("[data-press-control]");
  const candidate = video.closest('[data-testid="videoComponent"]') ||
    control?.parentElement.closest('[style*="aspect-ratio"]') ||
    video.closest('[data-testid="videoPlayer"]') || control || video.parentElement;
  return candidate !== article && article.contains(candidate) ? candidate : video;
}

function keepCardBelowVideo(card, article) {
  if (article.lastElementChild === card.host) return;
  const video = card.video.getBoundingClientRect();
  if (video.width <= 0 || video.height <= 0) return;
  const row = card.host.getBoundingClientRect();
  if (!row.width || !row.height || row.top < video.bottom - 1) article.append(card.host);
}

function placeCard(card, article) {
  let boundary = card.anchor;
  // Some X layouts wrap the player in positioned or clipped layers.
  // Keep the card outside those layers without observing the whole post.
  for (let parent = boundary.parentElement; parent && parent !== article; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.position === "absolute" || style.position === "fixed" ||
        style.overflowX !== "visible" || style.overflowY !== "visible" || style.clipPath !== "none" ||
        /\b(?:paint|strict|content)\b/.test(style.contain)) boundary = parent;
  }
  boundary.after(card.host);
  keepCardBelowVideo(card, article);
}

function scan() {
  const seen = new Set();
  const players = new Set();
  for (const video of document.querySelectorAll("article video")) {
    const post = postFor(video);
    if (!post) continue;
    const key = mediaKey(video, post);
    const article = video.closest("article");
    const anchor = playerAnchor(video, article);
    if (players.has(anchor)) continue;
    players.add(anchor);
    let cards = postCards.get(article);
    if (!cards) postCards.set(article, cards = new Map());
    const prior = cards.get(key);
    const old = mounts.get(anchor);
    if (old && old !== prior) unmount(old);
    if (prior) {
      if (seen.has(prior)) continue;
      // Reuse the control even if X replaces the player wrapper for this media.
      // If the control is still connected, do not move it during hydration.
      const moved = prior.anchor !== anchor;
      if (moved) {
        preparation.forget(prior);
        mounts.delete(prior.anchor);
        prior.anchor = anchor;
        mounts.set(anchor, prior);
      }
      prior.video = video;
      prior.post = post;
      if (!article.contains(prior.host)) placeCard(prior, article);
      else keepCardBelowVideo(prior, article);
      if (moved) preparation.watch(prior);
      seen.add(prior);
      continue;
    }
    const card = makeCard();
    card.key = key;
    card.article = article;
    card.video = video;
    card.post = post;
    card.anchor = anchor;
    placeCard(card, article);
    card.request = (type, id) => chrome.runtime.sendMessage({
      type, id, key, post: card.post, source: findSource(card.video), media: mediaId(card.video.poster || "")
    });
    mounts.set(anchor, card);
    cards.set(key, card);
    rows.add(card);
    seen.add(card);
    preparation.watch(card);
    if (jobs.has(key)) render(card, jobs.get(key).result);
    actions.set(card.button, async () => {
      if (jobs.get(key)?.result.busy) return;
      const clickedAt = performance.now();
      const id = crypto.randomUUID();
      keepPaused.add(key);
      card.video.pause();
      update(key, id, { busy: true, label: "Starting check…" }, clickedAt);
      try {
        const reply = await card.request("analyze", id);
        if (!reply?.ok) throw Error(reply?.error || "The check could not start.");
      } catch (error) {
        if (jobs.get(key)?.id === id) update(key, id, { label: "Check failed", state: "error", reason: error.message });
      }
    });
  }
  for (const row of rows) if (!seen.has(row)) unmount(row);
}

let scheduled = false;
new MutationObserver(() => {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; scan(); });
}).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["poster", "src"] });
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.type === "observed-media") {
    findObservedMedia(message.key).then(reply, () => reply(null));
    return true;
  }
  if (message.type !== "status") return;
  if (message.preparation) return preparation.receive(message);
  if (jobs.get(message.key)?.id === message.id) update(message.key, message.id, message.result);
});

async function findObservedMedia(key) {
  for (let attempt = 0; attempt < 12; attempt++) {
    for (const row of rows) {
      if (row.key !== key || !row.video.isConnected) continue;
      const url = findSource(row.video);
      if (url) return url;
    }
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
  return null;
}
scan();
