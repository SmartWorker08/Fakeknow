// Source documents are fetched without cookies, never executed, and never
// followed through redirects (including login, consent, and challenge gates).
export function sourceUrl(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) return null;
  try {
    const url = new URL(value, base);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password || !/^[a-z0-9.-]+\.[a-z][a-z]+$/i.test(host)) return null;
    if (/(^|\.)(local|localhost|test|internal|onion|x\.com|twitter\.com|duckduckgo\.com|facebook\.com|instagram\.com|tiktok\.com)$/.test(host)) return null;
    if (/^(?:consent|accounts|login)\./i.test(host)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

export async function fetchSourceText(url, { signal, types, maxBytes = 5_000_000, headers } = {}) {
  const timeout = AbortSignal.timeout(4500);
  const res = await fetch(url, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers
  });
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!res.ok || !res.body || Number(res.headers.get("content-length")) > maxBytes || (types && !types.test(type))) {
    void res.body?.cancel().catch(() => {});
    throw Object.assign(Error("Source response was unavailable or unsupported."), { status: res.status });
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), type };
      bytes += value.byteLength;
      if (bytes > maxBytes) throw Error("Source document exceeds the read limit.");
      text += decoder.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => {}); }
}

// Keep untrusted HTML off the extension document and never mount its nodes.
let sourceDocument;
export function parsePage(html) {
  sourceDocument ??= document.implementation.createHTMLDocument("");
  const template = sourceDocument.createElement("template");
  template.innerHTML = html;
  return template.content;
}

export function isAccessGate(page) {
  const title = page.querySelector("title")?.textContent.trim() || "";
  return !!page.querySelector("#challenge-form, #cf-challenge-running, #captcha-form") ||
    /^(?:just a moment\b|access denied\b|verify you are (?:a )?human\b|before you continue\b|sign in to continue\b)/i.test(title);
}
