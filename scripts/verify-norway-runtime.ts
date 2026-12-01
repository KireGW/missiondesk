import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import {
  evaluateCandidate,
  type WorkspacePolicy,
} from "../src/lib/product/workspace-candidates";
import {
  workspaceArticleToItem,
  type WorkspaceArticleRow,
} from "../src/lib/product/workspace-items";
import { workspaceRank } from "../src/lib/product/workspace-assessment";
import {
  selectBalancedWorkspaceItems,
  canonicalSignalUrl,
} from "../src/lib/product/workspace-selection";
import { buildWorkspaceCurrentSignals } from "../src/lib/product/current-signals-feed";
import {
  parseGovernmentNewsFeed,
  parseEftaArticle,
  parseUstrArticle,
  sourceRoutes,
  freshness,
  type SourceCandidate,
} from "../src/lib/product/norway-news";
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
interface Row extends Omit<WorkspaceArticleRow, "published_at"> {
  published_at: string | null;
  status?: string;
  reason?: string;
  fetched_at?: string;
}
interface Snapshot {
  now: string;
  policy: WorkspacePolicy;
  rows: Row[];
  expectedCurrent?: Array<{ id: string; url: string }>;
}
interface Ref {
  id: string;
  url: string;
  title: string;
  excerpt: string;
  publishedAt: string | null;
  publishedDate: string | null;
  datePrecision: string;
  asOf: string;
  countries: string[];
  norwayEvidence: string;
  label: string;
  split: string;
  eventGroup: string;
  stage: string;
  evidenceBasis: string;
}
const files = [
  "scripts/fixtures/current-signals-2026-11-12.json",
  "scripts/fixtures/selection-relevance-2026-11-29.json",
  "scripts/fixtures/current-mexico-recall-2026-11-30.json",
  "scripts/fixtures/norway-selection-2026-12-01.json",
];
const snapshots = files.map((file) => ({ file, ...read(file) })) as Array<
  Snapshot & { file: string }
>;
const reference = read(
  "scripts/fixtures/norway-reference-reviewed-2026-12-01.json",
) as { cases: Ref[] };
const captures = read(
  "scripts/fixtures/norway-source-captures-2026-12-01.json",
) as {
  captures: Array<{ name: string; url: string; body: string; at: string }>;
};
const capture = (name: string) => {
  const c = captures.captures.find((c) => c.name === name);
  assert.ok(c);
  return c;
};
const gov = parseGovernmentNewsFeed(
  capture("government-english-news-rss").body,
  sourceRoutes.governmentEn,
).items;
const newSources = [
  ...gov.filter((c) => c.countries.length),
  ...["efta-mexico-statement", "efta-parliamentarians"].map((n) =>
    parseEftaArticle(capture(n).body, capture(n).url),
  ),
  parseUstrArticle(
    capture("ustr-norway-mexico").body,
    capture("ustr-norway-mexico").url,
  ),
];
function localMidnight(date: string, zone: string) {
  const target = Date.parse(date + "T00:00:00Z");
  let t = target;
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(
      fmt.formatToParts(t).map((p) => [p.type, p.value]),
    );
    t +=
      target -
      Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  }
  return t;
}
function bounds(date: string, host: string) {
  const zone =
    host === "ustr.gov"
      ? "America/New_York"
      : host === "www.efta.int"
        ? "Europe/Zurich"
        : "Europe/Oslo";
  const next = new Date(Date.parse(date + "T00:00:00Z") + 86400000)
    .toISOString()
    .slice(0, 10);
  return [localMidnight(date, zone), localMidnight(next, zone) - 1];
}
function sourceRow(c: SourceCandidate, side: 0 | 1 = 0): Row {
  const time = c.publishedAt
    ? Date.parse(c.publishedAt)
    : bounds(c.publishedDate!, new URL(c.url).hostname)[side];
  return {
    id: c.id,
    source_id: "shadow-norway-" + c.publisher,
    name: c.publisher,
    language: c.language,
    title: c.title,
    excerpt: c.excerpt,
    url: c.url,
    published_at: new Date(time).toISOString(),
    countries: c.countries,
    content_kind: "news",
    score: null,
  };
}
const policy: WorkspacePolicy = {
  id: "shadow-workspace",
  homeCountry: "NO",
  countries: ["MX", "NI", "CR", "GT", "HN", "SV", "BZ"],
};
function decide(r: Row, now: number): Row {
  const d = evaluateCandidate(
    {
      id: r.id,
      sourceId: r.source_id ?? "",
      url: r.url,
      title: r.title,
      excerpt: r.excerpt,
      publishedAt: r.published_at,
      countries: r.countries,
      contentHash: "offline",
      contentKind: r.content_kind,
    },
    policy,
    now,
  );
  return { ...r, ...d };
}
const itemCache = new WeakMap<Row, ReturnType<typeof workspaceArticleToItem>>();
const item = (r: Row) => {
  const existing = itemCache.get(r);
  if (existing) return existing;
  const value = workspaceArticleToItem(
    { ...r, published_at: r.published_at ? new Date(r.published_at) : null },
    policy,
  );
  itemCache.set(r, value);
  return value;
};
function input(rows: Row[], now: number, limit = 30) {
  const recent = (r: Row) =>
    r.published_at &&
    Date.parse(r.published_at) > now - 7 * 86400000 &&
    Date.parse(r.published_at) <= now + 300000;
  const selected = rows
    .filter(
      (r) =>
        recent(r) &&
        (r.status ?? ((r.score ?? 0) >= 45 ? "selected" : "held")) ===
          "selected",
    )
    .sort(
      (a, b) =>
        workspaceRank(b.score ?? 0, b.published_at!, now) -
          workspaceRank(a.score ?? 0, a.published_at!, now) ||
        Date.parse(b.published_at!) - Date.parse(a.published_at!) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 90);
  const review = rows
    .filter(
      (r) =>
        recent(r) &&
        (r.status ?? ((r.score ?? 0) >= 45 ? "selected" : "held")) === "held" &&
        ["review_needed", "country_uncertain_or_outside"].includes(
          r.reason ?? "review_needed",
        ) &&
        r.content_kind === "news",
    )
    .sort(
      (a, b) =>
        Date.parse(b.published_at!) - Date.parse(a.published_at!) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 1000);
  return {
    selected: selectBalancedWorkspaceItems(
      selected.map(item),
      policy,
      selected.length,
      now,
    ),
    reviewNeeded: review.map(item),
    legacy: [],
    policy,
    limit,
    now,
    sourceIds: new Map(
      rows.map((r) => ["workspace:" + r.id, r.source_id ?? ""]),
    ),
    reviewReasons: new Map(
      review.map((r) => ["workspace:" + r.id, r.reason ?? "review_needed"]),
    ),
  };
}

const expected = read("scripts/fixtures/norway-current-reviewed.json") as {
  periods: Array<{
    asOf: string;
    results: Array<{ items: Array<{ url: string; score: number }> }>;
  }>;
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  throw Error("No external calls in runtime replay");
};
try {
  const results = [];
  for (const snapshot of snapshots) {
    const now = Date.parse(snapshot.now),
      known = new Set(snapshot.rows.map((r) => r.url)),
      supplement = newSources.filter((c) => freshness(c, now) === "fresh");
    const extra = supplement
      .map((c) => decide(sourceRow(c), now))
      .filter((r) => !known.has(r.url));
    const data = input([...snapshot.rows, ...extra], now);
    for (const c of supplement.filter(
      (c) => c.norwayEvidence === "efta_member_relation",
    ))
      data.sourceIds.set("workspace:" + c.id, "no-mx-efta");
    const before = JSON.stringify([...snapshot.rows, ...extra]);
    const actual = buildWorkspaceCurrentSignals(data),
      wanted = expected.periods.find((p) => p.asOf === snapshot.now)!.results[2]
        .items;
    assert.deepEqual(
      actual.map((i) => ({ url: i.source_url, score: i.workspace_relevance })),
      wanted.map((i) => ({ url: i.url, score: i.score })),
      "Production integration differs from approved shadow: " + snapshot.now,
    );
    assert.equal(JSON.stringify([...snapshot.rows, ...extra]), before);
    results.push({
      asOf: snapshot.now,
      count: actual.length,
      exactApprovedOrderAndScores: true,
    });
  }
  writeFileSync(
    "reports/norway-runtime-replay.json",
    JSON.stringify(
      { periods: results, noExternalCalls: true, originalRowsUnchanged: true },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Production Current signals exactly matches approved v2.1 order and scores across all four snapshots.",
  );
} finally {
  globalThis.fetch = originalFetch;
}
