// Only the documented keyless search tool is called. Provider highlights are
// discarded; evidence must come from the original HTTPS source.
const ENDPOINT = "https://mcp.exa.ai/mcp";
const TOOL = "web_search_exa";
const VERSION = "2025-03-26";
const cached = new Map();
let session;
let limitedUntil = 0;

async function rpc(method, params, connection, notification = false) {
  const id = notification ? undefined : crypto.randomUUID();
  const response = await fetch(ENDPOINT, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(4500),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(connection && { "MCP-Protocol-Version": connection.version }),
      ...(connection?.id && { "Mcp-Session-Id": connection.id })
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429) {
      const after = response.headers.get("Retry-After");
      const wait = after && (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now());
      limitedUntil = Date.now() + Math.min(120_000, Math.max(1000, wait || 30_000));
    }
    throw Error(response.status === 429 ? "rate-limited" : response.status === 404 ? "session-expired" : "unavailable");
  }
  if (notification) {
    void response.body?.cancel().catch(() => {});
    return {};
  }
  const type = response.headers.get("Content-Type") || "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      bytes += value?.byteLength || 0;
      if (bytes > 512_000) throw Error("unavailable");
      buffer += decoder.decode(value, { stream: !done });
      if (type.includes("text/event-stream")) {
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop();
        if (done && buffer) events.push(buffer);
        for (const event of events) {
          const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart()).join("\n");
          if (!data) continue;
          const reply = JSON.parse(data);
          if (reply.id === id) return unwrap(reply, response);
        }
      } else if (done && type.includes("application/json")) {
        const reply = JSON.parse(buffer);
        if (reply.id === id) return unwrap(reply, response);
      }
      if (done) throw Error("unavailable");
    }
  } finally { void reader.cancel().catch(() => {}); }
}

function unwrap(reply, response) {
  if (reply.error || reply.result?.isError || !reply.result) throw Error("unavailable");
  return { result: reply.result, id: response.headers.get("Mcp-Session-Id") };
}

function initialize() {
  return session ??= (async () => {
    const reply = await rpc("initialize", {
      protocolVersion: VERSION, capabilities: {},
      clientInfo: { name: "Fakeknow", version: chrome.runtime.getManifest().version }
    });
    if (reply.result.protocolVersion !== VERSION) throw Error("unavailable");
    const connection = { version: VERSION, id: reply.id };
    await rpc("notifications/initialized", {}, connection, true);
    const { result } = await rpc("tools/list", {}, connection);
    if (!result.tools?.some(({ name }) => name === TOOL)) throw Error("unavailable");
    return connection;
  })().catch((error) => { session = undefined; throw error; });
}

function hits(content) {
  if (!Array.isArray(content)) throw Error("unavailable");
  const items = new Map();
  for (const item of content) {
    if (item.type !== "text" || typeof item.text !== "string") continue;
    for (const [, title, url] of item.text.matchAll(/^Title: ([^\r\n]{1,400})\r?\nURL: (https:\/\/[^\s]+)\r?$/gm)) {
      if (items.size < 12 && !items.has(url)) items.set(url, { url, title });
    }
  }
  if (content.length && !items.size && !content.some((item) => item.text?.trim() === "No results found.")) {
    throw Error("unavailable");
  }
  return [...items.values()];
}

async function requestSearch(query) {
  const call = async (connection) => {
    const { result } = await rpc("tools/call", {
      name: TOOL, arguments: { query, numResults: 12, contextMaxCharacters: 2500 }
    }, connection);
    return hits(result.content);
  };
  const current = initialize();
  const connection = await current;
  try { return await call(connection); }
  catch (error) {
    if (error.message !== "session-expired") throw error;
    if (session === current) session = undefined;
    return call(await initialize());
  }
}

export async function searchWeb(query) {
  if (typeof query !== "string" || !query.trim() || query.length > 300) return { results: [], blocked: true };
  const current = cached.get(query);
  if (current?.until > Date.now()) return current.task;
  if (Date.now() < limitedUntil) return { results: [], blocked: true, reason: "rate-limited" };
  const task = (async () => {
    try {
      return { results: await requestSearch(query), blocked: false };
    } catch (error) {
      cached.delete(query);
      return { results: [], blocked: true, reason: error.message === "rate-limited" ? "rate-limited" : "unavailable" };
    }
  })();
  if (cached.size >= 64) cached.delete(cached.keys().next().value);
  cached.set(query, { task, until: Date.now() + 30000 });
  return task;
}
