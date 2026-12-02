import { access, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const extension = resolve("dist");
const preparedTest = process.argv.includes("--prepared");
const coldBudgetTest = process.argv.includes("--cold-budget");
const refutationTest = process.argv.includes("--quote-refutation");
const playerCardTest = process.argv.includes("--player-card");
const sourceTest = process.argv.includes("--reported-source");
const discoveryTest = process.argv.includes("--discovery");
const exaTest = process.argv.includes("--exa");
const postArg = process.argv.find((arg) => arg.startsWith("--post="))?.slice(7);
const customPost = postArg && new URL(postArg);
if (customPost) assert.ok(customPost.origin === "https://x.com" && /^\/[\w]+\/status\/\d+$/.test(customPost.pathname),
  "Provide a public X post permalink.");
assert.ok([preparedTest && !sourceTest && !discoveryTest, coldBudgetTest, refutationTest, playerCardTest, sourceTest, discoveryTest, customPost]
  .filter(Boolean).length <= 1, "Run each test mode in a separate profile.");
await access(join(extension, "manifest.json"));
const executablePath = process.env.FAKEKNOW_CHROME ||
  (process.platform === "win32" ? join(tmpdir(), "fakeknow-dev-browser", "chrome-win64", "chrome.exe") : undefined);
if (executablePath) await access(executablePath);

const context = await chromium.launchPersistentContext("", {
  executablePath,
  channel: "chromium",
  headless: process.env.FAKEKNOW_HEADLESS === "1",
  viewport: { width: 1400, height: 1100 },
  args: [
    "--disable-extensions-except=" + extension,
    "--load-extension=" + extension,
    "--autoplay-policy=user-gesture-required"
  ]
});

const cases = [
  { name: "original-clash-report-clip", path: "https://x.com/clashreport/status/2127814776638095400", start: 2460, end: 2505 },
  { name: "second-public-x-clip", path: "https://x.com/clashreport/status/2127856844777636287", minMatched: 75 }
];
const refutation = {
  name: "refuted-quote", path: "https://x.com/ReOpenChris/status/2054963937150476516",
  correction: "https://politifact.com/factchecks/2026/may/15/tweets/byron-donalds-florida-insider-trading/",
  original: "https://www.youtube.com/watch?v=8XYhLd7jdHE"
};
const reportedPlayer = {
  name: "reported-player", path: "https://x.com/itsreallyvivek/status/2125845659362410777"
};
const reportedSource = {
  name: "reported-keynote", path: "https://x.com/FearedBuck/status/2128139346800758931",
  video: "https://www.youtube.com/watch?v=vkCIg_LinrI"
};
const discoveryCase = {
  name: "podcast-repost", path: "https://x.com/maverickecom/status/2103163336288256151",
  chapterId: "jAUrmMs8Ffo", episodeId: "Dgg8XGgDLQ4"
};
const selectedCases = customPost ? [{ name: "custom-post", path: customPost.origin + customPost.pathname }] :
  playerCardTest ? [reportedPlayer] : refutationTest ? [refutation] : sourceTest ? [reportedSource] : discoveryTest ? [discoveryCase] :
  preparedTest || process.env.FAKEKNOW_SINGLE === "1" ? cases.slice(0, 1) : cases;
const reports = [];
const logs = [];
const routes = { searchCalls: 0, exaRequests: 0 };
let alternateSearchObserved = false;
context.on("request", (request) => {
  const url = new URL(request.url());
  if (url.origin === "https://mcp.exa.ai" && url.pathname === "/mcp") {
    routes.exaRequests++;
    const requestBody = request.postDataJSON();
    if (requestBody?.method === "tools/call") {
      routes.searchCalls++;
      if (customPost) console.log("Web query:", requestBody.params?.arguments?.query);
    }
  }
});
context.on("console", (message) => {
  if (/Fakeknow timings|model file|wasm backend/i.test(message.text())) {
    logs.push(message.text());
    console.log(message.text());
  }
});
context.on("weberror", (error) => console.error("Browser error:", error.error().message));
await mkdir("artifacts", { recursive: true });

let viewer;
const openedPages = [];
try {
  const page = context.pages()[0] || await context.newPage();
  const worker = context.serviceWorkers().find((w) => w.url().endsWith("/background.js")) ||
    await context.waitForEvent("serviceworker", { predicate: (w) => w.url().endsWith("/background.js"), timeout: 10000 });
  if (preparedTest || exaTest) {
    const id = new URL(worker.url()).hostname;
    await page.goto("chrome-extension://" + id + "/popup.html");
    const exa = page.getByRole("checkbox", { name: "Include Exa web search" });
    await exa.waitFor();
    assert.equal(await exa.isChecked(), false, "Exa must be opt-in.");
    if (exaTest) {
      await exa.check();
      await page.getByText("Exa web search is on.", { exact: true }).waitFor();
    }
  }
  if (preparedTest) {
    const setting = page.getByRole("checkbox", { name: "Prepare visible public videos" });
    assert.equal(await setting.isChecked(), false, "Background preparation must be opt-in.");
    await setting.check();
    await page.getByText("Background preparation is on.", { exact: true }).waitFor();
  }
  await page.bringToFront();
  context.on("page", (opened) => openedPages.push(opened));
  viewer = worker;
  await worker.evaluate(async () => {
    const start = await chrome.windows.getLastFocused({ populate: true });
    const checks = globalThis.fakeknowWindowChecks = {
      window: start.id, activeTab: start.tabs.find(({ active }) => active)?.id, newWindows: 0, newTabs: 0,
      awayFromWindow: 0, awayFromTab: 0
    };
    chrome.windows.onCreated.addListener(() => checks.newWindows++);
    chrome.tabs.onCreated.addListener(() => checks.newTabs++);
    chrome.windows.onFocusChanged.addListener((id) => { if (id !== checks.window) checks.awayFromWindow++; });
    chrome.tabs.onActivated.addListener(({ tabId }) => { if (tabId !== checks.activeTab) checks.awayFromTab++; });
  });
  for (const test of selectedCases) {
    const opened = performance.now();
    await page.goto(test.path, { waitUntil: "domcontentloaded", timeout: 35000 });
    const articles = page.locator("article");
    const article = playerCardTest ? articles.first() :
      articles.filter({ has: page.getByRole("button", { name: "Check video with Fakeknow" }) }).first();
    const buttons = article.getByRole("button", { name: "Check video with Fakeknow" });
    const button = buttons.first();
    const video = article.locator("video").first();
    try { await button.waitFor({ timeout: 18000 }); }
    catch (error) {
      console.error("X state:", JSON.stringify(await page.evaluate(() => ({
        title: document.title, url: location.href, text: document.body.innerText.slice(0, 1300),
        articles: document.querySelectorAll("article").length, videos: document.querySelectorAll("video").length,
        cards: document.querySelectorAll("[data-fakeknow]").length,
        times: [...document.querySelectorAll("article time")].slice(0, 3).map((el) => el.parentElement.outerHTML.slice(0, 220))
      }))));
      console.error("Extension workers:", context.serviceWorkers().map((w) => w.url()));
      await page.screenshot({ path: "artifacts/browser-failure.png" });
      throw error;
    }
    if (playerCardTest) {
      const path = new URL(test.path).pathname;
      assert.ok(await article.locator('a[href$="' + path + '"]').count(), "The button must belong to the requested post.");
      assert.equal(await buttons.count(), 1, "The video must have one Check button.");
      assert.equal(await video.isVisible(), true);
      await button.click({ trial: true });
      // Measure both boxes in the same frame; X can recreate the video node.
      const gapReading = await page.waitForFunction(() => {
        const post = document.querySelector("article");
        const video = post?.querySelector("video")?.getBoundingClientRect();
        const button = post?.querySelector("[data-fakeknow]")?.shadowRoot?.querySelector(".check")?.getBoundingClientRect();
        return video?.height > 0 && button?.height > 0 ? { gap: button.top - video.bottom } : null;
      }, null, { timeout: 5000 });
      const { gap } = await gapReading.jsonValue();
      await gapReading.dispose();
      assert.ok(gap >= -1, "The Check button must sit below the video instead of covering it: " + gap);
      reports.push({ name: test.name, url: test.path, checkVisible: true, gapBelowVideoPx: gap });
      await page.screenshot({ path: "artifacts/" + test.name + ".png" });
      continue;
    }
    await video.evaluate((v) => {
      v.pause();
      document.documentElement.dataset.fakeknowPlayEvents = "0";
      document.documentElement.dataset.fakeknowStart = String(v.currentTime);
      document.documentElement.dataset.fakeknowFurthest = String(v.currentTime);
      document.addEventListener("playing", (event) => {
        if (event.target instanceof HTMLVideoElement && event.target.closest("article") === document.querySelector("article")) {
          ++document.documentElement.dataset.fakeknowPlayEvents;
        }
      }, true);
      document.addEventListener("timeupdate", (event) => {
        if (event.target instanceof HTMLVideoElement && event.target.closest("article") === document.querySelector("article")) {
          const d = document.documentElement.dataset;
          d.fakeknowFurthest = String(Math.max(Number(d.fakeknowFurthest), event.target.currentTime));
        }
      }, true);
    });

    await page.evaluate(() => {
      document.addEventListener("click", (e) => {
        const path = e.composedPath();
        if (path.some((x) => x instanceof HTMLElement && x.hasAttribute("data-fakeknow"))) {
          document.documentElement.dataset.checkClick = path[0]?.getAttribute?.("aria-label") || path[0]?.nodeName;
        }
      }, true);
    });
    const badge = article.locator('[data-fakeknow] [data-result]').first();
    const activity = article.locator('[data-fakeknow] :is(.progress, [data-result]):not([hidden])').first();
    let navigationToReadyMs;
    if (preparedTest) {
      try { await article.locator('[data-preparation="ready"]').waitFor({ timeout: 35000 }); }
      catch (error) {
        console.error("Preparation settings:", await worker.evaluate(async () => ({
          setting: (await chrome.storage.local.get("prepareVisibleClips")).prepareVisibleClips,
          contexts: await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
        })));
        console.error("Preparation diagnostics:", JSON.stringify(await page.evaluate(() => ({
          visibility: document.visibilityState,
          cards: [...document.querySelectorAll("[data-fakeknow]")].map((e) => ({
            label: e.shadowRoot?.querySelector(".ready")?.textContent,
            phase: e.shadowRoot?.querySelector(".ready")?.dataset.preparation,
            rect: e.getBoundingClientRect().toJSON(),
            poster: e.closest("article")?.querySelector("video")?.poster
          }))
        }))));
        await page.screenshot({ path: "artifacts/preparation-failure.png" });
        throw error;
      }
      navigationToReadyMs = Math.round(performance.now() - opened);
      assert.equal(await badge.textContent(), "", "The result must not be shown before the first click.");
      assert.equal(await badge.isVisible(), false, "The prepared badge must stay hidden until clicked.");
      await video.evaluate((v) => {
        v.pause();
        document.documentElement.dataset.fakeknowStart = String(v.currentTime);
        document.documentElement.dataset.fakeknowFurthest = String(v.currentTime);
        document.documentElement.dataset.fakeknowPlayEvents = "0";
      });
    }
    // Let Chrome settle the button's hit box first without issuing a click.
    // No extension analysis is started by this actionability probe.
    await button.click({ trial: true });
    const start = performance.now();
    await button.click();
    try { await activity.waitFor({ timeout: 10000 }); }
    catch (error) {
      console.error("Click diagnostics:", await page.evaluate(() => ({
        click: document.documentElement.dataset.checkClick,
        cards: [...document.querySelectorAll("[data-fakeknow]")].map((e) => e.shadowRoot?.querySelector(".row")?.textContent),
        videos: [...document.querySelectorAll("article video")].map((e) => [e.currentSrc,e.poster]),
        media: performance.getEntriesByType("resource").filter((e) => e.name.includes("video.twimg.com")).map((e) => e.name).slice(0, 5)
      })));
      await page.screenshot({ path: "artifacts/browser-failure.png" });
      throw error;
    }
    let result;
    let lastLabel;
    for (let i = 0; i < 240; i++) {
      const current = await badge.evaluate((element) => ({
        state: element.dataset.state,
        label: element.hidden ? element.getRootNode().querySelector(".progress").textContent : element.textContent
      }));
      if (current.label !== lastLabel) {
        console.log("Fakeknow UI:", current.label);
        lastLabel = current.label;
      }
      result = current.state;
      if (result) break;
      await new Promise((resolve) => setTimeout(resolve, preparedTest ? 25 : 125));
    }
    const clickToResultMs = Math.round(performance.now() - start);
    const eventCount = await page.locator("html").getAttribute("data-fakeknow-play-events");
    const playbackAdvance = await page.evaluate(() => Number(document.documentElement.dataset.fakeknowFurthest) - Number(document.documentElement.dataset.fakeknowStart));

    const link = article.locator("[data-fakeknow] a[href]").first();
    const href = await link.count() ? await link.getAttribute("href") : null;
    const detail = article.locator("[data-fakeknow] .evidence").first();
    const details = (await detail.textContent()).trim();
    const label = await badge.textContent();
    const tone = await badge.getAttribute("data-tone");
    const rawMetrics = await badge.getAttribute("data-metrics");
    const metrics = rawMetrics ? JSON.parse(rawMetrics) : null;
    alternateSearchObserved ||= !!(metrics?.newsSearched || metrics?.videoSearchSearched || metrics?.podcastCatalogSearched ||
      metrics?.transcriptIndexSearched || metrics?.directVideoSearches || metrics?.wikisourceSearched ||
      metrics?.hansardSearched || metrics?.searchMode === "quote-refutation");
    const uiClickToResultMs = metrics?.uiClickToResultMs;
    const report = { name: test.name, url: test.path, state: result, label, tone, href, details,
      metrics,
      clickToResultMs, uiClickToResultMs, navigationToReadyMs, playSignals: Number(eventCount), playbackAdvance };
    reports.push(report);
    console.log(JSON.stringify(report, null, 2));
    await page.screenshot({ path: "artifacts/" + (preparedTest ? "prepared-" : "") + test.name + ".png" });
    assert.equal(Number(eventCount), 0, "Checking a paused clip must not start playback.");
    assert.ok(playbackAdvance < 0.21, "The video must stay paused during the check: " + playbackAdvance);
    assert.ok(uiClickToResultMs != null && Number.isFinite(uiClickToResultMs), "The browser must measure the time between the check click and result.");
    assert.equal(report.metrics.delivery, preparedTest ? "prepared" : "live", "Do not count a warm run as a cold result.");
    if (preparedTest) {
      assert.equal(report.metrics.mediaRoute, "public-embed", "Preparation must verify public access through the official embed.");
      assert.ok(clickToResultMs < 2000, "A prepared first click must finish in under two seconds.");
    }
    assert.equal(await detail.isVisible(), false, "Only the result badge should be shown until evidence is opened.");
    assert.equal(await badge.getAttribute("aria-expanded"), "false");
    const expectedBadge = {
      confirmed: ["Verified", "verified"], "transcript-match": ["Transcript Match", "match"],
      "source-report": ["Source Found", "match"],
      "video-lead": ["Video Candidate", "inconclusive"],
      refuted: ["Fake", "fake"], error: ["Error", "error"]
    };
    assert.deepEqual([label, tone], expectedBadge[result] ?? ["Inconclusive", "inconclusive"]);
    await badge.click();
    assert.equal(await badge.getAttribute("aria-expanded"), "true");
    assert.equal(await detail.isVisible(), true, "The result badge should open the evidence or error details.");
    if (test.correction) {
      assert.equal(result, "refuted", details);
      assert.equal(label, "Fake");
      assert.equal(report.metrics.post, new URL(test.path).pathname.split("/").at(-1),
        "The reviewed post is the displayed post, not the shared media uploader's post.");
      assert.equal(href, test.correction, "The refutation must link the published correction.");
      const original = article.getByRole("link", { name: "Open the original recording" });
      assert.equal(await original.getAttribute("href"), test.original, "The correction must point to the original recording.");
      assert.equal(report.metrics.searchMode, "quote-refutation");
      assert.ok(report.metrics.matchedWords >= 18, "The refutation must match real recognized speech.");
    } else if (test.start) {
      assert.equal(result, "confirmed", details);
      assert.equal(label, "Verified");
      assert.equal(await detail.locator("strong").textContent(), "Wording verified");
      assert.ok(href, "A verified passage must have a source link");
      assert.equal(await link.isVisible(), true, "The original source should be available on opening the badge.");
      const source = new URL(href);
      const time = Number.parseInt(source.searchParams.get("t"), 10);
      assert.equal(source.searchParams.get("v"), "-c2zvob2TN0", "Must link to the original episode.");
      assert.ok(time >= test.start && time <= test.end, "The timestamp must point to the matching passage.");
      const evidence = await article.getByRole("link", { name: "Open transcript evidence" }).getAttribute("href");
      assert.equal(new URL(evidence).protocol, "https:");
      assert.ok(report.metrics.matchedWords >= 80, "The real reference must retain the baseline match coverage.");
      const again = performance.now();
      await button.click();
      await article.locator('[data-fakeknow] [data-delivery="cache"]').waitFor({ timeout: 5000 });
      report.repeatMs = Math.round(performance.now() - again);
      console.log("Repeat check from the local result cache:", report.repeatMs + " ms");
    } else if (test.video) {
      assert.equal(result, "source-report", details);
      assert.equal(href, test.video, "The reported event should link the organizer's recording.");
      const reportLink = article.getByRole("link", { name: "Read matching quotes" });
      assert.equal(new URL(await reportLink.getAttribute("href")).hostname, "www.testingcatalog.com");
      assert.match(details, /Blockchain Life 2026/);
      assert.ok(report.metrics.matchedWords >= 9, "The report must quote words recognized from the actual clip.");
      assert.equal(report.metrics.sourceTime, undefined, "A video listing does not establish a timestamp.");
      // Playwright observes service worker requests but does not surface
      // requests owned by Chrome's offscreen extension document here.
      assert.equal(report.metrics.newsSearched, true);
      assert.ok(report.metrics.newsArticleCount >= 1);
      assert.equal(report.metrics.videoSearchSearched, true);
      assert.ok(report.metrics.videoCandidateCount >= 1);
      const again = performance.now();
      await button.click();
      await article.locator('[data-fakeknow] [data-delivery="cache"]').waitFor({ timeout: 5000 });
      report.repeatMs = Math.round(performance.now() - again);
      assert.equal(await badge.textContent(), "Source Found");
      console.log("Repeat source lookup from the local result cache:", report.repeatMs + " ms");
    } else if (test.chapterId) {
      assert.ok(["confirmed", "transcript-match", "video-lead"].includes(result), details);
      assert.ok(href, "A useful source result must link a public page.");
      const source = new URL(href);
      if (result === "video-lead") {
        assert.equal(source.origin, "https://www.youtube.com");
        assert.equal(source.searchParams.get("v"), test.chapterId);
        assert.equal(source.searchParams.get("t"), "238s", "Use the platform chapter, not an inferred match time.");
        assert.equal(report.metrics.sourceTime, undefined);
        assert.equal(report.metrics.matchedWords, undefined, "A listing is not transcript evidence.");
      } else {
        assert.ok(report.metrics.matchedWords >= 120, "An evidence result must match the bulk of the real speech.");
        if (result === "confirmed") assert.equal(source.searchParams.get("v"), test.episodeId);
      }
      const again = performance.now();
      await button.click();
      await article.locator('[data-fakeknow] [data-delivery="cache"]').waitFor({ timeout: 5000 });
      report.repeatMs = Math.round(performance.now() - again);
      assert.equal(await badge.textContent(), label);
    } else if (customPost) {
      assert.equal(report.metrics.post, customPost.pathname.split("/").at(-1), "Analysis must belong to the requested post.");
    } else {
      assert.ok(["confirmed", "transcript-match", "source-report", "video-lead", "partial", "unknown", "lead"].includes(result), details);
      assert.ok(!href?.includes("-c2zvob2TN0"), "The unrelated clip must not reuse the previous source.");
      if (test.minMatched) {
        assert.ok(["confirmed", "transcript-match"].includes(result), "A strong text match must be visible as a successful find: " + details);
        assert.ok(href && report.metrics.matchedWords >= test.minMatched, "The expanded search must find substantial matching wording.");
        const transcriptLink = article.getByRole("link", { name: "Open transcript evidence" });
        const evidence = await transcriptLink.count() ? await transcriptLink.getAttribute("href") : href;
        assert.doesNotMatch(new URL(evidence).hostname, /(^|\.)(?:youtube\.com|youtu\.be)$/,
          "The matched excerpt must be backed by evidence beyond a bare YouTube link.");
        if (result === "transcript-match") {
          const { matchedWords, transcribedWords } = report.metrics;
          assert.ok(matchedWords >= Math.max(24, transcribedWords * 0.8), "A transcript match must cover enough of the clip.");
          assert.equal(await detail.locator("strong").textContent(), "Transcript match");
          assert.ok(details.includes(matchedWords + " of " + transcribedWords + " recognized words match this source."));
          assert.match(details, /No matching timestamp in the recording was verified|the recording was not verified/);
          assert.equal(await link.isVisible(), true);
          const again = performance.now();
          await button.click();
          await article.locator('[data-fakeknow] [data-delivery="cache"]').waitFor({ timeout: 5000 });
          report.repeatMs = Math.round(performance.now() - again);
          assert.equal(await badge.textContent(), "Transcript Match");
          console.log("Repeat transcript match from the local result cache:", report.repeatMs + " ms");
        }
      }
    }
  }
  if (playerCardTest) assert.equal(routes.searchCalls, 0, "Mounting the player card must not start a search.");
  else assert.ok(routes.searchCalls > 0 || alternateSearchObserved, "The extension must run live online searches.");
  if (exaTest && !playerCardTest) assert.ok(routes.exaRequests > 0, "Opt-in web search must reach Exa.");
  if (coldBudgetTest) {
    const cold = reports[0].clickToResultMs;
    assert.ok(cold < 2000, "Cold first-click target: under 2000 ms; measured " + cold + " ms.");
  }
  console.log(playerCardTest ? "The Check button is visible on the reported X post." :
    "Live checks passed with real X media and online sources.");
  if (process.env.FAKEKNOW_HOLD === "1") {
    console.log("The browser will stay open for visual inspection for 60 seconds.");
    await new Promise((resolve) => setTimeout(resolve, 60000));
  }
} finally {
  try {
    const ui = await viewer?.evaluate(async () => {
      const checks = globalThis.fakeknowWindowChecks;
      if (!checks) return null;
      const windows = await chrome.windows.getAll({ populate: true });
      const current = windows.find(({ id }) => id === checks.window);
      return { ...checks, openWindows: windows.length, openTabs: current?.tabs.length,
        activeTabPreserved: current?.tabs.some(({ id, active }) => id === checks.activeTab && active) };
    }).catch(() => null);
    console.log("Window isolation:", JSON.stringify({ ...ui, newPlaywrightPages: openedPages.length }));
    console.log("Live routes:", JSON.stringify(routes));
    const mode = customPost ? "custom-post-" : sourceTest ? (preparedTest ? "reported-source-prepared-" : "reported-source-") :
      discoveryTest ? (preparedTest ? "discovery-prepared-" : "discovery-") :
      playerCardTest ? "player-card-" : refutationTest ? "quote-refutation-" :
      preparedTest ? "prepared-" : coldBudgetTest ? "cold-budget-" : "";
    await writeFile("artifacts/" + (exaTest ? "exa-" : "") + mode + "live-results.json",
      JSON.stringify({ reports, logs, ui, routes, newPlaywrightPages: openedPages.length }, null, 2));
    if (viewer) {
      if (!exaTest) assert.equal(routes.exaRequests, 0, "Default mode must not contact Exa, even during preparation.");
      assert.ok(ui, "No-window and focus telemetry must be available.");
      assert.equal(ui.newWindows, 0, "No helper windows, even temporarily.");
      assert.equal(ui.newTabs, 0, "No helper tabs, even temporarily.");
      assert.equal(openedPages.length, 0, "Playwright must not see unexpected pages.");
      assert.equal(ui.awayFromWindow, 0, "The check must not change window focus.");
      assert.equal(ui.awayFromTab, 0, "The check must not change the active tab.");
      assert.equal(ui.activeTabPreserved, true);
      assert.equal(ui.openWindows, 1);
      assert.equal(ui.openTabs, 1);
    }
  } finally { await context.close(); }
}
