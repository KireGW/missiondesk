# Reviewed Norway collection and Current signals

Released to `https://missiondesk-pilot.vercel.app` on 1 December 2026, from `ba91e1b`. The exact staged production build was promoted; the main MissionDesk deployment was not changed.

The approved v2.1 selection runs only on Current signals copies. Mexico keeps the 45 threshold and an 8-point ranking preference; other monitored countries keep the 60 threshold. Text-evidenced bilateral Mexico/home-country material has a separate 12-point ranking preference. Institutional recovery, sports/quiet-season exclusions and agreement coverage staging use the reviewed rules. Original candidate assessments and the original feed items remain unchanged. No AI/LLM calls are added.

Norway collection adds the reviewed Norwegian government news feeds, EFTA news and USTR news adapters. All 12 Mexican feed requests remain in the plan. Existing sources are attempted before optional official-news adapters: at most 31 initial requests, with the existing hard ceiling of 33 including redirects/errors. All accounts in the workspace still share one Mexico City daily run. The completed 1 December run was preserved, so new collection begins with the next permitted daily refresh; Current selection changes apply on page reload.

EFTA/USTR articles that only publish a date retain that date and publisher time zone separately. The original timestamp remains NULL. A civil-day boundary supports existing retrieval/ranking, and the display and saved bookmarks retain day precision without inventing a publication time. The schema change is additive and runs explicitly through `scripts/deploy-norway-news.ts`, never through a web request.

Verification:

- Actual production selector exactly matches approved order and scores in all four frozen periods. All 210 controls, 17 event pairs and 12 guards pass, including protected responses and separate event stages.
- Real PostgreSQL worker tests confirm the 31/33 budget, preserved Mexican feeds, source ordering, shared daily-run reuse and original day-only storage.
- Actual API/SQL/dashboard tests confirm Current-only recovery/filtering, original feed ordering and scores, search access to original material, and per-account Prioritized/Meeting brief persistence. Meeting title/date/order, print markup and archived day-only bookmarks pass.
- Existing account selection, Current review and Meeting brief suites pass. Tests use synthetic verified identity fixtures; a manual Auth0 user login was not performed.
- A read-only check against pilot data returns 30 Current signals, including 23 Mexico items and a Mexico item first. Production fingerprints confirm no modifications to existing articles, base decisions, saved account material, search usage or the completed daily run.
- TypeScript and targeted ESLint pass with no errors (three existing navigation warnings). Vercel production build, protected-stage HTTP checks and canonical login checks pass. No error log records were found for the deployment in the inspected 15-minute window.

The four historical replays contain 30, 29, 24 and 30 signals; the selection does not fill empty places with material below the relevance threshold. Historical source supplementation is a publication-time counterfactual, not a claim that those sources had actually been collected in earlier runs.

Machine-readable evidence: `reports/norway-release-verification.json`, `reports/norway-runtime-replay.json`, `reports/norway-runtime-controls.json`, `reports/norway-refresh-integration.json`, `reports/norway-application-integration.json`, `reports/norway-account-test-results.json`, `reports/norway-production-verification.json` and `reports/norway-live-read-verification.json`. The deployed 180-file source is recorded in `reports/norway-source-manifest.json`.

Reproduction: use Node 22 with the existing `scripts/node-ts-loader.mjs`. Run `scripts/verify-norway-runtime.ts` and `scripts/smoke-norway-controls.ts` with `--experimental-strip-types --experimental-loader ./scripts/node-ts-loader.mjs`. Database integration scripts additionally require explicit `MISSIONDESK_SELECTION_TEST_OWNER_URL_FILE`, `MISSIONDESK_SELECTION_TEST_APP_URL_FILE` and `MISSIONDESK_SELECTION_TEST_HOST`, reject non-test accounts, and require `--experimental-test-module-mocks` for application tests. Run database suites sequentially in an isolated synthetic database. Release operations require the guarded personal pilot configuration and `MISSIONDESK_RELEASE_AUDIT_DIR` containing the private before snapshot.
