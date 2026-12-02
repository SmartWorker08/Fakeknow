// Opt-in only. Watch visible cards without inspecting or playing the video.
export function createPreparation() {
  const visible = new Map();
  const rows = new Map();
  const attempted = new Set();
  const completed = new Map();
  let enabled = false;
  let active;
  let timer;
  let nextStart = 0;

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.3) visible.set(entry.target, entry.intersectionRatio);
      else visible.delete(entry.target);
    }
    schedule();
  }, { threshold: [0, 0.3, 0.6, 1] });

  function schedule() {
    clearTimeout(timer);
    if (!enabled || active || document.visibilityState !== "visible") return;
    timer = setTimeout(prepare, Math.max(450, nextStart - Date.now()));
  }

  function badge(row, state, until) {
    if (!row.host.isConnected || row.status.textContent) return;
    row.ready.dataset.preparation = state;
    row.ready.textContent = state === "ready" ? "Ready to check" : "Preparing…";
    row.ready.hidden = false;
    if (until) setTimeout(() => {
      if (row.ready.dataset.preparation === "ready") {
        row.ready.hidden = true;
        delete row.ready.dataset.preparation;
      }
    }, Math.max(0, until - Date.now()));
  }

  async function prepare() {
    if (!enabled || active || document.visibilityState !== "visible") return;
    const available = [...visible].sort((a, b) => b[1] - a[1]).map(([video]) => rows.get(video));
    const row = available.find((item) => item?.host.isConnected && !attempted.has(item.key) && !item.status.textContent);
    if (!row) return;
    const id = crypto.randomUUID();
    active = { id, row };
    nextStart = Date.now() + 15000;
    badge(row, "working");
    const timeout = setTimeout(() => receive({ id, result: { ready: false } }), 80000);
    active.timeout = timeout;
    const reply = await row.request("prepare", id).catch(() => null);
    if (active?.id !== id) return;
    if (!reply?.started) {
      clearTimeout(timeout);
      active = null;
      row.ready.hidden = true;
      row.ready.dataset.preparation = "deferred";
      if (!reply?.ok) return;
      nextStart = Date.now() + 2500;
      schedule();
    }
  }

  function receive(message) {
    if (message.id !== active?.id) return;
    const { row } = active;
    clearTimeout(active.timeout);
    active = null;
    if (attempted.size >= 128) attempted.delete(attempted.values().next().value);
    attempted.add(row.key);
    if (message.result.ready) {
      if (completed.size >= 32) completed.delete(completed.keys().next().value);
      completed.set(row.key, message.result.until);
      if (enabled) for (const candidate of rows.values()) {
        if (candidate.key === row.key) badge(candidate, "ready", message.result.until);
      }
    } else {
      row.ready.hidden = true;
      row.ready.dataset.preparation = "unavailable";
    }
    schedule();
  }

  function setEnabled(value) {
    enabled = value === true;
    if (!enabled) {
      clearTimeout(timer);
      for (const row of rows.values()) {
        row.ready.hidden = true;
        delete row.ready.dataset.preparation;
      }
    }
    schedule();
  }

  chrome.storage.local.get("prepareVisibleClips").then(({ prepareVisibleClips }) => setEnabled(prepareVisibleClips)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.prepareVisibleClips) setEnabled(changes.prepareVisibleClips.newValue);
  });
  document.addEventListener("visibilitychange", schedule);
  return {
    watch(row) {
      rows.set(row.anchor, row);
      observer.observe(row.anchor);
      const until = completed.get(row.key);
      if (enabled && until > Date.now()) badge(row, "ready", until);
    },
    forget(row) { observer.unobserve(row.anchor); visible.delete(row.anchor); rows.delete(row.anchor); },
    receive
  };
}
