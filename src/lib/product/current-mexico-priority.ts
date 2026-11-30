// Current signals presentation thresholds; base assessments and saved material are unchanged.
import type {IntelligenceItem} from "@/lib/types";
import type {WorkspacePolicy} from "@/lib/product/workspace-candidates";
import {detectWorkspaceCountries} from "@/lib/product/workspace-geography";
import {normalizeWorkspaceText} from "@/lib/product/workspace-text";

export function mexicoPriorityGate(item:IntelligenceItem,policy:WorkspacePolicy,regionalMinimum:55|60,sourceId?:string) {
  const headline=detectWorkspaceCountries(item.title_original,"",sourceId);
  const hasMexico=item.geographic_tags.includes("MX");
  const body=normalizeWorkspaceText(item.original_excerpt);
  const regionalHeadline=headline.some(c=>c!=="MX"&&c!==policy.homeCountry);
  const crossBorderMexico=body.split(/[;.!?]/).some(clause=>/\b(mexico|mexican|mexicano|mexicana)\b/.test(clause)
    &&/\b(trade with|comercio con|frontera con|border with|exports to|exportaciones a|migration to|migracion hacia|bilateral|impacto en|affects mexico|afecta a mexico)\b/.test(clause));
  const mexicoFocus=headline.includes("MX")||(hasMexico&&(!regionalHeadline||crossBorderMexico));
  const monitored=item.geographic_tags.some(c=>policy.countries.includes(c as typeof policy.countries[number]))
    ||(item.region==="Central America"&&policy.countries.some(c=>["NI","CR","GT","HN","SV","BZ"].includes(c)));
  const minimum=mexicoFocus?45:regionalMinimum;
  return{allowed:monitored&&(item.workspace_relevance??0)>=minimum,tier:mexicoFocus?"mexico":"regional",minimum};
}
