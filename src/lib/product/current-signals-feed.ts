import {
  currentSignalPolicy,
  homeProjection,
  institutionalEvidence,
  noiseReason,
  coverageQueue,
} from "@/lib/product/current-signal-context";
import type { IntelligenceItem } from "@/lib/types";
import type { WorkspacePolicy } from "@/lib/product/workspace-candidates";
import { currentSignalRelevance } from "@/lib/product/current-signals-order";
import { assessCurrentSignalSelection } from "@/lib/product/current-signal-relevance";
import {
  canonicalSignalUrl,
  selectBalancedWorkspaceItems,
} from "@/lib/product/workspace-selection";
import { selectCurrentSignalItems } from "@/lib/product/current-signals";
import { mexicoPriorityGate } from "@/lib/product/current-mexico-priority";
import {
  proposeMexico,
  consolidateMexicoProposals,
  currentNewsQuality,
  type MexicoContext,
} from "@/lib/product/current-mexico-recovery";

// Separate read budget: held material cannot displace the original selected SQL window.
export const currentSignalReviewLimit = 1000;
const recoveryReasons = new Set([
  "substantial_job_loss",
  "border_system_disruption",
  "judicial_rights_decision",
]);
function buildCurrentPresentation(input: {
  selected: readonly IntelligenceItem[];
  reviewNeeded: readonly IntelligenceItem[];
  legacy: readonly IntelligenceItem[];
  policy: WorkspacePolicy;
  limit: number;
  now: number;
  sourceIds?: ReadonlyMap<string, string>;
  reviewReasons?: ReadonlyMap<string, string>;
  rankBonus?: (item: IntelligenceItem) => number;
}): IntelligenceItem[] {
  const {
    selected,
    reviewNeeded,
    legacy,
    policy,
    limit,
    now,
    sourceIds,
    reviewReasons,
  } = input;
  const pool: IntelligenceItem[] = [],
    suppressedUrls = new Set<string>();
  const assess = (item: IntelligenceItem) => {
    const contextual = currentSignalRelevance(
      item,
      policy,
      sourceIds?.get(item.id),
    );
    const assessment = assessCurrentSignalSelection(contextual, policy);
    const recovered = recoveryReasons.has(assessment.reason);
    const copy =
      assessment.score === contextual.workspace_relevance &&
      assessment.category === contextual.category
        ? contextual
        : {
            ...contextual,
            workspace_relevance: assessment.score,
            category: assessment.category,
            ...(recovered
              ? {
                  workspace_topic_unclassified: false,
                  workspace_selection: "selected" as const,
                  workspace_relevance_reasons: [
                    ...new Set([
                      ...(contextual.workspace_relevance_reasons ?? []),
                      "profile_topic" as const,
                    ]),
                  ],
                }
              : {}),
          };
    return { assessment, copy };
  };
  for (const item of selected) {
    if (
      !currentNewsQuality({
        title: item.title_original,
        excerpt: item.original_excerpt,
        url: item.source_url,
        published_at: item.published_at,
        score: item.workspace_relevance ?? null,
      })
    ) {
      suppressedUrls.add(canonicalSignalUrl(item));
      continue;
    }
    const { assessment, copy } = assess(item);
    if (assessment.score >= 45) pool.push(copy);
    else suppressedUrls.add(canonicalSignalUrl(item));
  }
  for (const item of reviewNeeded) {
    if ((reviewReasons?.get(item.id) ?? "review_needed") !== "review_needed")
      continue;
    const published = Date.parse(item.published_at),
      score = item.workspace_relevance;
    if (
      item.content_kind !== "news" ||
      score === undefined ||
      score < 0 ||
      score >= 45 ||
      !Number.isFinite(published) ||
      published <= now - 7 * 86_400_000 ||
      published > now + 300_000 ||
      !item.geographic_tags.some((country) =>
        policy.countries.includes(country as (typeof policy.countries)[number]),
      )
    )
      continue;
    const { assessment, copy } = assess(item);
    if (assessment.score >= 45 && recoveryReasons.has(assessment.reason))
      pool.push(copy);
  }
  const context: MexicoContext[] = [...selected, ...reviewNeeded].map(
    (item) => ({
      item,
      row: {
        title: item.title_original,
        excerpt: item.original_excerpt,
        url: item.source_url,
        source_id: sourceIds?.get(item.id),
        published_at: item.published_at,
        content_kind: item.content_kind,
        score: item.workspace_relevance ?? null,
        status: selected.includes(item) ? "selected" : "held",
        reason: selected.includes(item)
          ? "regional_topic"
          : (reviewReasons?.get(item.id) ?? "review_needed"),
      },
    }),
  );
  const existing = new Set(pool.map((item) => item.id));
  const proposals = context.flatMap(({ row, item }) => {
    const p = proposeMexico(row, item, policy, now, context);
    // This family was excluded from the approved conservative shadow scenario.
    return p && p.rule !== "social_protection_reform" && !existing.has(item.id)
      ? [p]
      : [];
  });
  pool.push(
    ...consolidateMexicoProposals(proposals).admitted.map((p) => p.item),
  );
  const eligible = pool.filter(
    (item) =>
      mexicoPriorityGate(item, policy, 60, sourceIds?.get(item.id)).allowed,
  );
  const ordered = selectBalancedWorkspaceItems(
    eligible,
    policy,
    eligible.length,
    now,
    { rankBonus: input.rankBonus },
  );
  // Keep existing public fallback behavior, while preventing an old URL copy from undoing a routine exclusion.
  return selectCurrentSignalItems(
    [
      ...ordered,
      ...legacy.filter(
        (item) =>
          !suppressedUrls.has(canonicalSignalUrl(item)) &&
          (item.workspace_relevance === undefined ||
            mexicoPriorityGate(item, policy, 60, sourceIds?.get(item.id))
              .allowed),
      ),
    ],
    limit,
  );
}

/** Selection-copy improvements remain exclusive to Current signals. */
export function buildWorkspaceCurrentSignals(
  input: Omit<Parameters<typeof buildCurrentPresentation>[0], "rankBonus">,
): IntelligenceItem[] {
  const project = (original: IntelligenceItem) => {
    const sourceId = input.sourceIds?.get(original.id);
    const memberRelation =
      sourceId === "no-mx-efta" &&
      original.geographic_tags.includes("MX") &&
      /\befta\b/i.test(
        original.title_original + " " + original.original_excerpt,
      );
    let item = homeProjection(original, input.policy, sourceId, memberRelation);
    const time = Date.parse(item.published_at),
      inWindow =
        Number.isFinite(time) &&
        time > input.now - 7 * 86400000 &&
        time <= input.now + 300000;
    const inRegion = item.geographic_tags.some((c) =>
      input.policy.countries.includes(
        c as (typeof input.policy.countries)[number],
      ),
    );
    const eligibleScope =
      inWindow &&
      inRegion &&
      item.content_kind === "news" &&
      !item.workspace_relevance_reasons?.includes("incidental_geography") &&
      (input.selected.includes(original) ||
        input.reviewReasons?.get(item.id) === "review_needed");
    if (eligibleScope && institutionalEvidence(item, input.policy))
      item = {
        ...item,
        workspace_relevance: Math.max(
          item.workspace_relevance ?? 0,
          currentSignalPolicy.institutionalEvidenceScore,
        ),
        workspace_topic_unclassified: false,
        workspace_relevance_reasons: [
          ...new Set([
            ...(item.workspace_relevance_reasons ?? []),
            "profile_topic" as const,
          ]),
        ],
      };
    return item;
  };
  const selected = input.selected.map(project),
    review = input.reviewNeeded.map(project);
  const promoted = new Set(
    review
      .filter((i) => institutionalEvidence(i, input.policy))
      .map((i) => i.id),
  );
  const keep = (item: IntelligenceItem) => !noiseReason(item, input.policy);
  const recovered = review.filter(
    (i) =>
      (i.workspace_relevance ?? 0) >= 45 &&
      (i.workspace_relevance_reasons?.includes("home_connection") ||
        promoted.has(i.id)) &&
      input.reviewReasons?.get(i.id) === "review_needed",
  );
  const recoveredIds = new Set(recovered.map((i) => i.id));
  const rankBonus = (item: IntelligenceItem) => {
    const primary =
      mexicoPriorityGate(item, input.policy, 60, input.sourceIds?.get(item.id))
        .tier === "mexico";
    const bilateral =
      primary &&
      item.geographic_tags.includes(input.policy.homeCountry) &&
      item.workspace_relevance_reasons?.includes("home_connection") &&
      !item.workspace_relevance_reasons.includes("incidental_geography");
    return (
      (primary ? currentSignalPolicy.primaryBonus : 0) +
      (bilateral ? currentSignalPolicy.bilateralBonus : 0)
    );
  };
  const ordered = buildCurrentPresentation({
    ...input,
    selected: [...selected, ...recovered].filter(keep),
    reviewNeeded: review.filter((i) => !recoveredIds.has(i.id)).filter(keep),
    legacy: input.legacy.filter(keep),
    limit: Math.max(
      input.limit,
      selected.length + review.length + input.legacy.length,
    ),
    rankBonus,
  });
  return coverageQueue(ordered, input.policy).items.slice(0, input.limit);
}
