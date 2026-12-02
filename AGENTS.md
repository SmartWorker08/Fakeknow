# Fakeknow

- Read ARCHITECTURE.md before changing the pipeline. Keep DOM integration, media, transcription, online search and evidence matching separate.
- No local interview database and no hardcoded answers. A result must be derived from the analyzed audio and an actual source returned by the online search.
- No fake or mocked integration data. Run `npm run check`, `npm run build` and `npm run test:live` after relevant changes. Use real public X posts and live sources in a fresh Chrome for Testing profile. Report genuine failures and distinguish tests run from tests not run.
- Never infer “fake” from insufficient evidence, a failed search, a network error or a model score. A transcript match is not audio/video authenticity.
- Do not upload audio, initiate playback, bypass consent/challenge pages or use a personal browser profile for automated extension installation.
- Add user-visible error messages and document limits. Do not silently disable a failing assertion or use per-clip product rules to pass a test.
- Keep extension UI, source comments, diagnostics, and documentation in English. Preserve source quotations in their original language.
- Also run `npm run test:live -- --prepared` after changing the pipeline or timing. Measure cold analysis, prepared first-click reveal, and repeat-cache hits separately. Preparation stays opt-in; it must not lower the evidence threshold.
