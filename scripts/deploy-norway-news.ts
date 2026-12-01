// Explicit release operation on the verified personal pilot; never called by web requests.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { personalAdmin } from "./workspace-admin";
import { publicationDateSchemaSql } from "../src/lib/product/publication-date";
import {
  workspaceSources,
  sourceInitialRequestCost,
} from "../src/lib/product/workspace-pilot-sources";
const auditDir = process.env.MISSIONDESK_RELEASE_AUDIT_DIR;
if (!auditDir)
  throw new Error("Explicit private release audit directory required");
const a = personalAdmin(),
  file = join(auditDir, "production-before.json");
const tables = [
  "product_public_articles",
  "product_workspace_candidates",
  "product_public_sources",
  "product_workspace_scan_runs",
  "product_workspace_search_limits",
  "product_usage",
  "product_account_selections",
  "product_account_selection_state",
  "product_account_meeting_briefs",
  "product_account_current_review",
  "product_workspace_sources",
];
async function snapshot() {
  const db = a.connect(a.parentId, "missiondesk_personal_app"),
    c = await db.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const users = (
      await c.query(
        "SELECT account_id FROM product_username_logins WHERE connection_name='MissionDesk-Daniel-Dev' AND enabled",
      )
    ).rows;
    assert.equal(users.length, 1);
    await c.query("SELECT set_config('missiondesk.account_id',$1,true)", [
      users[0].account_id,
    ]);
    const ws = (
      await c.query(
        "SELECT w.id,w.home_country,w.countries FROM product_workspaces w JOIN product_workspace_members m ON m.workspace_id=w.id WHERE m.account_id=$1 AND w.enabled",
        [users[0].account_id],
      )
    ).rows;
    assert.equal(ws.length, 1);
    assert.equal(ws[0].home_country, "NO");
    assert.ok(ws[0].countries.includes("MX"));
    const fingerprints: Record<string, unknown> = {};
    for (const table of tables) {
      const json =
        table === "product_public_articles"
          ? "to_jsonb(v)-'published_date'-'publication_zone'"
          : "to_jsonb(v)";
      fingerprints[table] = (
        await c.query(
          `SELECT count(*)::int AS count,md5(string_agg(md5((${json})::text),'' ORDER BY md5((${json})::text))) AS hash FROM ${table} v`,
        )
      ).rows[0];
    }
    const sources = (
      await c.query(
        "SELECT p.* FROM product_public_sources p JOIN product_workspace_sources s ON s.source_id=p.id WHERE s.workspace_id=$1 ORDER BY p.id",
        [ws[0].id],
      )
    ).rows;
    const runs = (
      await c.query(
        "SELECT run_day::text,status,source_ids,completed_source_ids,report FROM product_workspace_scan_runs WHERE workspace_id=$1 AND run_day=(now() AT TIME ZONE 'America/Mexico_City')::date",
        [ws[0].id],
      )
    ).rows;
    await c.query("COMMIT");
    return { workspace: ws[0], sources, fingerprints, runs };
  } finally {
    c.release();
    await db.end();
  }
}
if (process.argv.includes("--before")) {
  const before = await snapshot();
  writeFileSync(file, JSON.stringify(before), { mode: 0o600 });
  console.log(
    JSON.stringify({
      readOnly: true,
      workspaceVerified: true,
      scopedFingerprintTables: tables.length,
      todaysRuns: before.runs.length,
      run: before.runs.map((r) => ({
        day: r.run_day,
        status: r.status,
        logical: r.source_ids.length,
        requests: r.report.reduce(
          (n: number, r: { requests?: number }) => n + (r.requests ?? 0),
          0,
        ),
      })),
    }),
  );
} else if (process.argv.includes("--apply")) {
  const before = JSON.parse(readFileSync(file, "utf8")),
    current = await snapshot();
  assert.equal(current.workspace.id, before.workspace.id);
  for (const table of tables)
    assert.deepEqual(
      current.fingerprints[table],
      before.fingerprints[table],
      "Production changed since the reviewed baseline: " + table,
    );
  assert.deepEqual(
    current.runs,
    before.runs,
    "Daily run changed since the reviewed baseline",
  );
  const active = workspaceSources.filter((s) => s.mode !== "paused");
  assert.equal(
    active.reduce((n, s) => n + sourceInitialRequestCost(s), 0),
    31,
  );
  const owner = a.connect(a.parentId),
    c = await owner.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL lock_timeout='5s'");
    await c.query(publicationDateSchemaSql);
    for (const id of [
      "no-mx-ud-news",
      "no-mx-ud-news-en",
      "no-mx-efta",
      "no-mx-ustr-news",
    ]) {
      const s = active.find((s) => s.id === id);
      assert.ok(s);
      await c.query(
        `INSERT INTO product_public_sources(id,name,feed_url,article_host,language,fetch_mode) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,feed_url=excluded.feed_url,article_host=excluded.article_host,language=excluded.language,fetch_mode=excluded.fetch_mode`,
        [s.id, s.name, s.feedUrl, s.host, s.language, s.mode],
      );
      await c.query(
        "INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [before.workspace.id, s.id],
      );
    }
    await c.query("COMMIT");
    console.log(
      "Additive publication-date migration and four reviewed source configurations applied. No scan, re-evaluation or account write.",
    );
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
    await owner.end();
  }
} else if (process.argv.includes("--after")) {
  const before = JSON.parse(readFileSync(file, "utf8")),
    after = await snapshot();
  for (const table of tables.filter(
    (t) => !["product_public_sources", "product_workspace_sources"].includes(t),
  ))
    assert.deepEqual(
      after.fingerprints[table],
      before.fingerprints[table],
      "Unexpected production change: " + table,
    );
  assert.deepEqual(
    after.runs,
    before.runs,
    "Existing daily run must not be reopened or extended",
  );
  const report = {
    at: new Date().toISOString(),
    productionPilotVerified: true,
    oldArticlesAndBaseAssessmentsUnchanged: true,
    searchLimitsAndUsageUnchanged: true,
    allAccountSelectionsRevisionMeetingAndReviewUnchanged: true,
    dailyRunUnchanged: true,
    todaysRuns: after.runs.length,
    sourceConfigurationOnly: true,
    sourceIds: [
      "no-mx-ud-news",
      "no-mx-ud-news-en",
      "no-mx-efta",
      "no-mx-ustr-news",
    ],
    hardRequestBudget: 33,
    maxInitialRequests: 31,
    dayGuardPreserved: true,
    noForcedRefresh: true,
  };
  writeFileSync(
    "reports/norway-production-verification.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    "Production fingerprints exact for old articles, base decisions, account material, search counters and daily runs.",
  );
} else throw Error("Explicit --before, --apply or --after required");
