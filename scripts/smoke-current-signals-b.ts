import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {assessCurrentSignalSelection} from "../src/lib/product/current-signal-relevance";
import {buildWorkspaceCurrentSignals} from "../src/lib/product/current-signals-feed";
import {workspaceArticleToItem,type WorkspaceArticleRow} from "../src/lib/product/workspace-items";
import {selectBalancedWorkspaceItems} from "../src/lib/product/workspace-selection";
import type {WorkspacePolicy} from "../src/lib/product/workspace-candidates";

const reviewed=JSON.parse(readFileSync(new URL("./fixtures/selection-relevance-reviewed-v2.json",import.meta.url),"utf8")) as {source:string;sha256:string};
assert.equal(createHash("sha256").update(reviewed.source).digest("hex"),reviewed.sha256);
const runtime=readFileSync(new URL("../src/lib/product/current-signal-relevance.ts",import.meta.url),"utf8");
const body=(source:string)=>source.slice(source.indexOf("const judicialActor")).replaceAll("assessCurrentSignalSelection","assessShadowSelection")
  .replaceAll("CurrentSignalSelectionReason","ShadowReason").replaceAll("CurrentSignalSelectionAssessment","ShadowAssessment");
assert.equal(body(runtime),body(reviewed.source),"Production predicates and scoring must be byte-identical to the reviewed v2 logic");
const fixture=JSON.parse(readFileSync(new URL("./fixtures/selection-relevance-2026-11-29.json",import.meta.url),"utf8")) as {
  now:string;policy:WorkspacePolicy;rows:Array<Omit<WorkspaceArticleRow,"published_at">&{published_at:string;status:string;reason:string}>;
};
const prior=JSON.parse(readFileSync(new URL("./fixtures/selection-relevance-reviewed-v2.json",import.meta.url),"utf8")) as {expectedCurrent:Array<{id:string;score:number;category:string}>};
const now=Date.parse(fixture.now),policy=fixture.policy;
const all=fixture.rows.map(row=>workspaceArticleToItem({...row,published_at:new Date(row.published_at)},policy));
const rows=new Map(fixture.rows.map(row=>[`workspace:${row.id}`,row]));
const selected=selectBalancedWorkspaceItems(all.filter(item=>rows.get(item.id)!.status==="selected"),policy,all.length,now);
const reviewNeeded=all.filter(item=>rows.get(item.id)!.status==="held"&&rows.get(item.id)!.reason==="review_needed");
const sourceIds=new Map(fixture.rows.map(row=>[`workspace:${row.id}`,row.source_id!]));
const input={selected,reviewNeeded,legacy:[],policy,limit:30,now,sourceIds};
const frozen=JSON.stringify({all,selected,reviewNeeded});
const actual=buildWorkspaceCurrentSignals(input);
assert.deepEqual(actual.map(item=>({id:item.id,score:item.workspace_relevance,category:item.category})),prior.expectedCurrent,"Integrated variant B must exactly reproduce reviewed shadow membership, order, scores and categories");
assert.equal(actual.filter(item=>item.geographic_tags.includes("BZ")).length,7);
const recovery=actual.find(item=>item.title_original.includes("18,816 Jobs"))!;
assert.ok(recovery);assert.equal(recovery.workspace_relevance,54);assert.equal(recovery.workspace_topic_unclassified,false);assert.equal(recovery.workspace_selection,"selected");
assert.equal(all.find(item=>item.id===recovery.id)!.workspace_relevance,22,"The underlying article assessment must remain unchanged");
assert.equal(JSON.stringify({all,selected,reviewNeeded}),frozen);
const routine=selected.find(item=>item.title_original.includes("Coconut Training"))!;
const legacy={...routine,id:"processed-legacy-copy",source_url:routine.source_url+"?utm_source=old#copy"};
assert.ok(!buildWorkspaceCurrentSignals({...input,legacy:[legacy]}).some(item=>item.id===legacy.id),"A cached URL copy cannot restore an excluded routine item");
const legacyOnly={...recovery,id:"processed-legacy-other",workspace_relevance:undefined,source_url:"https://fixture.example/legacy"};
assert.deepEqual(buildWorkspaceCurrentSignals({...input,selected:[],reviewNeeded:[],legacy:[legacyOnly]}),[legacyOnly],"Unrelated public fallback behavior is preserved");
for(const changes of [{published_at:new Date(now-8*86_400_000).toISOString()},{published_at:new Date(now+600_000).toISOString()},
  {published_at:""},{content_kind:"reference" as const},{workspace_relevance:45},{geographic_tags:["FR"]},{geographic_tags:[]}]) {
  const underlying=all.find(item=>item.id===recovery.id)!;
  assert.deepEqual(buildWorkspaceCurrentSignals({...input,selected:[],reviewNeeded:[{...underlying,...changes}]}),[],"Recovery cannot bypass the original material window, news kind, region or held-score bounds");
}
const control=assessCurrentSignalSelection({...routine,title_original:"Tribunal declara ilegal el uso de controles policiales en Belize",original_excerpt:"El fallo aborda la detención arbitraria.",workspace_relevance:22},policy);
assert.equal(control.score,54);assert.equal(control.reason,"judicial_rights_decision");
console.log("[smoke:current-signals-b] Reviewed v2 logic, exact frozen B replay (30 signals/7 Belize), source immutability, legacy URL exclusion and recovery admission bounds passed.");
