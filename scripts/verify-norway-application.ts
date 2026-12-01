import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mock } from "node:test";
import { Pool } from "pg";
import { JSDOM } from "jsdom";
import {
  publicCandidate,
  evaluateCandidate,
  workspacePolicyKey,
} from "../src/lib/product/workspace-candidates";
import { publicationInstant } from "../src/lib/product/publication-date";
import { selectBalancedWorkspaceItems } from "../src/lib/product/workspace-selection";
import { workspaceArticleToItem } from "../src/lib/product/workspace-items";
import {
  searchWorkspace,
  parseWorkspaceSearch,
} from "../src/lib/product/workspace-search";
import { getPersonalSelections } from "../src/lib/product/selections-store";
import {
  initializeCurrentReview,
  getCurrentReview,
} from "../src/lib/product/current-review-store";
import { personalDate } from "../src/lib/product/messages";
import type { PersonalFeed } from "../src/lib/product/feed";
import type { PersonalSelections } from "../src/lib/product/selections";
import type { PersonalPreferences } from "../src/lib/product/profiles";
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
  app = new Pool({ connectionString: appUrl, max: 3 }),
  oldFetch = globalThis.fetch,
  savedEnv = { ...process.env };
const nodeAt = (p: string) => pathToFileURL(resolve(p));
const sessions = new AsyncLocalStorage<string | null>();
const inSession = <T>(subject: string | null, work: () => T) =>
  sessions.run(subject, work);
const prefs: PersonalPreferences = {
    homeCountry: "NO",
    targetCountry: "MX",
    language: "en",
    contentLanguage: "original",
  },
  origin = "http://localhost:3001",
  marker = "releaseprobe" + randomUUID().replaceAll("-", ""),
  account = randomUUID(),
  other = randomUUID(),
  workspace = randomUUID(),
  privateWorkspace = randomUUID(),
  source = "probe-" + account,
  privateSource = "probe-" + other,
  subject = "selection-test:norway-api:" + account,
  otherSubject = "selection-test:norway-api:" + other;
Object.assign(process.env, {
  DATABASE_URL: appUrl,
  MISSIONDESK_ACCESS_MODE: "personal",
  MISSIONDESK_WORKSPACE_PILOT: "true",
  MISSIONDESK_WORKSPACE_REFRESH: "false",
  APP_BASE_URL: origin,
});
const now = Date.now(),
  day = new Date(now - 2 * 86400000).toISOString().slice(0, 10),
  policy = {
    id: workspace,
    homeCountry: "NO" as const,
    countries: ["MX", "NI", "CR", "GT", "HN", "SV", "BZ"] as const,
  };
const definitions = [
  {
    key: "held",
    title:
      "Honduras objeta arbitraje de $300 millones promovido por sociedades extranjeras",
    excerpt:
      "Dos sociedades registradas en el extranjero reclaman contra Honduras por una disputa de inversión.",
    dateOnly: false,
  },
  {
    key: "doping",
    title:
      "Israel Reyes y las sanciones que podría enfrentar por resultar positivo en el control antidopaje",
    excerpt:
      "El futbolista mexicano se encuentra en el ojo del huracán luego de resultar positivo en el control antidopaje previo a la Copa del Mundo.",
    dateOnly: false,
  },
  {
    key: "day",
    title: "Trade authority publishes manufacturing policy determination",
    excerpt:
      "No determinations have been made yet for Mexico or Norway in this specific trade investigation.",
    dateOnly: true,
  },
  ...Array.from({ length: 32 }, (_, i) => ({
    key: "context" + i,
    title: "Mexico public finance report " + i,
    excerpt:
      "The ministry reports national tax receipts and economic budget data.",
    dateOnly: false,
  })),
];
const rows = definitions.map((d, index) => {
  const p = publicCandidate(
    {
      sourceId: source,
      url: "https://fixture.example/" + marker + "/" + d.key,
      title: d.title,
      excerpt: d.excerpt + " " + marker,
      publishedAt: d.dateOnly
        ? null
        : new Date(now - index * 60000).toISOString(),
      contentKind: "news",
    },
    "fixture.example",
  );
  const date = {
    published_at: p.publishedAt ? new Date(p.publishedAt) : null,
    published_date: d.dateOnly ? day : null,
    publication_zone: d.dateOnly ? "America/New_York" : null,
  };
  const decision = evaluateCandidate(
    { ...p, publishedAt: publicationInstant(date)?.toISOString() ?? null },
    policy,
    now,
  );
  return {
    ...d,
    ...p,
    ...date,
    ...decision,
    name: "Fixture source",
    language: "en",
    source_id: source,
    content_kind: "news" as const,
  };
});
const held = rows[0],
  doping = rows[1],
  dated = rows[2];
assert.equal(held.score, 42);
assert.equal(held.status, "held");
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/link" ? "next/link.js" : specifier,
      context,
    );
  },
});
try {
  assert.equal(
    (
      await owner.query(
        "SELECT count(*)::int AS n FROM product_accounts WHERE auth_subject NOT LIKE 'selection-test:%'",
      )
    ).rows[0].n,
    0,
  );
  for (const [a, s, w, src] of [
    [account, subject, workspace, source],
    [other, otherSubject, privateWorkspace, privateSource],
  ]) {
    await owner.query(
      "INSERT INTO product_accounts(id,auth_subject,status) VALUES($1,$2,'active')",
      [a, s],
    );
    await owner.query(
      "INSERT INTO product_account_preferences(account_id,home_country,target_country,language,content_language) VALUES($1,'NO','MX','en','original')",
      [a],
    );
    await owner.query(
      "INSERT INTO product_workspaces(id,slug,home_country,countries,enabled) VALUES($1,$2,'NO',$3::jsonb,true)",
      [w, "api-" + w, JSON.stringify(policy.countries)],
    );
    await owner.query(
      "INSERT INTO product_workspace_members(workspace_id,account_id,role) VALUES($1,$2,'owner')",
      [w, a],
    );
    await owner.query(
      "INSERT INTO product_public_sources(id,name,feed_url,article_host,language,fetch_mode) VALUES($1,'Fixture source','https://fixture.example/feed','fixture.example','en','rss')",
      [src],
    );
    await owner.query(
      "INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)",
      [w, src],
    );
  }
  for (const r of rows) {
    await owner.query(
      `INSERT INTO product_public_articles(id,source_id,url,title,excerpt,published_at,published_date,publication_zone,countries,content_hash,content_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,'news')`,
      [
        r.id,
        source,
        r.url,
        r.title,
        r.excerpt,
        r.published_at,
        r.published_date,
        r.publication_zone,
        JSON.stringify(r.countries),
        r.contentHash,
      ],
    );
    await owner.query(
      "INSERT INTO product_workspace_candidates(workspace_id,article_id,content_hash,policy_key,status,score,reason) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        workspace,
        r.id,
        r.contentHash,
        workspacePolicyKey(policy),
        r.status,
        r.score,
        r.reason,
      ],
    );
  }
  const fingerprint = async () => {
    const result: Record<string, unknown> = {};
    for (const t of [
      "product_public_articles",
      "product_workspace_candidates",
      "product_workspace_scan_runs",
      "product_usage",
    ])
      result[t] = (
        await owner.query(
          `SELECT count(*)::int AS n,md5(string_agg(md5(to_jsonb(v)::text),'' ORDER BY md5(to_jsonb(v)::text))) AS hash FROM ${t} v`,
        )
      ).rows[0];
    return result;
  };
  const before = await fingerprint();
  mock.module(nodeAt("src/lib/product/auth.ts"), {
    namedExports: {
      getPersonalIdentity: async () =>
        sessions.getStore() ? { subject: sessions.getStore()! } : null,
    },
  });
  mock.module(nodeAt("src/lib/product/feed-store.ts"), {
    namedExports: {
      getPersonalFeed: async () => ({
        items: [],
        briefings: [],
        activeSourceCount: 0,
        updates: {},
      }),
    },
  });
  globalThis.fetch = async () => {
    throw Error("No external calls permitted in application verification");
  };
  const feedApi = await import("../src/app/api/personal/feed/route"),
    selectionApi = await import("../src/app/api/personal/selections/route");
  assert.equal((await inSession(null, () => feedApi.GET())).status, 401);
  const response = await inSession(subject, () => feedApi.GET());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const feed = (await response.json()) as PersonalFeed;
  const current = feed.currentItems ?? feed.items;
  assert.ok(
    current.some(
      (i) => i.id === "workspace:" + held.id && i.workspace_relevance === 64,
    ),
  );
  assert.ok(!current.some((i) => i.id === "workspace:" + doping.id));
  assert.ok(current.some((i) => i.id === "workspace:" + dated.id));
  assert.equal(current.length, 30);
  const selected = rows
    .filter((r) => r.status === "selected")
    .map((r) => workspaceArticleToItem(r, policy));
  const expected = selectBalancedWorkspaceItems(
    selected,
    policy,
    selected.length,
    Date.now(),
  ).slice(0, 30);
  assert.deepEqual(
    feed.items,
    JSON.parse(JSON.stringify(expected)),
    "Original feed items/order/scores unchanged",
  );
  assert.deepEqual(
    await (await inSession(subject, () => feedApi.GET())).json(),
    { ...feed, preferences: prefs },
    "New verified identity request/reload reproduces feed",
  );
  for (const r of [held, doping, dated]) {
    const page = await searchWorkspace(
      account,
      "NO",
      "free",
      parseWorkspaceSearch({ query: marker + " " + r.key })!,
      app,
    );
    let found = page.items.find((i) => i.id === "workspace:" + r.id);
    if (!found) {
      const direct = await searchWorkspace(
        account,
        "NO",
        "free",
        parseWorkspaceSearch({ query: '"' + r.title + '"' })!,
        app,
      );
      found = direct.items.find((i) => i.id === "workspace:" + r.id);
    }
    assert.ok(found, "Search must retain original material");
    assert.equal(found.workspace_relevance, r.score);
    assert.equal(found.workspace_selection, r.status);
    if (r.dateOnly) {
      assert.equal(found.published_date, day);
      assert.equal(found.published_at, publicationInstant(r)!.toISOString());
    }
  }
  assert.deepEqual(
    await fingerprint(),
    before,
    "Feed/search cannot change base decisions or engine material",
  );
  const patch = async (body: unknown) => {
    const result = await inSession(subject, () =>
      selectionApi.PATCH(
        new Request(origin + "/api/personal/selections", {
          method: "PATCH",
          headers: {
            origin,
            "content-type": "application/json",
            "x-selection-account": account,
          },
          body: JSON.stringify(body),
        }),
      ),
    );
    assert.equal(result.status, 200);
    return (await result.json()) as PersonalSelections;
  };
  for (const r of [held, doping, dated]) {
    await patch({
      kind: "priority",
      itemId: "workspace:" + r.id,
      selected: true,
    });
    await patch({
      kind: "meeting",
      itemId: "workspace:" + r.id,
      selected: true,
    });
  }
  let selections = (await (
    await inSession(subject, () => selectionApi.GET())
  ).json()) as PersonalSelections;
  selections = await patch({
    kind: "meeting",
    details: { title: "Norway collection verification", date: "2026-12-01" },
    revision: selections.revision,
  });
  selections = await patch({
    kind: "meeting",
    move: { itemId: "workspace:" + dated.id, direction: "up" },
    revision: selections.revision,
  });
  assert.deepEqual(selections.meeting, [
    "workspace:" + held.id,
    "workspace:" + dated.id,
    "workspace:" + doping.id,
  ]);
  assert.equal(
    selections.retained["workspace:" + held.id].workspace_relevance,
    held.score,
  );
  assert.equal(
    selections.retained["workspace:" + dated.id].published_date,
    day,
  );
  const reload = await (
    await inSession(subject, () => selectionApi.GET())
  ).json();
  assert.deepEqual(
    reload,
    selections,
    "Selections, title/date/order survive reload/new identity request",
  );
  const otherSelections = (await (
    await inSession(otherSubject, () => selectionApi.GET())
  ).json()) as PersonalSelections;
  assert.deepEqual(otherSelections.priorities, []);
  assert.deepEqual(otherSelections.meeting, []);
  const review = await initializeCurrentReview(
    account,
    prefs,
    "free",
    current.map((i) => i.id),
    app,
  );
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: origin,
  });
  for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, name, {
      value,
      writable: true,
      configurable: true,
    });
  const React = await import("react"),
    { createRoot } = await import("react-dom/client");
  mock.module(nodeAt("node_modules/next/link.js"), {
    defaultExport: ({ children }: { children: import("react").ReactNode }) =>
      React.createElement("span", null, children),
  });
  mock.module(nodeAt("src/components/product/BrandLogo.tsx"), {
    namedExports: {
      BrandLogo: () => React.createElement("span", null, "MissionDesk"),
    },
  });
  mock.module(nodeAt("src/components/product/ProductFooter.tsx"), {
    namedExports: { ProductFooter: () => null },
  });
  globalThis.fetch = async (raw) => {
    assert.equal(String(raw), "/api/personal/selections");
    return inSession(subject, () => selectionApi.GET());
  };
  const { PersonalDashboard } =
      await import("../src/components/product/PersonalDashboard"),
    container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  await React.act(async () =>
    root.render(
      React.createElement(PersonalDashboard, {
        initialFeed: feed,
        initialPreferences: prefs,
        plan: "free",
        selectionAccountId: account,
        initialSelections: selections,
        initialCurrentReview: review,
      }),
    ),
  );
  const tab = async (label: string) =>
    React.act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>("nav button")]
        .find((b) => b.textContent?.includes(label))!
        .click();
    });
  await tab("Prioritized");
  assert.equal(container.querySelectorAll("article").length, 3);
  await tab("Meeting brief");
  assert.deepEqual(
    [...container.querySelectorAll("article h3")].map((e) => e.textContent),
    [held.title, dated.title, doping.title],
  );
  assert.equal(
    container.querySelector(".missiondesk-print-title")?.textContent,
    "Norway collection verification",
  );
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="meeting-date"]')!
      .value,
    "2026-12-01",
  );
  const dayArticle = [...container.querySelectorAll("article")].find(
    (a) => a.querySelector("h3")?.textContent === dated.title,
  )!;
  assert.equal(dayArticle.querySelector("time")?.getAttribute("datetime"), day);
  assert.equal(
    dayArticle.querySelector("time")?.textContent,
    personalDate(publicationInstant(dated)!.toISOString(), "en", day),
  );
  assert.ok(!dayArticle.querySelector("time")!.textContent!.includes(":"));
  await React.act(async () => root.unmount());
  dom.window.close();
  assert.deepEqual(
    await getPersonalSelections(account, prefs, "free", app),
    selections,
  );
  assert.deepEqual(await getCurrentReview(account, app), review);
  assert.deepEqual(await fingerprint(), before);
  // Archived day-only material falls back to its account bookmark without losing precision.
  await owner.query(
    "UPDATE product_public_articles SET published_date=$2 WHERE id=$1",
    [dated.id, new Date(now - 9 * 86400000).toISOString().slice(0, 10)],
  );
  const fallback = await getPersonalSelections(account, prefs, "free", app);
  assert.ok(fallback.bookmarkOnlyIds.includes("workspace:" + dated.id));
  assert.equal(fallback.retained["workspace:" + dated.id].published_date, day);
  assert.deepEqual(fallback.meetingBrief, selections.meetingBrief);
  assert.deepEqual(fallback.meeting, selections.meeting);
  writeFileSync(
    "reports/norway-application-integration.json",
    JSON.stringify(
      {
        isolatedSyntheticDatabase: true,
        actualApiSqlAndDashboard: true,
        currentOnlyRecoveryAndFiltering: true,
        originalFeedItemsAndScoresUnchanged: true,
        searchRetainsOriginalScoresStatusesAndDayPrecision: true,
        prioritizedAndMeetingPersistPerAccount: true,
        reloadAndNewVerifiedIdentityRequest: true,
        meetingTitleDateOrderAndPrintMarkup: true,
        noInventedClockForDayOnlySources: true,
        archivedBookmarkPreservesDayPrecision: true,
        engineFingerprintsUnchangedByApplicationReadsAndSelections: true,
        reviewStatePreserved: true,
        externalCalls: 0,
        manualAuth0BrowserLogin: false,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Actual API/SQL/dashboard: Current-only changes, unchanged base/search, account persistence, meeting print and day-only bookmark precision passed.",
  );
} finally {
  globalThis.fetch = oldFetch;
  mock.restoreAll();
  hook.deregister();
  const { getProductPool } = await import("../src/lib/product/store");
  await getProductPool().end();
  await app.end();
  await owner.end();
  for (const k of [
    "DATABASE_URL",
    "MISSIONDESK_ACCESS_MODE",
    "MISSIONDESK_WORKSPACE_PILOT",
    "MISSIONDESK_WORKSPACE_REFRESH",
    "APP_BASE_URL",
  ])
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
}
