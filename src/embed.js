import { selectPublicMedia } from "./public-media.js";

const EMBED_ORIGIN = "https://platform.twitter.com";
const SYNDICATION_ORIGIN = "https://cdn.syndication.twimg.com";
const pending = new Map();
const validId = (id) => typeof id === "string" && /^\d{1,22}$/.test(id);
let receivedListener = false;

function receive(message, sender) {
  if (message?.type !== "embed-resource" || message.to !== "offscreen" || sender.tab) return;
  const request = pending.get(message.nonce);
  if (!request) return;
  try {
    const frame = new URL(sender.url);
    const url = new URL(message.url);
    if (frame.origin === EMBED_ORIGIN && frame.pathname === "/embed/Tweet.html" &&
        frame.searchParams.get("id") === request.post && frame.hash === request.hash &&
        url.origin === SYNDICATION_ORIGIN && url.pathname === "/tweet-result" &&
        url.searchParams.get("id") === request.post && !url.username && !url.password) {
      request.finish({ url: url.href, mediaUrl: message.mediaUrl });
    }
  } catch { /* malformed response */ }
}

function publicRequest(post, media, signal) {
  if (!receivedListener) {
    chrome.runtime.onMessage.addListener(receive);
    receivedListener = true;
  }
  const nonce = crypto.randomUUID();
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.credentialless = true;
  iframe.referrerPolicy = "no-referrer";
  iframe.allow = "autoplay 'none'; fullscreen 'none'";
  const hash = "#fakeknow-" + nonce + (media ? "/" + media : "");
  iframe.src = EMBED_ORIGIN + "/embed/Tweet.html?id=" + post + "&dnt=true" + hash;
  return new Promise((resolve) => {
    const abort = () => finish(null);
    function finish(entry) {
      signal.removeEventListener("abort", abort);
      pending.delete(nonce);
      iframe.remove();
      resolve(entry);
    }
    if (signal.aborted) { finish(null); return; }
    pending.set(nonce, { post, hash, finish });
    signal.addEventListener("abort", abort, { once: true });
    document.body.append(iframe);
  });
}

export async function resolveEmbed(post, media, cancel) {
  if (!validId(post) || (media && !validId(media))) return null;
  const timeout = AbortSignal.timeout(6000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  try {
    const entry = await publicRequest(post, media, signal);
    if (!entry) return null;
    if (entry.mediaUrl !== undefined) return entry.mediaUrl;
    const response = await fetch(entry.url, { credentials: "omit", redirect: "error", signal });
    if (!response.ok) return null;
    return selectPublicMedia(await response.json(), post, media);
  } catch { return null; }
}
