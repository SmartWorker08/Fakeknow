function encode(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  const bytes = new Uint8Array(pcm.buffer);
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  const strings = [];
  for (let i = 0; i < bytes.length; i += 32768) strings.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return btoa(strings.join(""));
}

// Start model loading with the analysis, not with the delayed media response.
// The connection belongs to just this job and closes on errors or missing media.
export function startTranscription() {
  const started = performance.now();
  let port, timer, resolve;
  let ready = false;
  let finished = false;
  const response = new Promise((done) => { resolve = done; });
  function finish(message) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    port?.disconnect();
    resolve(message);
  }
  try {
    port = chrome.runtime.connect({ name: "asr" });
    port.onMessage.addListener((message) => {
      if (message.ready === true) ready = true;
      else finish(message);
    });
    port.onDisconnect.addListener(() => finish({
      ok: false, error: chrome.runtime.lastError?.message || "The local speech recognition host closed unexpectedly."
    }));
    timer = setTimeout(() => finish({ ok: false, error: "Local speech recognition timed out." }), 95000);
    port.postMessage({ mode: "stream" });
  } catch (error) {
    finish({ ok: false, error: error.message });
  }
  return {
    close: () => finish({ ok: false, error: "Analysis canceled." }),
    async transcribe(samples) {
      const start = performance.now();
      const pcm = encode(samples);
      if (!finished) {
        try { port.postMessage({ pcm }); }
        catch (error) { finish({ ok: false, error: error.message }); }
      }
      let result = await response;
      const legacy = !ready && /given key was not present/i.test(result?.error);
      if (legacy) {
        // An older installation can still run the original one-shot protocol.
        result = await chrome.runtime.sendMessage({ type: "legacy-asr", to: "background", pcm });
      }
      if (!result?.ok) {
        const error = result?.error || "The local host did not respond.";
        throw Error(/native messaging host/i.test(error) ?
          "Local speech recognition is not set up. Run npm run setup:windows." : error);
      }
      return { text: result.text, ms: Math.round(performance.now() - start),
        startLeadMs: legacy ? 0 : Math.round(start - started), device: result.device || "whisper.cpp CPU",
        fallback: result.fallback };
    }
  };
}
