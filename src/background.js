import { searchWeb } from "./search-provider.js";

// Route jobs between the active X viewer and the offscreen worker.
const X_ORIGINS = new Set(["https://x.com", "https://twitter.com"]);
const offscreenUrl = chrome.runtime.getURL("offscreen.html");
const NATIVE_HOST = "org.fakeknow.asr";
const validPcm = (value) => typeof value === "string" && value.length > 0 && value.length <= 5_200_000;
let creating;

async function openWorker() {
  const present = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl] });
  if (present.length) return;
  creating ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["DOM_PARSER", "IFRAME_SCRIPTING"],
    justification: "Resolve public X embeds, decode audio, and read transcripts without opening a tab or window."
  }).finally(() => { creating = null; });
  await creating;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to && message.to !== "background") return;
  if (["analyze", "prepare"].includes(message.type) && sender.tab && X_ORIGINS.has(sender.origin)) {
    routeJob(message, sender.tab).then(reply, (error) => reply({ ok: false, error: error.message }));
    return true;
  }
  if (sender.url !== offscreenUrl) return;
  if (message.type === "progress") {
    chrome.tabs.sendMessage(message.tabId, { ...message, type: "status" }).catch(() => {});
  }
  if (message.type === "search") {
    searchWeb(message.query).then(reply, () => reply({ results: [], blocked: true }));
    return true;
  }
  if (message.type === "observed-media" && Number.isInteger(message.tabId) && typeof message.key === "string") {
    chrome.tabs.sendMessage(message.tabId, { type: "observed-media", key: message.key }, { frameId: 0 })
      .then(reply, () => reply(null));
    return true;
  }
  if (message.type === "legacy-asr" && validPcm(message.pcm)) {
    chrome.runtime.sendNativeMessage(NATIVE_HOST, { pcm: message.pcm })
      .then(reply, (error) => reply({ ok: false, error: error.message }));
    return true;
  }
});

// Offscreen documents can open extension ports but cannot connect to native
// hosts themselves. Relay only the two frames belonging to one analysis.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "asr" || port.sender?.url !== offscreenUrl) return;
  const native = chrome.runtime.connectNative(NATIVE_HOST);
  let step = 0;
  let replied = false;
  const send = (message) => {
    try { port.postMessage(message); } catch { /* the analysis was canceled */ }
  };
  port.onMessage.addListener((message) => {
    try {
      if (step === 0 && message?.mode === "stream") native.postMessage({ mode: "stream" });
      else if (step === 1 && validPcm(message?.pcm)) native.postMessage({ pcm: message.pcm });
      else throw Error("Invalid local speech recognition request.");
      step++;
    } catch (error) { send({ ok: false, error: error.message }); }
  });
  port.onDisconnect.addListener(() => native.disconnect());
  native.onMessage.addListener((message) => {
    if (replied) return;
    replied = message.ready !== true;
    send(message);
  });
  native.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (!replied) send({ ok: false, error: error || "The local speech recognition host closed unexpectedly." });
  });
});

async function routeJob(message, tab) {
  const { prepareVisibleClips, useExaSearch } = await chrome.storage.local.get(["prepareVisibleClips", "useExaSearch"]);
  if (message.type === "prepare") {
    if (!tab.active || tab.incognito) return { ok: true, started: false };
    if (prepareVisibleClips !== true) return { ok: false };
  }
  await openWorker();
  return chrome.runtime.sendMessage({ ...message, to: "offscreen", tabId: tab.id, useExaSearch: useExaSearch === true });
}
