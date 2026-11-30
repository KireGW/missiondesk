import type {IntelligenceItem} from "@/lib/types";
import type {WorkspacePolicy} from "@/lib/product/workspace-candidates";
import {currentSignalRelevance} from "@/lib/product/current-signals-order";
import {assessCurrentSignalSelection} from "@/lib/product/current-signal-relevance";
import {canonicalSignalUrl,selectBalancedWorkspaceItems} from "@/lib/product/workspace-selection";
import {selectCurrentSignalItems} from "@/lib/product/current-signals";

// Separate read budget: held material cannot displace the original selected SQL window.
export const currentSignalReviewLimit=1000;
const recoveryReasons=new Set(["substantial_job_loss","border_system_disruption","judicial_rights_decision"]);
export function buildWorkspaceCurrentSignals(input:{
  selected:readonly IntelligenceItem[];reviewNeeded:readonly IntelligenceItem[];legacy:readonly IntelligenceItem[];
  policy:WorkspacePolicy;limit:number;now:number;sourceIds?:ReadonlyMap<string,string>;
}):IntelligenceItem[] {
  const {selected,reviewNeeded,legacy,policy,limit,now,sourceIds}=input;
  const pool:IntelligenceItem[]=[],suppressedUrls=new Set<string>();
  const assess=(item:IntelligenceItem)=>{
    const contextual=currentSignalRelevance(item,policy,sourceIds?.get(item.id));
    const assessment=assessCurrentSignalSelection(contextual,policy);
    const recovered=recoveryReasons.has(assessment.reason);
    const copy=assessment.score===contextual.workspace_relevance && assessment.category===contextual.category?contextual:{...contextual,
      workspace_relevance:assessment.score,category:assessment.category,
      ...(recovered?{workspace_topic_unclassified:false,workspace_selection:"selected" as const,
        workspace_relevance_reasons:[...new Set([...(contextual.workspace_relevance_reasons??[]),"profile_topic" as const])]}:{})};
    return {assessment,copy};
  };
  for(const item of selected) {
    const {assessment,copy}=assess(item);
    if(assessment.score>=45)pool.push(copy);
    else suppressedUrls.add(canonicalSignalUrl(item));
  }
  for(const item of reviewNeeded) {
    const published=Date.parse(item.published_at),score=item.workspace_relevance;
    if(item.content_kind!=="news" || score===undefined || score<0 || score>=45 || !Number.isFinite(published)
      || published<=now-7*86_400_000 || published>now+300_000
      || !item.geographic_tags.some(country=>policy.countries.includes(country as typeof policy.countries[number])))continue;
    const {assessment,copy}=assess(item);
    if(assessment.score>=45 && recoveryReasons.has(assessment.reason))pool.push(copy);
  }
  const ordered=selectBalancedWorkspaceItems(pool,policy,pool.length,now);
  // Keep existing public fallback behavior, while preventing an old URL copy from undoing a routine exclusion.
  return selectCurrentSignalItems([...ordered,...legacy.filter(item=>!suppressedUrls.has(canonicalSignalUrl(item)))],limit);
}
