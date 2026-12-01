// Current signals only. Never persists or replaces a stored assessment.
import type { IntelligenceItem } from "@/lib/types";
import type { WorkspacePolicy } from "@/lib/product/workspace-candidates";
import { normalizeWorkspaceText as normalize } from "@/lib/product/workspace-text";
import { assessWorkspaceText } from "@/lib/product/workspace-assessment";
const norm = (value: string | undefined) => normalize(value ?? " ");
export const currentSignalPolicy = Object.freeze({
  mexicoMinimum: 45,
  regionalMinimum: 60,
  primaryBonus: 8,
  bilateralBonus: 12,
  institutionalEvidenceScore: 64,
});
export function homeProjection(
  item: IntelligenceItem,
  policy: WorkspacePolicy,
  sourceId?: string,
  institutionalRelation = false,
): IntelligenceItem {
  if (policy.homeCountry !== "NO") return item;
  if (
    !institutionalRelation &&
    !/\bnoregs?\b/i.test(item.title_original + " " + item.original_excerpt)
  )
    return item;
  const before = assessWorkspaceText(
    item.title_original,
    item.original_excerpt,
    policy,
    sourceId,
  );
  const canonical = (s: string) => s.replace(/\bNoregs?\b/gi, "Norge");
  const after = assessWorkspaceText(
    canonical(item.title_original),
    canonical(item.original_excerpt),
    policy,
    sourceId,
  );
  const delta =
    after.score -
    before.score +
    (institutionalRelation && !after.homeConnection && after.inRegion ? 16 : 0);
  if (!delta) return item;
  return {
    ...item,
    workspace_relevance: (item.workspace_relevance ?? 0) + delta,
    geographic_tags: [
      ...new Set([
        ...after.countries,
        ...(institutionalRelation ? ["NO"] : []),
      ]),
    ],
    workspace_relevance_reasons: [
      ...new Set([
        ...(item.workspace_relevance_reasons ?? []),
        "home_connection" as const,
      ]),
    ],
  };
}
export interface InstitutionalEvidence {
  kind: string;
  stage: string;
  clause: string;
}
const authority =
  /\b(president\w*|prime minister|pm|ministr\w*|minister\w*|government|gobierno|court|tribunal|corte|parliament|congress|congreso|armed forces|military|fuerzas armadas|ejercito)\b/;
const hedge =
  /\b(could|might|would|should|may|podria\w*|deberia\w*|hypothetical|hypothetically|hipotetic\w*|fictional|simulation|simulacro|asks?|requests?|calls? for|pide\w*|solicita\w*|proposes?|propuesta|rumou?r\w*)\b/;
function clauses(item: IntelligenceItem) {
  return [norm(item.title_original), norm(item.original_excerpt)]
    .flatMap((t) =>
      [
        ...new Intl.Segmenter("en", { granularity: "sentence" }).segment(t),
      ].flatMap((s) =>
        s.segment.split(/;|\b(?:but|however|pero|sin embargo)\b/),
      ),
    )
    .map((s) => s.trim())
    .filter(Boolean);
}
function asserted(clause: string, action: RegExp) {
  if (
    /\b(hypothetical|hypothetically|hipotetic\w*|fictional|simulation|simulacro)\b/.test(
      clause,
    )
  )
    return false;
  return [...clause.matchAll(new RegExp(action.source, "g"))].some((m) => {
    const before = clause.slice(0, m.index).split(/\s+/).slice(-8).join(" "),
      after = clause.slice(m.index + m[0].length);
    return (
      !hedge.test(before) &&
      !/\b(no|not|never|neither|denies|denied|niega|nego|desmiente|sin confirmar|unconfirmed)\b/.test(
        before,
      ) &&
      !/^\s+(?:(?:has|have|had|is|was|were|ha|han|se)\s+)*(?:not|no|never)\b/.test(
        after,
      )
    );
  });
}
function countrySubject(heading: string, policy: WorkspacePolicy) {
  const names = policy.countries.flatMap((code) =>
    ["en", "es", "nb"].map((language) =>
      norm(
        new Intl.DisplayNames([language], { type: "region" }).of(code) ?? code,
      ),
    ),
  );
  return names.some((n) => heading.startsWith(n + " "));
}
/** Each family requires an asserted action, an institutional actor and a material object/scope. No country, publisher or article whitelist. */
export function institutionalEvidence(
  item: IntelligenceItem,
  policy: WorkspacePolicy,
): InstitutionalEvidence | null {
  const heading = norm(item.title_original),
    parts = clauses(item);
  const budgetObject =
    /\b(national (?:infrastructure )?budget|public (?:spending|funds|investment)|national infrastructure|funded national programme|presupuesto nacional|gasto publico|inversion publica|infraestructura nacional)\b/;
  if (budgetObject.test(heading))
    for (const c of parts)
      if (
        (authority.test(c) || countrySubject(c, policy)) &&
        budgetObject.test(c) &&
        asserted(
          c,
          /\b(approves?|approved|adopts?|adopted|enacts?|enacted|authori[sz]es?|authori[sz]ed|aprueba|aprobo|adopta|adopto|autoriza|autorizo)\b/,
        )
      )
        return {
          kind: "material_public_spending",
          stage: "decision",
          clause: c,
        };
  const boundary =
    /\b(maritime|maritimo\w*|territorial|sovereignty|soberania|border|frontera\w*|limites)\b/;
  if (
    boundary.test(heading) &&
    /\b(decree|decreto|ruling|sentencia|law|ley)\b/.test(heading)
  )
    for (const c of parts)
      if (
        authority.test(c) &&
        boundary.test(c) &&
        /\b(decree|decreto|ruling|sentencia|law|ley)\b/.test(c) &&
        asserted(
          c,
          /\b(signs?|signed|issues?|issued|adopts?|adopted|rules?|ruled|firma|firmo|emite|emitio|aprueba|aprobo)\b/,
        )
      )
        return {
          kind: "territorial_legal_decision",
          stage: "decision",
          clause: c,
        };
  const clarify =
    /\b(refutes?|refuted|clarifies|clarified|denies|denied|aclara|aclaro|desmiente|desmintio|niega|nego)\b/;
  const borderIncident =
    /\b(border (?:breach|incursion|crossing|detention)|cross.border (?:detention|incursion)|frontera|incursion|detencion transfronteriza|violacion fronteriza)\b/;
  if (borderIncident.test(heading))
    for (const c of parts)
      if (authority.test(c) && borderIncident.test(c) && asserted(c, clarify))
        return {
          kind: "official_cross_border_clarification",
          stage: "clarification",
          clause: c,
        };
  const arbitration =
    /\b(arbitration|arbitraje|investment dispute|disputa de inversion)\b/;
  const international =
    /\b(international|internacional|foreign|extranjero\w*|cross.border|registered abroad|registradas en el extranjero)\b/;
  if (
    arbitration.test(heading) &&
    international.test(norm(item.original_excerpt)) &&
    (countrySubject(heading, policy) || authority.test(heading)) &&
    asserted(
      heading,
      /\b(objects?|objected|challenges?|challenged|contests?|contested|files?|filed|objeta|objeto|impugna|impugno|responde|respondio)\b/,
    )
  )
    return {
      kind: "state_cross_border_investment_dispute",
      stage: "legal_response",
      clause: heading,
    };
  const operation =
    /\b(strikes?|struck|targeted|deployed|deploys|deployment|ataque|ataco|desplego|desplegados|operacion militar)\b/;
  const military =
    /\b(military|armed forces|troops|militar\w*|ejercito|fuerzas armadas|tropas)\b/;
  const geographicCount = new Set(item.geographic_tags).size;
  if (
    geographicCount >= 2 &&
    operation.test(heading) &&
    !/\b(training|drill|exercise|entrenamiento|simulacro)\b/.test(heading)
  )
    for (const c of parts)
      if (
        military.test(c) &&
        !/\b(training|drill|exercise|entrenamiento|simulacro)\b/.test(c) &&
        asserted(c, operation)
      )
        return {
          kind: "international_military_operation",
          stage: "operation",
          clause: c,
        };
  return null;
}
export function noiseReason(
  item: IntelligenceItem,
  policy: WorkspacePolicy = {
    id: "shadow",
    homeCountry: "NO",
    countries: ["MX", "NI", "CR", "GT", "HN", "SV", "BZ"],
  },
): string | null {
  const heading = norm(item.title_original),
    text = heading + " " + norm(item.original_excerpt);
  const material = institutionalEvidence(item, policy);
  const publicInterest =
    /\b(consular|consulado|passport|pasaporte|visas?|detenid\w*|arrest\w*|human rights|derechos humanos|border|frontera|embass\w*|embajada|violencia|violence|attack|ataque)\b/.test(
      text,
    );
  const sport =
    /\b(football|futbol|futbolista|soccer|doping|antidopaje)\b/.test(text);
  const gameLevel =
    /\b(players?|futbolista\w*|doping|antidopaje|scores?|goals?|goles|coach|entrenador|transfer|fichaje|match results?|resultado del partido)\b/.test(
      text,
    );
  if (sport && gameLevel && !publicInterest && !material)
    return "sports_without_public_interest";
  const previous = quietSeasonNoise(item);
  return previous === "quiet_season_without_material_consequence"
    ? previous
    : null;
}
interface CoverageProfile {
  key: string;
  stage: string;
  factKey: string;
}
function documentIdentity(item: IntelligenceItem) {
  try {
    const u = new URL(item.source_url),
      id = u.pathname.match(/\/id(\d+)\/?$/)?.[1];
    return u.hostname === "www.regjeringen.no" && id
      ? u.hostname + "/id" + id
      : null;
  } catch {
    return null;
  }
}
function tradeCoverage(
  item: IntelligenceItem,
  policy: WorkspacePolicy,
): CoverageProfile | null {
  const h = norm(item.title_original),
    text = h + " " + norm(item.original_excerpt);
  if (
    !/\b(free trade agreement|trade agreement|tratado de libre comercio|acuerdo comercial|handelsavtale|fta)\b/.test(
      text,
    )
  )
    return null;
  const partners = (item.geographic_tags ?? [])
    .filter((c) =>
      policy.countries.includes(c as (typeof policy.countries)[number]),
    )
    .sort();
  // Known trading blocs are entities, not inferred events or country quotas.
  const bloc = text.match(
    /\b(efta|mercosur|usmca|t-mec|european union|union europea)\b/,
  )?.[1];
  if (!bloc || partners.length !== 1) return null;
  let stage = "";
  if (
    /\b(respond\w*|response|respuesta|svar\w*|denies|niega|refutes?|rechaza|rejects?)\b/.test(
      h,
    )
  )
    return null;
  if (
    /\b(signs?|signed|firman?|firmo|ratif\w*|enters? into force|entra en vigor|approved|aprueba)\b/.test(
      h,
    )
  )
    return null;
  if (
    /\b(parliament\w*|parlament\w*|consultative|social partners|follow.up|seguimiento|new deadline|nuevo plazo)\b/.test(
      h,
    )
  )
    return null;
  if (
    /\b(resum\w*|resumption|reanuda\w*|retoma\w*|gjenoppta\w*)\b/.test(text) &&
    /\b(moderni[sz]\w*|forny\w*|renov\w*)\b/.test(text)
  )
    stage = "modernisation_resumed";
  if (!stage || /\b(deadline|plazo|round|ronda)\b/.test(h)) return null;
  // Preserve explicit new headline figures/rounds. Historical treaty age is not a new negotiation outcome.
  const headline = h.replace(/\b\d+[ -](?:year[ -]old|ar gammal)\b/g, "");
  const figures = [
    ...headline.matchAll(
      /\b\d+(?:[.,]\d+)?\s*(?:%|percent|por ciento|million|billion|millones|round|ronda|days|dias)(?![a-z])/g,
    ),
  ].map((m) => m[0]);
  if (
    /\b(new deadline|nuevo plazo|deadline extended|plazo ampliado|new negotiating round|nueva ronda)\b/.test(
      text,
    )
  )
    return null;
  return {
    key: bloc + "|" + partners.join(",") + "|" + stage,
    stage,
    factKey: figures.join("|"),
  };
}
/** Soft coverage queue, never deletion. New steps and changed material figures stay independent. */
export function coverageQueue(
  ordered: readonly IntelligenceItem[],
  policy: WorkspacePolicy,
) {
  const primary: IntelligenceItem[] = [],
    deferred: IntelligenceItem[] = [],
    seenDocs = new Map<string, string>(),
    profiles = new Map<string, { id: string; factKey: string }>(),
    decisions: Array<{ id: string; representativeId: string; reason: string }> =
      [];
  for (const item of ordered) {
    const protectedStep =
      /\b(respond\w*|response|respuesta|svar\w*|denies|niega|refutes?|rejects?|rechaza|signs?|signed|firmo|firman|ratif\w*|approved|aprueba|enters? into force|entra en vigor|deadline|plazo)\b/.test(
        norm(item.title_original),
      );
    const doc = protectedStep ? null : documentIdentity(item),
      profile = tradeCoverage(item, policy);
    let representative = doc ? seenDocs.get(doc) : undefined,
      reason = "same_source_language_version";
    if (!representative && profile) {
      const prior = profiles.get(profile.key);
      if (prior && prior.factKey === profile.factKey) {
        representative = prior.id;
        reason = "overlapping_agreement_development";
      }
    }
    if (representative) {
      deferred.push(item);
      decisions.push({ id: item.id, representativeId: representative, reason });
    } else {
      primary.push(item);
      if (doc) seenDocs.set(doc, item.id);
      if (profile && !profiles.has(profile.key))
        profiles.set(profile.key, { id: item.id, factKey: profile.factKey });
    }
  }
  return { items: [...primary, ...deferred], decisions };
}
function quietSeasonNoise(item: IntelligenceItem): string | null {
  const heading = norm(item.title_original),
    text = heading + " " + norm(item.original_excerpt);
  const seasonClose =
    /\b(hurricane season|temporada de huracanes)\b/.test(heading) &&
    /\b(concludes?|concluded|closes?|closed|ends?|ended|finaliza|termina|cierra)\b/.test(
      heading,
    );
  const noImpact =
    /\b(no direct (?:storm )?impacts?|without direct (?:storm )?impacts?|without a direct hit|without.*direct hit|quiet.*season|sin impactos? directos?)\b/.test(
      text,
    );
  const materialConsequence =
    /\b(evacuat\w*|evacu\w*|inund\w*|flood\w*|killed|muertos|fatalities|power outages?|supply disruption|displaced|damag\w*)\b/.test(
      text,
    );
  if (seasonClose && noImpact && !materialConsequence)
    return "quiet_season_without_material_consequence";
  return null;
}
