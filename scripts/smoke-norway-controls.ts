import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  institutionalEvidence,
  noiseReason,
  coverageQueue,
  shadowSelect,
} from "./runtime-current-adapter";
import { workspaceArticleToItem } from "../src/lib/product/workspace-items";
import type { WorkspacePolicy } from "../src/lib/product/workspace-candidates";
interface Case {
  id: string;
  country: string;
  split: string;
  title: string;
  excerpt: string;
  expectedInstitutional: string | null;
  expectedNoise?: boolean;
}
const fixture = JSON.parse(
  readFileSync("scripts/fixtures/norway-selection-v2-controls.json", "utf8"),
) as { cases: Case[] };
const policy: WorkspacePolicy = {
  id: "s",
  homeCountry: "NO",
  countries: ["MX", "NI", "CR", "GT", "HN", "SV", "BZ"],
};
const now = Date.parse("2026-12-01T18:00:00Z");
const item = (
  title: string,
  excerpt: string,
  id = "case",
  url = "https://fixture.example/" + id,
) =>
  workspaceArticleToItem(
    {
      id,
      title,
      excerpt,
      url,
      name: "Synthetic",
      language: "en",
      published_at: new Date(now - 3600000),
      countries: [],
      content_kind: "news",
      score: 22,
    },
    policy,
  );
const adjudication = JSON.parse(
  readFileSync(
    "scripts/fixtures/norway-selection-v2-controls-adjudication.json",
    "utf8",
  ),
) as { cases: Array<{ id: string }> };
const adjudicatedIds = new Set(adjudication.cases.map((c) => c.id));
const cases = fixture.cases.map((c) => {
  const i = item(c.title, c.excerpt, c.id),
    before = JSON.stringify(i),
    e = institutionalEvidence(i, policy),
    noise = noiseReason(i, policy),
    data = {
      selected: [],
      reviewNeeded: [i],
      legacy: [],
      policy,
      limit: 30,
      now,
      reviewReasons: new Map([[i.id, "review_needed"]]),
    },
    result = shadowSelect(data, "conservative");
  assert.equal(JSON.stringify(i), before);
  return {
    id: c.id,
    country: c.country,
    split: c.split,
    expected: c.expectedInstitutional,
    actual: e?.kind ?? null,
    expectedNoise: c.expectedNoise,
    noiseReasonAdjudicated: adjudicatedIds.has(c.id),
    actualNoise: !!noise,
    qualified: result.eligible.some((x) => x.id === i.id),
    passed:
      (e?.kind ?? null) === c.expectedInstitutional &&
      (adjudicatedIds.has(c.id)
        ? !result.eligible.some((x) => x.id === i.id)
        : c.expectedNoise === undefined || !!noise === c.expectedNoise) &&
      (!c.expectedInstitutional || result.eligible.some((x) => x.id === i.id)),
  };
});
const a = item(
  "Norway resumes modernisation of free trade agreement with Mexico",
  "The EFTA countries resume negotiations to modernise their trade agreement with Mexico.",
  "fta-a",
);
const overlap = item(
  "EFTA and Mexico resume negotiations for modernised free trade agreement",
  "The EFTA states resume the modernisation of their free trade agreement with Mexico.",
  "fta-b",
);
const unrelated = item(
  "Mexico publishes inflation data",
  "The national statistics office releases new consumer price data.",
  "inflation",
);
const check = (
  id: string,
  items: ReturnType<typeof item>[],
  expectedDeferred: number,
) => {
  const before = JSON.stringify(items),
    out = coverageQueue(items, policy);
  assert.equal(JSON.stringify(items), before);
  return {
    id,
    expectedDeferred,
    actualDeferred: out.decisions.length,
    passed: out.decisions.length === expectedDeferred,
  };
};
const pairs = [
  check("same-development", [a, overlap, unrelated], 1),
  check("reversed-representative", [overlap, a, unrelated], 1),
  check(
    "response",
    [
      a,
      item(
        "Norway responds to Mexico free trade agreement negotiations",
        "EFTA states resume modernisation negotiations.",
        "response",
      ),
    ],
    0,
  ),
  check(
    "signed",
    [
      a,
      item(
        "EFTA and Mexico sign modernised free trade agreement",
        "The modernisation negotiations resumed.",
        "signed",
      ),
    ],
    0,
  ),
  check(
    "new-round",
    [
      a,
      item(
        "EFTA and Mexico resume round 2 of free trade agreement modernisation",
        "EFTA states resume modernisation negotiations.",
        "round",
      ),
    ],
    0,
  ),
  check(
    "new-deadline",
    [
      a,
      item(
        "EFTA and Mexico resume free trade agreement modernisation",
        "The EFTA states resume negotiations with a new deadline.",
        "deadline",
      ),
    ],
    0,
  ),
  check(
    "changed-figures",
    [
      item(
        "EFTA and Mexico resume modernised free trade agreement talks at 2% tariff",
        "EFTA states resume modernisation negotiations.",
        "rate2",
      ),
      item(
        "EFTA and Mexico resume modernised free trade agreement talks at 3% tariff",
        "EFTA states resume modernisation negotiations.",
        "rate3",
      ),
    ],
    0,
  ),
  check(
    "different-counterparty",
    [
      a,
      item(
        "EFTA and Guatemala resume modernisation of free trade agreement",
        "EFTA states resume modernisation negotiations with Guatemala.",
        "other",
      ),
    ],
    0,
  ),
  check(
    "parliamentary-followup",
    [
      a,
      item(
        "EFTA parliamentarians review modernisation of free trade agreement with Mexico",
        "Parliamentarians resume discussions of modernisation negotiations.",
        "parliament",
      ),
    ],
    0,
  ),
  check(
    "language-versions",
    [
      item(
        "Norway seeks to modernise trade agreement with Mexico",
        "Norway resumes EFTA modernisation negotiations.",
        "lang-en",
        "https://www.regjeringen.no/en/whats-new/article/id12345/",
      ),
      item(
        "Noreg vil fornye handelsavtale med Mexico",
        "",
        "lang-no",
        "https://www.regjeringen.no/no/aktuelt/article/id12345/",
      ),
    ],
    1,
  ),
];
const q = coverageQueue([a, overlap, unrelated], policy);
pairs.push({
  id: "nonoverlapping-coverage-first",
  expectedDeferred: 1,
  actualDeferred: q.items[1].id === unrelated.id ? 1 : 0,
  passed: q.items[1].id === unrelated.id,
});
// Every country gets overlap coverage without article/country exceptions.
for (const country of [
  "Nicaragua",
  "Costa Rica",
  "Guatemala",
  "Honduras",
  "El Salvador",
  "Belize",
])
  pairs.push(
    check(
      "overlap-" + country,
      [
        item(
          "EFTA resumes modernisation of free trade agreement with " + country,
          "EFTA states resume negotiations to modernise the trade agreement.",
          "a-" + country,
        ),
        item(
          country +
            " and EFTA resume negotiations on modernised free trade agreement",
          "The EFTA states resume modernisation negotiations.",
          "b-" + country,
        ),
      ],
      1,
    ),
  );
const guards = [];
for (const spec of [
  {
    id: "reference",
    kind: "reference",
    time: new Date(now - 3600000).toISOString(),
    reason: "review_needed",
  },
  {
    id: "stale",
    kind: "news",
    time: new Date(now - 8 * 86400000).toISOString(),
    reason: "review_needed",
  },
  {
    id: "future",
    kind: "news",
    time: new Date(now + 3600000).toISOString(),
    reason: "review_needed",
  },
  { id: "missing-date", kind: "news", time: "", reason: "review_needed" },
  {
    id: "wrong-reason",
    kind: "news",
    time: new Date(now - 3600000).toISOString(),
    reason: "country_uncertain_or_outside",
  },
]) {
  const i = {
    ...item(
      "Government of Guatemala signs maritime boundary decree",
      "The president signed the decree on maritime limits.",
      spec.id,
    ),
    content_kind: spec.kind as "news" | "reference",
    published_at: spec.time,
  };
  const out = shadowSelect(
    {
      selected: [],
      reviewNeeded: [i],
      legacy: [],
      policy,
      limit: 30,
      now,
      reviewReasons: new Map([[i.id, spec.reason]]),
    },
    "conservative",
  );
  guards.push({
    id: spec.id,
    passed: out.institutional.length === 0 && out.items.length === 0,
  });
}
for (const country of [
  "Mexico",
  "Nicaragua",
  "Costa Rica",
  "Guatemala",
  "Honduras",
  "El Salvador",
  "Belize",
]) {
  const i = item(
    "President of Spain approves national infrastructure budget",
    "The government adopted the national infrastructure budget. The report compares it with " +
      country +
      ".",
    "outside-" + country,
  );
  const out = shadowSelect(
    {
      selected: [],
      reviewNeeded: [i],
      legacy: [],
      policy,
      now,
      limit: 30,
      reviewReasons: new Map([[i.id, "review_needed"]]),
    },
    "conservative",
  );
  guards.push({
    id: "foreign-lead-incidental-" + country,
    passed: out.institutional.length === 0 && out.items.length === 0,
  });
}
const report = {
  cases,
  pairs,
  guards,
  counts: {
    cases: cases.length,
    caseFailures: cases.filter((c) => !c.passed).length,
    pairs: pairs.length,
    pairFailures: pairs.filter((c) => !c.passed).length,
    guards: guards.length,
    guardFailures: guards.filter((c) => !c.passed).length,
  },
};
mkdirSync("reports", { recursive: true });
writeFileSync(
  "reports/norway-runtime-controls.json",
  JSON.stringify(report, null, 2) + "\n",
);
console.log(
  JSON.stringify(
    {
      counts: report.counts,
      failures: [
        ...cases.filter((c) => !c.passed),
        ...pairs.filter((c) => !c.passed),
        ...guards.filter((c) => !c.passed),
      ],
    },
    null,
    2,
  ),
);
if (
  report.counts.caseFailures +
  report.counts.pairFailures +
  report.counts.guardFailures
)
  process.exitCode = 1;
