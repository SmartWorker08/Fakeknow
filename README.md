<p align="center">
  <img src="docs/media/fakeknow-mark.svg" width="104" height="104" alt="Fakeknow logo: a magnifying glass around a sound wave">
</p>

<h1 align="center">Fakeknow</h1>

**Find the source of a public X video without playing it.** Fakeknow is a Chrome extension for Windows. It turns speech into text on your PC, looks for the same wording online, and links to the matching passage when it finds enough evidence.

**Fakeknow checks whether a quote can be traced to the original recording.** It does not fact-check the speaker's opinion or prove that the audio or video is authentic or unedited.

[Install](#install) · [Use Fakeknow](#use-fakeknow) · [Understand the result](#understand-the-result) · [CPU, GPU, and shaders](#cpu-gpu-and-shaders) · [Troubleshooting](#troubleshooting)

## Install

You need **Windows 10 or 11 x64**, an up-to-date **Google Chrome**, [**Node.js 24 for Windows x64**](https://nodejs.org/en/download) (which includes npm), and an internet connection. A graphics card is optional. Native Windows ARM64 and 32-bit Windows are not supported.

1. In the [Fakeknow GitHub repository](https://github.com/SmartWorker08/Fakeknow), choose **Code → Download ZIP**, or clone the whole project. Extract it into a folder you can keep. You should see `package.json` and the `runtime` folder next to this README. Downloading the README or the extension folder alone is not enough.
2. Open **PowerShell** in that project folder. On Windows 11, you can right-click an empty area in File Explorer and choose **Open in Terminal**. Run these commands one at a time:

   ```powershell
   npm.cmd ci
   npm.cmd run build
   npm.cmd run setup:windows
   ```

   The first command installs the project dependencies. The second builds the extension into `dist`. The third installs the local speech engine, downloads its model, and tells Chrome where to find it. Look for **Registered Fakeknow host**. Seeing **CPU** there is normal if no compatible GPU was selected. Fakeknow setup itself does not need administrator access, Visual Studio, or the Vulkan SDK.

3. In Chrome, open `chrome://extensions` in the address bar. Turn on **Developer mode**, choose **Load unpacked**, and select the project's **`dist` folder**, not the whole project. Keep the project where it is: Chrome uses files from that folder when you run a check.

## Use Fakeknow

1. Open a public X post with a video. You do not need to press Play.
2. Click **Check** below the player. Fakeknow keeps the video paused while it reads the audio, transcribes the speech, and looks for the source.
3. Click the result badge to see the evidence or the reason for the result. If it contains a link, open it to check the surrounding context. **Original at …** links to a timestamp in the recording when its player supports seeking by URL. Other players may need you to seek manually to the displayed time. A transcript or article can be useful even when there is no verified timecode.

Fakeknow searches publisher sites, interview archives, speeches, briefings, hearings, TED transcripts, and podcasts. For recent clips it can look up published quotes through Google News feeds and locate a matching event in YouTube's public search. No API key, account, or extra desktop service is required. A similar headline alone does not count as evidence.

**Optional: prepare checks before clicking.** In Chrome's Extensions menu, open **Fakeknow settings** → **Prepare visible public videos**. When **Ready to check** appears, click **Check** to reveal the completed result. This setting is off by default. When enabled, it can send short search phrases before you click. A first check without preparation can take several seconds or longer.

## Understand the result

| What you see | What it means |
| --- | --- |
| **Verified** (green) | The spoken wording matched a timestamped transcript linked to the source recording. |
| **Transcript Match** (blue) | The clip matches a substantial passage of a public source. Open the badge for the matched wording, surrounding text, and source link. No verified timecode is required for this result. |
| **Source Found** (blue) | A report quotes distinct parts of the clip. When the video listing names the same speaker and event and the channel matches the event organizer's name, the badge also links the likely recording. It is not a full transcript match or a verified timestamp. |
| **Video Candidate** (gray) | A published YouTube chapter title matches wording heard in the clip. The link opens that chapter for inspection; the recording and exact excerpt are not verified. |
| **Fake** (red) | A published quote correction cites this exact X post, quotes the same disputed words heard in the clip, and shows what the speaker actually said with a link to the original recording. |
| **Inconclusive** (gray) | There was not enough evidence to confirm a transcript match. Open the badge for a partial match, a possible source, or the reason no match was found. |
| **Error** (gray) | A technical problem prevented a check. Open the badge to see what failed. This is not a **Fake** verdict. |

The red badge currently supports PolitiFact corrections in a format Fakeknow can verify. It does not appear just because a search failed, a clip was hard to transcribe, or a page rated the factual claim false. Both **Verified** and **Transcript Match** are about the wording, not whether a clip was edited or who is speaking. Check the source to see how the quote was used.

## CPU, GPU, and shaders

- **CPU** means your computer's main processor. It can transcribe speech without a graphics card.
- **GPU** means the graphics chip or card. A supported GPU can speed up transcription. **Vulkan** is one way for Whisper, the speech engine, to run its calculations on a GPU. It can work on compatible AMD, Intel, and NVIDIA adapters. Fresh installations try Vulkan and prefer Radeon adapters that pass a real speech test.
- **Compute shaders** are small programs that run calculations on the GPU. Fakeknow uses them for speech recognition through Vulkan, not to draw effects on X or change the video. The shaders are included in the bundled engine; you do not need to install or write any shaders. Only developers rebuilding the Vulkan engine need the SDK.

If setup cannot verify a GPU, it can still install the CPU version. If the selected GPU later fails during a check and Fakeknow detects the failure, it retries on CPU. Both use the same multilingual Whisper Base Q5 model and the same evidence checks.

Run **one** of these commands from the project folder only if you want to change the default:

| Command | When to use it |
| --- | --- |
| `npm.cmd run setup:windows -- --auto` | Reselect a backend automatically with your current hardware and drivers. |
| `npm.cmd run setup:windows -- --vulkan` | Try Vulkan explicitly. Setup prints the device indices it finds. |
| `npm.cmd run setup:windows -- --vulkan --gpu-device=0` | Choose a particular Vulkan adapter; replace `0` with its listed index. |
| `npm.cmd run setup:windows -- --cpu` | Use CPU only, for example to rule out a graphics driver problem. |
| `npm.cmd run setup:windows -- --cuda` | Try NVIDIA's optional CUDA backend. It downloads roughly 680 MB of extra files and can require the Microsoft Visual C++ x64 Redistributable. |

GPU support depends on the adapter, driver, features, and available memory. If an explicit Vulkan or CUDA request fails verification, setup returns a nonzero exit code and warns you, but still registers a usable CPU host.

## Privacy and limits

- The clip's audio is processed on your PC. Fakeknow does not upload audio or send the complete transcript. Short phrases or topic terms go to the relevant public search services. These include the [Wikisource search API](https://www.mediawiki.org/wiki/API:Search) for historic texts, the [UK Parliament Hansard API](https://hansard-api.parliament.uk/swagger/ui/index) for parliamentary speeches, as well as Apple Podcasts, PodScripts, YouTube, Google News and PolitiFact. These services require no account or API key for the routes used here. They cover different kinds of material and may throttle or return no match.
- **Exa is off by default.** Each new check uses the public routes without contacting Exa. You can enable **Include Exa web search** in Fakeknow settings for additional broad web coverage. There is no quota shared by all search routes, but each provider can limit its own requests. Changing the setting affects new jobs.
- A transcript can exist and still not be found. In particular, the default search does not currently recover every third-party interview archive that the optional web index can discover. The live interview regression keeps requiring its original timestamped source so this gap stays visible.
- Video listings can suggest a chapter or reveal a link to a longer episode. Fakeknow compares full wording only with a readable public transcript. It does not treat the uploader's name, an episode title, a chapter heading, or a search snippet as transcript evidence. The transcript's timecode may not apply to a different edit of the recording.
- Fakeknow checks public posts, not private or login-only media. It does not bypass login, consent, or challenge pages. It analyzes up to the **first two minutes** of audio, with a **42 MB** download cap. Silent, encrypted, or unsupported clips may not work.
- The source reader supports public HTML, TED cues, WebVTT, SRT and Podcasting 2.0 JSON. It skips PDF-only sources, scanned documents and redirects. It reads public YouTube search results without opening a player, but does not fetch YouTube caption tracks. If the public results or publisher pages require consent, login, or a challenge, they are skipped. Limited search time, indexing gaps and unavailable captions can leave a clip inconclusive.
- Chrome may show permissions for many websites. Fakeknow puts its button on X; it requests HTTPS access to fetch evidence pages on other domains. The check does not open helper tabs or windows, take focus, or start playback. Source links open only when you choose to follow them.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| PowerShell cannot find `npm.cmd` | Install Node.js 24 for Windows x64, then close and reopen PowerShell. Run `node --version`; it should show a version starting with `v24.`. |
| Chrome cannot load the extension | Run `npm.cmd run build` from the folder with `package.json`, then choose the resulting `dist` folder in **Load unpacked**. |
| There is no **Check** button | Confirm Fakeknow is enabled in `chrome://extensions`. In its **Details**, allow site access on `x.com` if Chrome has limited it to **On click**. Then reload the X tab, especially if it was open before installation or after reloading the extension. The button appears below the video, not in the playback controls. |
| **Local speech recognition is not set up** | Rerun `npm.cmd run setup:windows` from the project folder and check for **Registered Fakeknow host**. If the folder moved, setup must run from its new location; reload the extension from the new `dist` folder too. |
| The runtime is missing or damaged | Restore the entire `runtime` folder from the project, then rerun setup. Do not copy individual DLLs from other installations. |
| Vulkan or CUDA does not work | Install your hardware vendor's current driver or switch to `--cpu` and try the same clip. You do not need to install a shader pack. |
| **Audio unavailable** | Try a different public clip with a clear audio track. Some posts or streams do not expose usable audio. |
| **Online search unavailable** / **Sources could not be checked** | Check your internet connection and try again later. The providers may be limiting requests, or the sources may be gated or unavailable. |

## Update or remove

**Update:** Run the install commands again, click **Reload** on Fakeknow in `chrome://extensions`, and refresh X. Setup keeps an explicitly selected backend on updates unless you choose a different one.

**Remove:** Click **Remove** on Fakeknow in `chrome://extensions`. If you are not using another Fakeknow copy under the same Windows account, you can delete the project's `.fakeknow-native` folder to remove the locally installed engine and model. To remove the Windows registration as well, run this command and confirm the prompt:

```powershell
reg.exe delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\org.fakeknow.asr"
```

## Tests and development

```powershell
npm.cmd run check
npm.cmd run build
npm.cmd run test:native
npm.cmd run test:live
npm.cmd run test:live -- --prepared
npm.cmd run test:live -- --reported-source
npm.cmd run test:live -- --discovery
npm.cmd run test:sources
npm.cmd run test:sources -- --public-records
npm.cmd run test:live -- --cold-budget
npm.cmd run test:live -- --quote-refutation
npm.cmd run test:live -- --player-card
```

Run setup before the native and live tests. The native test checks real speech and CPU fallback; use `npm.cmd run test:native -- --expect=Vulkan` to require actual Vulkan transcription. Live tests use fresh [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) profiles, real public X posts, and live web results. On Windows, the default executable path is `%TEMP%\fakeknow-dev-browser\chrome-win64\chrome.exe`; set `FAKEKNOW_CHROME` to the full executable path if it is elsewhere. Reports and screenshots go to `artifacts/`.

The prepared test times the first click after preparation. The independent cold-budget test requires a verified result under two seconds without preparation or a result cache; live conditions can cause that test to fail. The quote-refutation test checks a public clip with a published correction and asserts that both links are available. X tests confirm that Exa is not contacted by default; add `--exa` to explicitly run with the optional service. The standalone `test:sources` includes the optional Exa adapter; use `--public-records` for the independent API checks. See [the architecture notes](ARCHITECTURE.md) for thresholds and [the runtime build notes](runtime/README.md) for Vulkan and shader build prerequisites. Fakeknow is available under the [MIT License](LICENSE).
