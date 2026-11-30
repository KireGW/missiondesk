import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import type {IntelligenceItem} from "../src/lib/types";
import {assessWorkspaceText} from "../src/lib/product/workspace-assessment";
import {evaluateCandidate,type WorkspacePolicy} from "../src/lib/product/workspace-candidates";
import {workspaceArticleToItem,type WorkspaceArticleRow} from "../src/lib/product/workspace-items";
import {selectBalancedWorkspaceItems} from "../src/lib/product/workspace-selection";
import {currentSignalRelevance} from "../src/lib/product/current-signals-order";
import {selectCurrentSignalItems} from "../src/lib/product/current-signals";
import {assessShadowSelection} from "./experiments/selection-relevance";

type Row=Omit<WorkspaceArticleRow,"published_at">&{published_at:string;status:"selected"|"held";reason:string};
const capture=JSON.parse(readFileSync(new URL("./fixtures/selection-relevance-2026-11-29.json",import.meta.url),"utf8")) as {now:string;policy:WorkspacePolicy;rows:Row[]};
const v2=process.argv.includes("--v2"),developmentOnly=process.argv.includes("--development-only");
assert.ok(v2,"Use --v2; the original v1 rules/results are archived and must not be overwritten by revised rules");
assert.ok(!developmentOnly||v2,"Development-only mode is for v2");
const casesFile=new URL(v2?"./fixtures/selection-relevance-cases-v2.json":"./fixtures/selection-relevance-cases.json",import.meta.url);
const caseFixture=JSON.parse(readFileSync(casesFile,"utf8")) as {cases:Array<{id:string;split:string;title:string;excerpt:string;expected:string;mustKeep?:boolean;mustProtect?:string[];mustNotProtect?:string[]}>};
const cases={cases:caseFixture.cases.filter(test=>!developmentOnly||test.split!=="validation-v2")};
const splits=v2?["known-regression","calibration-v2",...(!developmentOnly?["validation-v2"]:[])]:["calibration","holdout"];
const rulesFile=new URL("../src/lib/product/current-signal-relevance.ts",import.meta.url);
const digest=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
const rulesHash=digest(readFileSync(rulesFile)),fixtureHash=digest(readFileSync(casesFile));
const now=Date.parse(capture.now),policy=capture.policy;
const fetchBefore=globalThis.fetch;
globalThis.fetch=async()=>{throw new Error("Shadow experiment must not fetch sources, call models or write to services");};
try {
  const manifest=JSON.parse(readFileSync(new URL("./fixtures/selection-relevance-reviewed-v2.json",import.meta.url),"utf8")) as {baselineRuntimeSha1:Record<string,string>};
  const runtimeModules=["workspace-assessment","workspace-candidates","workspace-items","workspace-geography","workspace-text","workspace-selection","current-signals-order","current-signals","source-text","profiles"];
  for(const ruleModule of runtimeModules) {
    const path=`src/lib/product/${ruleModule}.ts`;
    assert.equal(createHash("sha1").update(readFileSync(path)).digest("hex"),manifest.baselineRuntimeSha1[path],"Replay must use deployed baseline rules: "+path);
  }
  const data=JSON.stringify(capture);
  const rows=capture.rows.map(row=>({...row,published_at:new Date(row.published_at)}));
  const byId=new Map(rows.map(row=>[`workspace:${row.id}`,row]));
  const all=rows.map(row=>workspaceArticleToItem(row,policy));
  const sourceIds=new Map<string,string>(rows.map(row=>[`workspace:${row.id}`,row.source_id!]));
  const eligible=all.filter(item=>byId.get(item.id)!.status==="selected");
  assert.equal(all.length,286);assert.equal(eligible.length,32);
  let baselineDecisionsReproduced=0;
  for(const row of capture.rows) {
    const decision=evaluateCandidate({id:row.id,sourceId:row.source_id!,url:row.url,title:row.title,excerpt:row.excerpt,publishedAt:row.published_at,
      countries:row.countries,contentHash:"captured",contentKind:row.content_kind},policy,now);
    assert.deepEqual({status:decision.status,score:decision.score,reason:decision.reason},{status:row.status,score:row.score,reason:row.reason},"Frozen stored decision must reproduce: "+row.title);
    baselineDecisionsReproduced++;
  }
  const corrected=all.map(item=>currentSignalRelevance(item,policy,sourceIds.get(item.id)));
  const rank=(items:IntelligenceItem[])=>selectCurrentSignalItems(selectBalancedWorkspaceItems(items,policy,items.length,now),30);
  const originalOrder=selectBalancedWorkspaceItems(eligible,policy,eligible.length,now);
  const baseline=rank(originalOrder.map(item=>currentSignalRelevance(item,policy,sourceIds.get(item.id))));
  assert.equal(baseline.length,30);
  const assessments=new Map(corrected.map(item=>[item.id,assessShadowSelection(item,policy)]));
  const valid=(item:IntelligenceItem)=>{
    const row=byId.get(item.id)!;
    return row.content_kind!=="reference" && (row.status==="selected"||row.reason==="review_needed") && item.geographic_tags.some(country=>policy.countries.includes(country as typeof policy.countries[number]));
  };
  const changed=(item:IntelligenceItem):IntelligenceItem=>{
    const assessment=assessments.get(item.id)!;
    return {...item,workspace_relevance:assessment.score,category:assessment.category};
  };
  // A uses only already-accepted material; B additionally simulates two explicit missing-topic rules.
  const precisionPool=corrected.filter(item=>byId.get(item.id)!.status==="selected" && assessments.get(item.id)!.score>=45).map(changed);
  const expandedPool=corrected.filter(item=>valid(item)&&assessments.get(item.id)!.score>=45).map(changed);
  const precision=rank(precisionPool),expanded=rank(expandedPool);
  assert.deepEqual(rank([...precisionPool].reverse()).map(item=>item.id),precision.map(item=>item.id),"Input order cannot change the precision experiment");
  assert.deepEqual(rank([...expandedPool].reverse()).map(item=>item.id),expanded.map(item=>item.id),"Input order cannot change the expanded experiment");
  const countryCounts=(items:IntelligenceItem[])=>Object.fromEntries(policy.countries.map(country=>[country,items.filter(item=>item.geographic_tags.includes(country)).length]));
  assert.equal(countryCounts(baseline).BZ,10);
  const protectedPrefixes=["UN Committee Questions Belize","Belize Marks Commencement","Stakeholders Review Belize","Did U.S. Ambassador","Mexican Ambassador Highlights","Belize Would Lead","Senior Counsel Eamon Courtenay"];
  const protectedItems=protectedPrefixes.map(prefix=>all.find(item=>item.title_original.startsWith(prefix))!);
  assert.ok(protectedItems.every(Boolean));
  const importantBelize=protectedItems.map(item=>({title:item.title_original,baselinePosition:baseline.findIndex(entry=>entry.id===item.id)+1,
    precisionPosition:precision.findIndex(entry=>entry.id===item.id)+1,expandedPosition:expanded.findIndex(entry=>entry.id===item.id)+1}));
  assert.ok(importantBelize.every(item=>item.baselinePosition>0&&item.precisionPosition>0&&item.expandedPosition>0),"Every explicitly reviewed important Belize story must survive both variants");

  const countryNames={MX:"Mexico",NI:"Nicaragua",CR:"Costa Rica",GT:"Guatemala",HN:"Honduras",SV:"El Salvador",BZ:"Belize"};
  const controls:Array<{id:string;split:string;home:string;country:string;expected:string;actual:string;matches:boolean;protectionMatches:boolean;mustKeep:boolean;baselineRetained:boolean;retained:boolean;oldScore:number;newScore:number;category:string;protectedBy:string[]}>=[];
  // Freeze rules/labels before running either split. Never tune on holdout failures in this run.
  for(const split of splits) {
    assert.equal(digest(readFileSync(rulesFile)),rulesHash);assert.equal(digest(readFileSync(casesFile)),fixtureHash);
    for(const test of cases.cases.filter(test=>test.split===split))for(const homeCountry of ["NO","SE"] as const)for(const country of policy.countries) {
      const title=test.title.replaceAll("{country}",countryNames[country]),excerpt=test.excerpt.replaceAll("{country}",countryNames[country]);
      const testPolicy={...policy,homeCountry};
      const assessment=assessWorkspaceText(title,excerpt,testPolicy,undefined,{contextualEconomicEvents:true});
      const item={...all[0],title_original:title,original_excerpt:excerpt,category:assessment.category,geographic_tags:assessment.countries,
        workspace_relevance:assessment.score,workspace_relevance_reasons:assessment.evidence};
      const before=JSON.stringify(item),result=assessShadowSelection(item,testPolicy);
      assert.equal(JSON.stringify(item),before,"Experimental assessment must not mutate items");
      const protectionMatches=(test.mustProtect??[]).every(reason=>result.protectedBy.includes(reason))&&(test.mustNotProtect??[]).every(reason=>!result.protectedBy.includes(reason));
      controls.push({id:test.id,split,home:homeCountry,country,expected:test.expected,actual:result.reason,matches:result.reason===test.expected,protectionMatches,
        mustKeep:!!test.mustKeep,baselineRetained:assessment.score>=45,retained:result.score>=45,oldScore:assessment.score,newScore:result.score,category:result.category,protectedBy:result.protectedBy});
    }
  }
  let invariantGroups=0;
  for(const test of cases.cases)for(const home of ["NO","SE"]) {
    const group=controls.filter(row=>row.id===test.id&&row.home===home);
    assert.equal(group.length,7);assert.equal(new Set(group.map(row=>JSON.stringify({rule:row.actual,score:row.newScore,category:row.category,retained:row.retained,protectedBy:row.protectedBy}))).size,1,"Country replacement changes the outcome: "+test.id);invariantGroups++;
  }
  const summaries=splits.map(split=>{
    const subset=controls.filter(row=>row.split===split),ids=[...new Set(subset.map(row=>row.id))];
    return {split,templates:ids.length,templatesPassing:ids.filter(id=>subset.filter(row=>row.id===id).every(row=>row.matches&&row.protectionMatches&&(!row.mustKeep||row.retained))).length,
      countryAndProfileChecks:subset.length,checksMatching:subset.filter(row=>row.matches).length,
      importantChecks:subset.filter(row=>row.mustKeep).length,importantBaselineRetained:subset.filter(row=>row.mustKeep&&row.baselineRetained).length,
      importantRetained:subset.filter(row=>row.mustKeep&&row.retained).length,importantNewlyLost:subset.filter(row=>row.mustKeep&&row.baselineRetained&&!row.retained).length,
      failures:subset.filter(row=>!row.matches||!row.protectionMatches||row.mustKeep&&!row.retained)};
  });
  const historical=JSON.parse(readFileSync(new URL("./fixtures/current-signals-2026-11-12.json",import.meta.url),"utf8")) as {
    now:string;policy:WorkspacePolicy;rows:Array<Omit<WorkspaceArticleRow,"published_at">&{published_at:string}>;responseId:string;keptThreatId:string;suppressedIds:string[];
  };
  const historicalItems=historical.rows.map(row=>currentSignalRelevance(workspaceArticleToItem({...row,published_at:new Date(row.published_at)},historical.policy),historical.policy,row.source_id));
  const oldCurrent=selectCurrentSignalItems(selectBalancedWorkspaceItems(historicalItems,historical.policy,historicalItems.length,Date.parse(historical.now)),30);
  const historicalChanges=historicalItems.map(item=>({item,result:assessShadowSelection(item,historical.policy)}));
  const historicalPool=historicalChanges.filter(({result})=>result.score>=45).map(({item,result})=>({...item,workspace_relevance:result.score,category:result.category}));
  const historicalCurrent=selectCurrentSignalItems(selectBalancedWorkspaceItems(historicalPool,historical.policy,historicalPool.length,Date.parse(historical.now)),30);
  assert.ok(historicalCurrent.some(item=>item.id===historical.responseId),"Sheinbaum's distinct response must remain");
  const historicalThreat=historicalCurrent.findIndex(item=>item.id===historical.keptThreatId),historicalJalisco=historicalCurrent.findIndex(item=>item.title_original.includes("Nuevo golpe al Cartel Jalisco"));
  assert.ok(historicalThreat>=0&&historicalThreat<historicalJalisco,"Fresh tariff threat must remain before Jalisco");
  assert.ok(historical.suppressedIds.every(id=>!historicalCurrent.some(item=>item.id===id)),"Existing deduplication must remain");
  const describe=(items:IntelligenceItem[])=>({count:items.length,countries:countryCounts(items),items:items.map((item,index)=>({position:index+1,title:item.title_original,id:item.id,countries:item.geographic_tags,score:item.workspace_relevance,category:item.category}))});
  const deltas=corrected.map(item=>({item,result:assessments.get(item.id)!,row:byId.get(item.id)!})).filter(({item,result})=>result.score!==item.workspace_relevance||result.category!==item.category)
    .map(({item,result,row})=>({id:item.id,title:item.title_original,countries:item.geographic_tags,originalStatus:row.status,originalReason:row.reason,
      oldScore:item.workspace_relevance,newScore:result.score,oldCategory:item.category,newCategory:result.category,rule:result.reason,protectedBy:result.protectedBy,
      baselinePosition:baseline.findIndex(entry=>entry.id===item.id)+1,precisionPosition:precision.findIndex(entry=>entry.id===item.id)+1,expandedPosition:expanded.findIndex(entry=>entry.id===item.id)+1}));
  const unchangedSnapshot=JSON.stringify(capture)===data;assert.ok(unchangedSnapshot);
  const report={mode:"offline-shadow",version:v2?"v2":"v1",developmentOnly,asOf:capture.now,runAt:new Date().toISOString(),corpusSize:all.length,baselineDecisionsReproduced,rulesHash,editorialFixturesHash:fixtureHash,
    countryQuotas:false,sourceWeights:false,activeEngineChanged:false,sourceFetches:0,modelCalls:0,databaseWrites:0,inputSnapshotUnchanged:unchangedSnapshot,
    baseline:describe(baseline),precisionOnly:{eligible:precisionPool.length,...describe(precision)},expandedTopicExperiment:{eligible:expandedPool.length,...describe(expanded)},
    importantBelize,realMaterialChanges:deltas,syntheticResults:summaries,countryInvariance:{countries:7,profiles:2,templates:cases.cases.length,groups:invariantGroups,checks:controls.length,allInvariant:true},
    historicalReplay:{candidates:historicalItems.length,currentCount:historicalCurrent.length,sheinbaumRetained:true,tariffBeforeJalisco:true,existingDeduplicationPreserved:true,
      sameCurrentOrder:JSON.stringify(oldCurrent.map(item=>item.id))===JSON.stringify(historicalCurrent.map(item=>item.id)),
      changed:historicalChanges.filter(({item,result})=>result.score!==item.workspace_relevance||result.category!==item.category).map(({item,result})=>({title:item.title_original,rule:result.reason}))},
    allScopedChecksPassed:summaries.every(summary=>summary.failures.length===0),activationPerformed:false,
    limitations:["Editorial labels were authored by the developer agent; they are not an independent human review.","Country substitutions test invariance, not representative real news from every country.","The live replay covers one seven-day snapshot and one regional profile.","Variant B would need access to held material; a Current-signals-only postfilter cannot recover articles excluded upstream.","English/Spanish patterns and explicit country evidence only; ambiguous material is retained or left for review.","No changes to the active engine or deployment are made by this script."]};
  writeFileSync(v2?`reports/selection-relevance-shadow-2026-11-30-v2${developmentOnly?"-development":""}.json`:"reports/selection-relevance-shadow-2026-11-29.json",JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify({mode:report.mode,corpus:all.length,baseline:report.baseline.countries,precision:{count:precision.length,countries:report.precisionOnly.countries},expanded:{count:expanded.length,countries:report.expandedTopicExperiment.countries},
    importantBelizeRetained:importantBelize.length,changes:deltas,synthetic:summaries,countryInvariance:report.countryInvariance,allScopedChecksPassed:report.allScopedChecksPassed},null,2));
}finally{globalThis.fetch=fetchBefore;}
