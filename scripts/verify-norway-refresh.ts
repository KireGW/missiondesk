import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { refreshWorkspaceStep } from "../src/lib/product/workspace-refresh";
import {
  workspaceSources,
  sourceInitialRequestCost,
} from "../src/lib/product/workspace-pilot-sources";
const ownerFile = process.env.MISSIONDESK_SELECTION_TEST_OWNER_URL_FILE;
const appFile = process.env.MISSIONDESK_SELECTION_TEST_APP_URL_FILE;
const testHost = process.env.MISSIONDESK_SELECTION_TEST_HOST;
if (!ownerFile || !appFile || !testHost)
  throw new Error("Explicit isolated test connections required");
const ownerUrl = readFileSync(ownerFile, "utf8").trim();
const appUrl = readFileSync(appFile, "utf8").trim();
for (const url of [ownerUrl, appUrl])
  assert.equal(new URL(url).hostname, testHost);
assert.equal(
  decodeURIComponent(new URL(appUrl).username),
  "missiondesk_personal_app",
);
const owner = new Pool({ connectionString: ownerUrl, max: 2 }),
  app = new Pool({ connectionString: appUrl, max: 3 });
const active = workspaceSources
  .filter((s) => s.mode !== "paused")
  .sort(
    (a, b) =>
      Number(!!a.newsAdapter) - Number(!!b.newsAdapter) ||
      a.id.localeCompare(b.id),
  );
assert.equal(active.length, 22);
assert.equal(
  active.reduce((n, s) => n + sourceInitialRequestCost(s), 0),
  31,
);
assert.equal(
  active
    .filter((s) => !s.newsAdapter)
    .reduce((n, s) => n + sourceInitialRequestCost(s), 0),
  24,
);
const stamp = randomUUID(),
  day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10),
  originalFetch = globalThis.fetch;
let physical = 0,
  redirectMode = false;
const seenUrls: string[] = [];
const prior = (
  await owner.query(
    "SELECT * FROM product_public_sources WHERE id=ANY($1::text[])",
    [active.map((s) => s.id)],
  )
).rows;
const ids: { account: string; member: string; workspace: string }[] = [];
try {
  assert.equal(
    (
      await owner.query(
        "SELECT count(*)::int AS n FROM product_accounts WHERE auth_subject NOT LIKE 'selection-test:%'",
      )
    ).rows[0].n,
    0,
  );
  for (const source of active)
    await owner.query(
      `INSERT INTO product_public_sources(id,name,feed_url,article_host,language,fetch_mode) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,feed_url=excluded.feed_url,article_host=excluded.article_host,language=excluded.language,fetch_mode=excluded.fetch_mode,last_success_at=NULL`,
      [
        source.id,
        source.name,
        source.feedUrl,
        source.host,
        source.language,
        source.mode,
      ],
    );
  for (let n = 0; n < 2; n++) {
    const account = randomUUID(),
      member = randomUUID(),
      workspace = randomUUID();
    ids.push({ account, member, workspace });
    await owner.query(
      "INSERT INTO product_accounts(id,auth_subject,status) VALUES($1,$2,'active'),($3,$4,'active')",
      [
        account,
        "selection-test:norway-refresh:" + account,
        member,
        "selection-test:norway-refresh:" + member,
      ],
    );
    await owner.query(
      'INSERT INTO product_workspaces(id,slug,home_country,countries,enabled) VALUES($1,$2,\'NO\',\'["MX","NI","CR","GT","HN","SV","BZ"]\',true)',
      [workspace, "norway-refresh-" + workspace],
    );
    for (const id of [account, member])
      await owner.query(
        "INSERT INTO product_workspace_members(workspace_id,account_id,role) VALUES($1,$2,'owner')",
        [workspace, id],
      );
    for (const s of active)
      await owner.query(
        "INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)",
        [workspace, s.id],
      );
  }
  globalThis.fetch = async (raw) => {
    const url = String(raw);
    physical++;
    seenUrls.push(url);
    if (redirectMode)
      return new Response(null, {
        status: 302,
        headers: { location: new URL("/same-host-redirect", url).href },
      });
    if (url.includes("regjeringen.no")) {
      const fixture = JSON.parse(
        readFileSync(
          "scripts/fixtures/norway-source-captures-2026-12-01.json",
          "utf8",
        ),
      );
      const name = url.includes("/en/")
        ? "government-english-news-rss"
        : "government-news-rss";
      return new Response(
        fixture.captures.find((c: { name: string }) => c.name === name).body,
        { headers: { "content-type": "application/rss+xml" } },
      );
    }
    if (url === "https://www.efta.int/media-resources/news?keyword=Mexico")
      return new Response(
        `<main><article><time>${day}</time><h3><a href="/media-resources/news/fixture-${stamp}">EFTA and Mexico trade update</a></h3></article></main>`,
        { headers: { "content-type": "text/html" } },
      );
    if (url.includes("www.efta.int/media-resources/news/fixture-"))
      return new Response(
        `<main><h1>EFTA and Mexico resume modernisation of free trade agreement</h1><time>${day}</time><div class="field-item"><p>Norway and Mexico are resuming EFTA trade negotiations.</p></div></main>`,
        { headers: { "content-type": "text/html" } },
      );
    if (
      url ===
      "https://ustr.gov/about-us/policy-offices/press-office/press-releases"
    )
      return new Response(
        `<ul><li>${day}<a href="/about/policy-offices/press-office/press-releases/2026/test-regional-${stamp}">Mexico trade policy update</a></li><li>${day}<a href="/about/policy-offices/press-office/press-releases/2026/test-general-${stamp}">USTR proposes actions in tariff investigations</a></li></ul>`,
        { headers: { "content-type": "text/html" } },
      );
    if (
      url.includes(
        "ustr.gov/about/policy-offices/press-office/press-releases/2026/test-",
      )
    )
      return new Response(
        `<h1>Official Mexico trade policy update</h1><p>${day}</p><article class="node--type-general"><div class="field--name-body">Norway and Mexico are covered by this official trade policy statement.</div></article>`,
        { headers: { "content-type": "text/html" } },
      );
    const source = active.find(
      (s) => s.feedUrl === url || s.sectionFeedUrls?.includes(url),
    );
    assert.ok(source, "Unregistered fixture URL: " + url);
    if (source.mode === "page")
      return new Response(
        "<main>Official public reference material about the mission monitoring area and current institutional information. This is a synthetic source fixture and not a live page.</main>",
        { headers: { "content-type": "text/html" } },
      );
    return new Response(
      `<rss><channel><item><title>Mexico trade announcement ${stamp}</title><description>Original synthetic source excerpt about Mexico trade policy.</description><link>https://${source.host}/fixture-${stamp}-${encodeURIComponent(url)}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
      { headers: { "content-type": "application/rss+xml" } },
    );
  };
  const first = ids[0];
  let result = await refreshWorkspaceStep(first.account, "NO", app);
  let calls = 1;
  while (result.state === "progress" || result.state === "busy") {
    result = await refreshWorkspaceStep(first.account, "NO", app);
    if (++calls > 30) throw Error("Unbounded refresh steps");
  }
  assert.equal(result.state, "complete");
  assert.equal(result.partial, false);
  assert.equal(
    physical,
    31,
    "Worst initial plan must use exactly 31 physical attempts",
  );
  const run = (
    await owner.query(
      "SELECT * FROM product_workspace_scan_runs WHERE workspace_id=$1",
      [first.workspace],
    )
  ).rows;
  assert.equal(run.length, 1);
  assert.deepEqual(
    run[0].source_ids,
    active.map((s) => s.id),
  );
  assert.equal(
    run[0].report.reduce(
      (n: number, r: { requests?: number }) => n + (r.requests ?? 0),
      0,
    ),
    31,
  );
  const mexicoIds = new Set([
    "el-financiero",
    "el-universal-national",
    "no-mx-reforma",
    "la-jornada-politica",
    "no-mx-el-pais",
    "expansion-mexico",
  ]);
  const mexicoUrls = active
    .filter((s) => mexicoIds.has(s.id))
    .flatMap((s) => [s.feedUrl, ...(s.sectionFeedUrls ?? [])]);
  assert.equal(mexicoUrls.length, 12);
  assert.ok(mexicoUrls.every((url) => seenUrls.includes(url)));
  assert.ok(
    seenUrls
      .slice(0, 24)
      .every(
        (url) =>
          !["regjeringen.no", "efta.int", "ustr.gov"].some((h) =>
            url.includes(h),
          ),
      ),
  );
  const snapshot = JSON.stringify(run[0]);
  for (const account of [first.account, first.member])
    assert.equal(
      (await refreshWorkspaceStep(account, "NO", app)).state,
      "reused",
    );
  assert.equal(physical, 31);
  assert.equal(
    JSON.stringify(
      (
        await owner.query(
          "SELECT * FROM product_workspace_scan_runs WHERE workspace_id=$1",
          [first.workspace],
        )
      ).rows[0],
    ),
    snapshot,
  );
  const dayRows = (
    await owner.query(
      "SELECT published_at,published_date::text,publication_zone FROM product_public_articles WHERE source_id='no-mx-ustr-news' AND url LIKE $1",
      ["%test-%" + stamp],
    )
  ).rows;
  assert.equal(dayRows.length, 2);
  assert.ok(
    dayRows.every(
      (r) =>
        r.published_at === null &&
        r.published_date === day &&
        r.publication_zone === "America/New_York",
    ),
  );
  // A second, independent synthetic workspace verifies persisted redirect/error exhaustion.
  await owner.query(
    "UPDATE product_public_sources SET last_success_at=NULL WHERE id=ANY($1::text[])",
    [active.map((s) => s.id)],
  );
  physical = 0;
  redirectMode = true;
  let failed = await refreshWorkspaceStep(ids[1].account, "NO", app);
  let attempts = 1;
  while (failed.state === "progress" || failed.state === "busy") {
    failed = await refreshWorkspaceStep(ids[1].account, "NO", app);
    if (++attempts > 30) throw Error("Unbounded failed run");
  }
  assert.equal(failed.state, "complete");
  assert.equal(failed.partial, true);
  assert.equal(physical, 33, "Redirects/failures must stop at hard cap");
  const failedRun = (
    await owner.query(
      "SELECT * FROM product_workspace_scan_runs WHERE workspace_id=$1",
      [ids[1].workspace],
    )
  ).rows;
  assert.equal(failedRun.length, 1);
  assert.equal(
    failedRun[0].report.reduce(
      (n: number, r: { requests?: number }) => n + (r.requests ?? 0),
      0,
    ),
    33,
  );
  assert.equal(
    (await refreshWorkspaceStep(ids[1].member, "NO", app)).state,
    "reused",
  );
  assert.equal(physical, 33);
  writeFileSync(
    "reports/norway-refresh-integration.json",
    JSON.stringify(
      {
        isolatedSyntheticDatabase: true,
        actualPostgresDailyRunAndWorker: true,
        logicalSources: 22,
        initialRequests: 31,
        hardRedirectFailureCap: 33,
        mexicanFeedRequestsRetained: 12,
        baselineRequestsBeforeOptionalNews: 24,
        oneRunPerWorkspaceAndMexicoCityDay: true,
        sharedMembersReuseCompletedRun: true,
        sourceDateOnlyEvidenceStoredWithoutClock: true,
        externalSourceCalls: 0,
        modelCalls: 0,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Actual PostgreSQL refresh: 31 initial/33 hard attempts, 12 Mexico feeds retained, date-only storage and shared daily reuse passed.",
  );
} finally {
  globalThis.fetch = originalFetch;
  for (const row of prior)
    await owner.query(
      `UPDATE product_public_sources SET name=$2,feed_url=$3,article_host=$4,language=$5,fetch_mode=$6,last_success_at=$7,last_attempt_at=$8,last_error=$9,truncated=$10,last_content_hash=$11,changed_at=$12 WHERE id=$1`,
      [
        row.id,
        row.name,
        row.feed_url,
        row.article_host,
        row.language,
        row.fetch_mode,
        row.last_success_at,
        row.last_attempt_at,
        row.last_error,
        row.truncated,
        row.last_content_hash,
        row.changed_at,
      ],
    );
  await app.end();
  await owner.end();
}
