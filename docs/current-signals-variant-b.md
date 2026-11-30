# Current signals: variant B

Only `addWorkspaceFeed` calls the presentation builder. It retains `feed.items` and the original selected SQL window, and reads an additional, separate pool of at most 1,000 recent `held/review_needed` news candidates. The same membership, subscribed source, content hash, policy and seven-day window apply. Recovery is restricted to substantial job losses, widespread border-system disruptions and affirmative judicial decisions about rights. This bounded pool can omit older held candidates if more than 1,000 qualify.

The reviewed relevance rules act on copies used by Current signals. Routine training, local checkpoint traffic and preventive crop-pest cooperation are suppressed unless the existing protection criteria apply. Rules do not assign country weights or quotas. Existing ranking, age adjustment, diversity and general deduplication then select the plan-sized list. Cached copies cannot restore an explicitly suppressed URL.

No migrations, new source calls, AI/LLM calls or assessment writes are involved. Collection, persisted assessments, search and selection/document stores do not import the new modules. Prioritized and Meeting brief resolve original material independently of Current signals; a saved routine item remains available there.

Verification commands (from the repository root):

```sh
node --no-warnings --experimental-strip-types --experimental-loader ./scripts/node-ts-loader.mjs scripts/shadow-selection-relevance.ts --v2
node --no-warnings --experimental-strip-types --experimental-loader ./scripts/node-ts-loader.mjs scripts/smoke-current-signals-b.ts
```

The frozen public corpus contains 286 articles. B reproduces the reviewed 30-item order exactly, retains all seven specifically reviewed important Belize stories, removes three Belize routines, and recovers two material Costa Rica stories. Sixty positive/negative cases replay across all seven monitored countries and both home profiles (840 checks); these are regression controls, not a guarantee of perfect classification on future text. The reviewed v2 source, expected output and baseline module hashes are frozen in `scripts/fixtures/selection-relevance-reviewed-v2.json`.

`scripts/verify-current-signals-b.ts` requires explicit owner/app connection files and an expected host for a schema-only test database containing only `selection-test:` accounts. It exercises the actual feed API, scoped SQL, admission failures, search, stored documents, review baseline and React dashboard. The existing personal-selections, current-review and meeting-brief verifiers additionally cover reload/new verified session, RLS, concurrent writes, failure rollback and print markup. Identity fixtures substitute for manual Auth0 browser login. No real accounts are seeded or modified by these tests.
