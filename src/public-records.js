import { words } from "./evidence.js";
import { fetchSourceText, parsePage } from "./source-fetch.js";

const hansardApi = "https://hansard-api.parliament.uk";
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ps = (query) => words(query).slice(0, 7).join(" ");

async function json(url, signal, maxBytes = 512_000) {
  const { text } = await fetchSourceText(url, { signal, types: /^application\/json$/, maxBytes });
  return JSON.parse(text);
}

export async function searchWikisource(phrase, signal) {
  const query = ps(phrase);
  if (!query) return { searched: false, hits: [] };
  const url = new URL("https://en.wikisource.org/w/api.php");
  url.search = new URLSearchParams({ action: "query", list: "search", srsearch: '"' + query + '"',
    srnamespace: "0", srlimit: "4", srprop: "", format: "json" });
  try {
    const data = await json(url, signal);
    if (!Array.isArray(data.query?.search)) throw Error("Unexpected Wikisource search response.");
    const hits = data.query.search.slice(0, 4).flatMap(({ title }) =>
      typeof title === "string" && title.length <= 240 ?
        [{ url: "https://en.wikisource.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_")), title }] : []);
    return { searched: true, hits };
  } catch { return { searched: false, failed: true, hits: [] }; }
}

export async function searchHansard(phrase, signal) {
  const query = ps(phrase);
  if (!query) return { searched: false, hits: [] };
  const url = new URL("/search/contributions/Spoken.json", hansardApi);
  url.search = new URLSearchParams({
    "queryParameters.searchTerm": '"' + query + '"', "queryParameters.take": "5"
  });
  try {
    const data = await json(url, signal, 1_000_000);
    if (!Array.isArray(data.Results)) throw Error("Unexpected Hansard search response.");
    const hits = new Map();
    for (const result of data.Results.slice(0, 5)) {
      if (!guid.test(result.DebateSectionExtId) || !guid.test(result.ContributionExtId)) continue;
      const id = result.DebateSectionExtId.toLowerCase();
      const contribution = result.ContributionExtId.toLowerCase();
      if (!hits.has(id) && hits.size < 3) hits.set(id, new Set());
      hits.get(id)?.add(contribution);
    }
    return { searched: true, hits: [...hits].map(([id, contributions]) => ({ id, contributions: [...contributions] })) };
  } catch { return { searched: false, failed: true, hits: [] }; }
}

export async function readHansard(hit, signal) {
  if (!guid.test(hit.id) || !Array.isArray(hit.contributions)) return [];
  try {
    const data = await json(hansardApi + "/debates/debate/" + hit.id + ".json", signal, 2_500_000);
    const info = data.Overview;
    const house = info?.House?.toLowerCase();
    const date = /^\d{4}-\d{2}-\d{2}/.exec(info?.Date)?.[0];
    if (info?.ExtId?.toLowerCase() !== hit.id || !["commons", "lords"].includes(house) || !date || !Array.isArray(data.Items)) return [];
    // Load the official full debate separately. Search snippets and clock
    // times in Parliament are not an excerpt or a recording timecode.
    const wanted = new Set(hit.contributions);
    return data.Items.flatMap((item) => {
      const key = item.ExternalId?.toLowerCase();
      if (item.ItemType !== "Contribution" || !wanted.has(key) || !item.AttributedTo || typeof item.Value !== "string") return [];
      const parsed = parsePage(item.Value.slice(0, 40_000));
      for (const node of parsed.querySelectorAll("script, style, span.column-number")) node.remove();
      const text = parsed.textContent.trim();
      if (!text) return [];
      const paragraphs = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)]
        .slice(0, 250).map(({ segment }) => ({ text: segment.trim().slice(0, 1600) }));
      const url = "https://hansard.parliament.uk/" + house + "/" + date + "/debates/" + hit.id + "#" + key;
      return [{ url, title: String(info.Title || "Parliamentary debate").trim() + " — " + item.AttributedTo,
        paragraphs, timed: false, related: [], kind: "hansard-transcript" }];
    });
  } catch { return []; }
}

export function parliamentaryContext(text) {
  return /\b(?:parliament(?:ary)?|house of commons|house of lords|honou?rable (?:friend|member)|hon[.] friend|madam speaker|mr[.] speaker|prime minister|commons chamber)\b/i.test(text);
}
