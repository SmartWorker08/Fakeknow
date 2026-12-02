import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

const extension = resolve("dist");
const publicRecords = process.argv.includes("--public-records");
await access(join(extension, "manifest.json"));
const executablePath = process.env.FAKEKNOW_CHROME ||
  (process.platform === "win32" ? join(tmpdir(), "fakeknow-dev-browser", "chrome-win64", "chrome.exe") : undefined);
if (executablePath) await access(executablePath);

// Run the actual adapters from an extension origin with the production host
// permissions. These are source-format checks, not synthetic X/audio tests.
const script = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { align, words } from "./src/evidence.js";
    import { searchWeb } from "./src/search-provider.js";
    import { searchPodcasts } from "./src/podcast-search.js";
    import { candidateUrl, fetchPage } from "./src/source-pages.js";
    import { captionBlocks, captionTypes } from "./src/caption-formats.js";
    import { fetchSourceText } from "./src/source-fetch.js";
    import { readHansard, searchHansard, searchWikisource } from "./src/public-records.js";

    export async function runPublicRecords() {
      const archive = await searchWikisource("policy is directed not against");
      const speech = archive.hits.find(({ title }) => title === "The Marshall Plan Speech");
      if (!speech) throw Error("Wikisource did not find the public speech.");
      const source = await fetchPage(speech);
      const archiveMatch = align("Our policy is directed not against any country or doctrine but against hunger, poverty, desperation and chaos.", source.paragraphs);

      const found = await searchHansard("firm commitments on the specifics");
      if (!found.searched) throw Error("Hansard search did not complete.");
      const speeches = (await Promise.all(found.hits.map((hit) => readHansard(hit)))).flat();
      const debate = speeches.find(({ title }) => title.includes("Finance Bill") && title.includes("Dan Tomlinson"));
      if (!debate) throw Error("Hansard did not return the full public contribution.");
      const hansardMatch = align("I am not able to make long-term, firm commitments on the specifics of energy policy; that is for the Energy Secretary, the Chancellor and the Prime Minister.", debate.paragraphs);
      return {
        archive: { url: source.url, timed: source.timed, match: archiveMatch },
        hansard: { url: debate.url, kind: debate.kind, timed: debate.timed, match: hansardMatch }
      };
    }

    async function read(query, belongsTo, quote) {
      const { results, blocked } = await searchWeb(query);
      if (blocked) throw Error("Exa did not complete: " + query);
      const found = results.find(({ url }) => belongsTo(new URL(url)));
      const url = found && candidateUrl(found.url);
      if (!url) throw Error("Expected public source was not returned: " + query);
      const page = await fetchPage({ ...found, url });
      return { kind: page.kind, url: page.url, original: page.original, timed: page.timed,
        cues: page.paragraphs.length, match: align(quote, page.paragraphs) };
    }

    export async function run() {
      const ted = await read("Lisa Bu How books can open your mind TED talk transcript",
        (url) => /^(www\\.)?ted\\.com$/.test(url.hostname) &&
          url.pathname.startsWith("/talks/lisa_bu_how_books_can_open_your_mind"),
        "When I was in the first grade, the government wanted to transfer me to a school for athletes, all expenses paid.");
      const archive = await read("Marshall Plan June 5 1947 speech transcript George C Marshall Foundation",
        (url) => url.hostname === "www.marshallfoundation.org" && url.pathname === "/the-marshall-plan/speech/",
        "Our policy is directed not against any country or doctrine but against hunger, poverty, desperation and chaos.");
      const podcast = await searchPodcasts("Fountain smarter clipping service");
      const episode = podcast.pages.find(({ url }) => url.includes("/20187028/"));
      if (!episode) throw Error("The public episode and its published captions were not returned: " + JSON.stringify({
        searched: podcast.searched, failed: podcast.failed, hits: podcast.hits, pages: podcast.pages.map(({ url }) => url)
      }));
      const opening = "today we take a look at the new fountain";
      const start = episode.paragraphs[0]?.time;
      const leading = words(episode.paragraphs.slice(0, 10).map(({ text }) => text).join(" ")).join(" ");
      const formats = await Promise.all(["transcript.srt", "transcript.vtt", "transcript.json"].map(async (name) => {
        const url = new URL(name, episode.url);
        const { text } = await fetchSourceText(url, { types: captionTypes });
        const cues = captionBlocks(text, name.endsWith(".json") ? "application/json" : "timed-text");
        return { url: url.href, start: cues[0]?.time, cues: cues.length };
      }));
      return { ted, archive, podcast: { url: episode.url, original: episode.original, kind: episode.kind,
        cues: episode.paragraphs.length, start, openingMatched: leading.includes(opening), formats } };
    }
  ` },
  write: false, bundle: true, format: "iife", globalName: "FakeknowSourceTest", target: "chrome120", legalComments: "none"
});

const context = await chromium.launchPersistentContext("", {
  executablePath, channel: "chromium", headless: process.env.FAKEKNOW_HEADLESS === "1",
  args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension, "--autoplay-policy=user-gesture-required"]
});
try {
  const worker = context.serviceWorkers().find((w) => w.url().endsWith("/background.js")) ||
    await context.waitForEvent("serviceworker", { predicate: (w) => w.url().endsWith("/background.js"), timeout: 10000 });
  const page = context.pages()[0] || await context.newPage();
  await page.goto("chrome-extension://" + new URL(worker.url()).hostname + "/popup.html");
  const report = await page.evaluate(script.outputFiles[0].text +
    (publicRecords ? "\nFakeknowSourceTest.runPublicRecords()" : "\nFakeknowSourceTest.run()"));
  console.log(JSON.stringify(report, null, 2));
  await mkdir("artifacts", { recursive: true });
  await writeFile("artifacts/" + (publicRecords ? "public-records" : "source") + "-live-results.json", JSON.stringify(report, null, 2));
  if (publicRecords) {
    assert.equal(report.archive.timed, false);
    assert.ok(report.archive.match?.matched >= 16);
    assert.equal(report.hansard.kind, "hansard-transcript");
    assert.equal(report.hansard.timed, false);
    assert.ok(report.hansard.match?.matched >= 25);
    console.log("Live Wikisource and Hansard transcript checks passed without Exa.");
  } else {
  assert.equal(report.ted.kind, "publisher-transcript");
  assert.equal(report.ted.original, "https://www.ted.com/talks/lisa_bu_how_books_can_open_your_mind");
  assert.ok(report.ted.match?.matched >= 18 && report.ted.match.time >= 6 && report.ted.match.time < 8);
  assert.equal(report.archive.kind, "publisher-page");
  assert.equal(report.archive.timed, false, "An untimed published speech must not be presented as a verified timecode.");
  assert.ok(report.archive.match?.matched >= 16, "Match wording from the downloaded archive, not from search snippets.");
  assert.equal(report.podcast.kind, "podcast-rss");
  assert.ok(report.podcast.original && report.podcast.openingMatched && report.podcast.cues > 100);
  assert.ok(report.podcast.start >= 0 && report.podcast.start < 1);
  for (const format of report.podcast.formats) {
    assert.ok(format.cues > 100 && Math.abs(format.start - report.podcast.start) < 1, format.url);
  }
  console.log("Live TED, archive, podcast RSS and caption checks passed.");
  }
} finally {
  await context.close();
}
