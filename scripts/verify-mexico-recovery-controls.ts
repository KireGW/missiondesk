import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import type {IntelligenceItem} from "../src/lib/types";
import {workspaceArticleToItem,type WorkspaceArticleRow} from "../src/lib/product/workspace-items";
import {assessWorkspaceText,workspaceRank} from "../src/lib/product/workspace-assessment";
import {selectBalancedWorkspaceItems,canonicalSignalUrl} from "../src/lib/product/workspace-selection";
import {buildWorkspaceCurrentSignals} from "../src/lib/product/current-signals-feed";
import {currentSignalRelevance} from "../src/lib/product/current-signals-order";
import {assessCurrentSignalSelection} from "../src/lib/product/current-signal-relevance";
import {analyzeCurrentSignals} from "../src/lib/product/current-signals";
import {evaluateCandidate,type WorkspacePolicy} from "../src/lib/product/workspace-candidates";
import {proposeMexico,consolidateMexicoProposals,newNewsQuality,electoralSchedule,type MexicoProposal} from "../src/lib/product/current-mexico-recovery";
import {proposeMexico as previousPropose,consolidateMexicoProposals as previousConsolidate} from "./experiments/mexico-recall-v2";
import {mexicoPriorityGate} from "../src/lib/product/current-mexico-priority";
import type {RecallRow} from "../src/lib/product/current-mexico-recovery";
interface Row extends Omit<WorkspaceArticleRow,"published_at"> {published_at:string|null;status:"selected"|"held"|"rejected"|null;reason:string|null;content_hash:string}
interface FeedItem {id:string;sourceId:string;url:string;title:string;excerpt:string;publishedAt:string|null;contentKind:"news"|"reference";countries:string[];contentHash:string;alreadyStored:boolean}
interface Feed {id:string;auditId?:string;url?:string;section?:string;available:number;error?:string;first20Items:FeedItem[];extraAfter20:FeedItem[]}
interface Source {id:string;name:string;language:string}
const read=(p:string)=>JSON.parse(readFileSync(p,"utf8")),digest=(p:string)=>createHash("sha256").update(readFileSync(p)).digest("hex");
const capture=read("scripts/fixtures/current-mexico-recall-2026-11-30.json") as {now:string;policy:WorkspacePolicy;rows:Row[];sources:Source[]};
const lock=read("scripts/fixtures/mexico-4560-controls-lock.json") as {hashes:Record<string,string>;runtime:Array<{path:string;sha256:string}>};
const verify=()=>{for(const [p,hash] of Object.entries(lock.hashes))if(p.endsWith(".json"))assert.equal(digest(p),hash,"Frozen input changed: "+p);};verify();
const now=Date.parse(capture.now),policy=capture.policy,inputSnapshot=JSON.stringify(capture);
const recent=(r:Row)=>r.published_at&&Date.parse(r.published_at)>now-7*86400000&&Date.parse(r.published_at)<=now+300000;
const item=(r:Row,p=policy)=>workspaceArticleToItem({...r,published_at:r.published_at?new Date(r.published_at):null},p);
const rows=capture.rows.filter(recent),sourceMap=new Map(capture.rows.map(r=>[`workspace:${r.id}`,r.source_id!]));
const mexicoIds=new Set(["el-financiero","el-universal-national","expansion-mexico","la-jornada-politica","no-mx-el-pais","no-mx-reforma"]);
const general=read("scripts/fixtures/current-recall-feed-snapshot-2026-11-30.json") as {results:Feed[]};
const sections=read("scripts/fixtures/current-mexico-section-feeds-2026-11-30.json") as {httpRequests:number;results:Feed[]};
assert.equal(sections.results.filter(f=>f.error).length,0,"Every probed section feed must be accounted for");
const freshRow=(f:FeedItem):Row=>{
  const s=capture.sources.find(s=>s.id===f.sourceId)!;
  const decision=evaluateCandidate({id:f.id,sourceId:f.sourceId,url:f.url,title:f.title,excerpt:f.excerpt,publishedAt:f.publishedAt,countries:f.countries,contentHash:f.contentHash,contentKind:f.contentKind},policy,now);
  return{id:f.id,source_id:f.sourceId,title:f.title,excerpt:f.excerpt,url:f.url,published_at:f.publishedAt,countries:f.countries,content_hash:f.contentHash,content_kind:f.contentKind,...decision,name:s.name,language:s.language};
};
const knownUrls=new Set(capture.rows.map(r=>canonicalSignalUrl(item(r))));
const uniqueNew=(list:FeedItem[])=>{
  const seen=new Set(knownUrls);return list.map(freshRow).filter(r=>{const key=canonicalSignalUrl(item(r));if(seen.has(key))return false;seen.add(key);return true;});
};
const depth=uniqueNew(general.results.filter(s=>mexicoIds.has(s.id)).flatMap(s=>s.extraAfter20??[]));
const targeted=uniqueNew(sections.results.flatMap(s=>s.first20Items??[]));
const combine=(a:Row[],b:Row[])=>{const seen=new Set(a.map(r=>canonicalSignalUrl(item(r))));return[...a,...b.filter(r=>{const k=canonicalSignalUrl(item(r));if(seen.has(k))return false;seen.add(k);return true;})];};
const basePool=(list:Row[],ids:Map<string,string>)=>{
  const accepted=list.filter(r=>r.status==="selected"&&recent(r)).sort((a,b)=>workspaceRank(b.score??0,b.published_at!,now)-workspaceRank(a.score??0,a.published_at!,now)||Date.parse(b.published_at!)-Date.parse(a.published_at!)||a.id.localeCompare(b.id)).slice(0,90);
  const selected=selectBalancedWorkspaceItems(accepted.map(r=>item(r)),policy,accepted.length,now);
  const review=list.filter(r=>r.status==="held"&&r.reason==="review_needed"&&r.content_kind==="news"&&recent(r)).sort((a,b)=>Date.parse(b.published_at!)-Date.parse(a.published_at!)||a.id.localeCompare(b.id)).slice(0,1000).map(r=>item(r));
  const copy=(i:IntelligenceItem)=>{const c=currentSignalRelevance(i,policy,ids.get(i.id)),a=assessCurrentSignalSelection(c,policy);return{...c,workspace_relevance:a.score,category:a.category};};
  const pool=[...selected.map(copy).filter(i=>(i.workspace_relevance??0)>=45),...review.map(copy).filter(i=>(i.workspace_relevance??0)>=45&&["substantial_job_loss","border_system_disruption","judicial_rights_decision"].includes(assessCurrentSignalSelection(currentSignalRelevance(review.find(x=>x.id===i.id)!,policy,ids.get(i.id)),policy).reason))];
  return{pool,input:{selected,reviewNeeded:review,legacy:[],policy,limit:30,now,sourceIds:ids}};
};
const rank=(pool:IntelligenceItem[],limit=30)=>analyzeCurrentSignals(selectBalancedWorkspaceItems(pool,policy,pool.length,now),limit,"apply").items;
const base=basePool(rows,sourceMap),baseline=rank(base.pool);
const scopes=[{name:"stored-only",extra:[] as Row[]},{name:"mexico-depth-60",extra:depth},{name:"mexico-section-20",extra:targeted},{name:"mexico-depth-and-section",extra:combine(depth,targeted)}];
const originalFetch=globalThis.fetch;globalThis.fetch=async()=>{throw new Error("Offline shadow must never call sources, models or services");};
try{
  const scenarios=[];
  for(const regionalMinimum of [55,60] as const)for(const scope of scopes)for(const recover of [false,true]) {
    const qualityExtra=scope.extra.filter(r=>newNewsQuality(r as RecallRow)),extraIds=new Set(qualityExtra.map(r=>`workspace:${r.id}`));
    const list=combine(rows,qualityExtra),ids=new Map([...sourceMap,...qualityExtra.map(r=>[`workspace:${r.id}`,r.source_id!] as const)]),b=basePool(list,ids);
    const context=list.map(r=>({row:r as RecallRow,item:item(r)}));
    const proposals=recover?list.flatMap(r=>{const p=proposeMexico(r as RecallRow,item(r),policy,now,context);return p&&!b.pool.some(i=>i.id===p.item.id)?[p]:[];}):[];
    const consolidated=consolidateMexicoProposals(proposals),full=[...b.pool,...consolidated.admitted.map(p=>p.item)];
    const eligible=full.filter(i=>mexicoPriorityGate(i,policy,regionalMinimum,ids.get(i.id)).allowed),current=rank(eligible),all=rank(eligible,10000);
    const focus=(i:IntelligenceItem)=>mexicoPriorityGate(i,policy,regionalMinimum,ids.get(i.id)).tier;
    const priorProposals=recover?list.flatMap(r=>{const p=previousPropose(r as RecallRow,item(r),policy,now);return p&&!b.pool.some(i=>i.id===p.item.id)?[p]:[];}):[];
    const priorGroups=previousConsolidate(priorProposals);
    const priorCurrent=rank([...b.pool,...priorGroups.admitted.map(p=>p.item)].filter(i=>mexicoPriorityGate(i,policy,regionalMinimum,ids.get(i.id)).allowed));
    const conservativeRules=new Set(["major_earthquake","earthquake_update","systemic_disappearances","national_investigation","electoral_rules","diplomatic_incident","organized_crime_attack","national_regulation","national_energy_disruption"]);
    const conservativeItems=rank([...b.pool,...consolidated.admitted.filter(p=>conservativeRules.has(p.rule)).map(p=>p.item)]
      .filter(i=>mexicoPriorityGate(i,policy,regionalMinimum,ids.get(i.id)).allowed));
    // Recovery may add Mexico evidence, but never lower the non-Mexico threshold.
    assert.ok(current.every(i=>focus(i)==="mexico"||(i.workspace_relevance??0)>=regionalMinimum));
    assert.ok(consolidated.admitted.every(p=>focus(p.item)==="mexico"));
    const title=(id:string)=>list.find(r=>`workspace:${r.id}`===id)?.title;
    scenarios.push({scope:scope.name,recover,regionalMinimum,mexicoMinimum:45,count:current.length,mexico:current.filter(i=>focus(i)==="mexico").length,regional:current.filter(i=>focus(i)==="regional").length,eligible:all.length,
      newPublicRows:scope.extra.length,newQualityRows:qualityExtra.length,recoveryProposals:proposals.length,afterConsolidation:consolidated.admitted.length,
      collectionChangeRequired:scope.extra.length>0,
      before:{count:priorCurrent.length,mexico:priorCurrent.filter(i=>focus(i)==="mexico").length,regional:priorCurrent.filter(i=>focus(i)==="regional").length},
      conservative:{count:conservativeItems.length,mexico:conservativeItems.filter(i=>focus(i)==="mexico").length,regional:conservativeItems.filter(i=>focus(i)==="regional").length,
        excludedRecoveryFamilies:["social_protection_reform"],
        items:conservativeItems.map(i=>({id:i.id,title:i.title_original,url:i.source_url,score:i.workspace_relevance,tier:focus(i)}))},
      items:current.map((i,index)=>({position:index+1,id:i.id,title:i.title_original,url:i.source_url,score:i.workspace_relevance,tier:focus(i),source:i.source_name,
        newSourceArticle:extraIds.has(i.id),recovery:consolidated.admitted.find(p=>p.item.id===i.id)?.rule,stage:consolidated.admitted.find(p=>p.item.id===i.id)?.stage})),
      recoveryAdded:consolidated.admitted.map(p=>({id:p.item.id,title:p.item.title_original,rule:p.rule,stage:p.stage,geography:p.geographyEvidence,corroboratedBy:p.geographyCorroborationIds,inCurrent:current.some(i=>i.id===p.item.id)})),
      quakeGroups:consolidated.quakeGroups.map(g=>({key:g.key,representative:title(g.representative),members:g.members.map(m=>m.item.title_original)})),
      quakeHeld:consolidated.held.map(h=>({...h,title:title(h.id)})),formalGroups:consolidated.groups.map(g=>({...g,members:g.members.map(id=>title(id)),representative:title(g.representative)})),
      electionCycleInferences:consolidated.electionCycleInferences,
      newMexico:current.filter(i=>focus(i)==="mexico"&&!baseline.some(j=>j.id===i.id)).map(i=>i.title_original)});
  }
  type ContextSpec={id?:string;title:string;excerpt:string;url:string;source_id?:string;ageHours?:number;published_at?:string;status?:string;content_kind?:string};
  type Case={contexts?:ContextSpec[];published_at?:string;id:string;split:string;title:string;excerpt:string;rule:string|null;stage:string|null;url?:string;source_id?:string;ageDays?:number;content_kind?:string;undated?:boolean;status?:string};
  const priorControls=read("scripts/fixtures/mexico-recall-v2-controls.json") as {cases:Case[]};
  const freshControls=read("scripts/fixtures/mexico-recall-v2-fresh-controls.json") as {cases:Case[]};
  const v3Controls=read("scripts/fixtures/mexico-recall-v3-controls.json") as {cases:Case[]};
  const validationRepair=read("scripts/fixtures/mexico-recall-v3-validation-repair.json") as {initialMalformedCase:Case;correctedExpectation:{rule:string;stage:string;reason:string};cases:Case[]};
  const adjudicatedV3=v3Controls.cases.map(c=>c.id==="context-asking"?{...c,split:"corrected-regression-v3",rule:validationRepair.correctedExpectation.rule,stage:validationRepair.correctedExpectation.stage}
    :{...c,split:c.split==="fresh-validation-v3"?"regression-v3":c.split});
  const controls={cases:[...priorControls.cases.map(c=>({...c,split:"regression-v2"})),...freshControls.cases.map(c=>({...c,split:"regression-v2.1"})),...adjudicatedV3,...validationRepair.cases]};
  const checks:Array<{id:string;split:string;homeCountry:string;expected:string|null;actual:string|null;expectedStage:string|null;actualStage:string|null;passed:boolean}>=[];
  for(const c of controls.cases)for(const homeCountry of ["NO","SE"] as const) {
    const p={...policy,homeCountry},r={...rows[0],id:`control-${c.id}`,title:c.title,excerpt:c.excerpt,source_id:c.source_id??"fixture",url:c.url??"https://fixture.example/news",published_at:c.undated?null:c.published_at??new Date(now-(c.ageDays??0)*86400000-1000).toISOString(),status:c.status??"held",reason:"review_needed",score:22,content_kind:c.content_kind??"news"} as Row;
    const context=(c.contexts??[]).map((ref,index)=>{const row={...rows[0],id:ref.id??(c.id+"-ref-"+index),title:ref.title,excerpt:ref.excerpt,url:ref.url,source_id:ref.source_id??"expansion-mexico",published_at:ref.published_at??new Date(now-(ref.ageHours??24)*3600000).toISOString(),score:22,status:ref.status??"held",reason:"review_needed",content_kind:ref.content_kind??"news"} as Row;return{row:row as RecallRow,item:item(row,p)};});
    const value=item(r,p),before=JSON.stringify({r,value,context}),result=proposeMexico(r as RecallRow,value,p,now,context);
    assert.equal(JSON.stringify({r,value,context}),before);checks.push({id:c.id,split:c.split,homeCountry,expected:c.rule,actual:result?.rule??null,expectedStage:c.stage,actualStage:result?.stage??null,passed:(result?.rule??null)===c.rule&&(result?.stage??null)===c.stage});
  }
  const q=(id:string,city:string,clock:string,host:string,hours=0,magnitude=6.8)=>{
    const r={...rows[0],id,title:`Sismo de ${magnitude} en México`,excerpt:`El epicentro está a 30 kilómetros de ${city}, en Chiapas. Se registró a las ${clock}.`,url:`https://${host}/${id}`,published_at:new Date(now-hours*3600000).toISOString(),score:22,status:"held",reason:"review_needed",content_kind:"news"} as Row;
    const proposal=proposeMexico(r,item(r),policy,now);assert.ok(proposal);return proposal;
  };
  const qa=q("qa","Tonalá","07:36","a.example"),qb=q("qb","Tonalá","07:36","b.example");
  assert.equal(consolidateMexicoProposals([qa,qb]).admitted.length,1);
  const other=q("qc","Arriaga","08:20","c.example"),other2=q("qd","Arriaga","08:20","d.example");
  assert.equal(consolidateMexicoProposals([qa,qb,other,other2]).admitted.length,2,"Distinct epicentres cannot merge");
  const later=q("qe","Tonalá","09:10","c.example"),later2=q("qf","Tonalá","09:10","d.example");
  assert.equal(consolidateMexicoProposals([qa,qb,later,later2]).admitted.length,2,"Different reported occurrence times cannot merge");
  const chain=consolidateMexicoProposals([q("chain-a","Tonalá","07:36","a.example",0),q("chain-b","Tonalá","07:36","b.example",5),q("chain-c","Tonalá","07:36","c.example",10)]);
  assert.ok(chain.quakeGroups.every(g=>Math.max(...g.members.map(p=>Date.parse(p.item.published_at)))-Math.min(...g.members.map(p=>Date.parse(p.item.published_at)))<=6*3600000),"Pairwise six-hour limit prevents chaining");
  assert.equal(consolidateMexicoProposals([qa]).admitted.length,0,"One uncorroborated source stays for review");
  assert.equal(consolidateMexicoProposals([qa,{...qb,item:{...qb.item,source_url:"https://a.example/other"}}]).admitted.length,0,"Two URLs of one publisher are not independent corroboration");
  assert.deepEqual(consolidateMexicoProposals([qb,qa]).admitted.map(p=>p.item.id),consolidateMexicoProposals([qa,qb]).admitted.map(p=>p.item.id));
  const response={...qa,rule:"earthquake_update",stage:"response",item:{...qa.item,id:"quake-response",title_original:"Sheinbaum responde: abren refugios tras sismo"}};
  assert.equal(consolidateMexicoProposals([qa,qb,response]).admitted.length,2,"A substantive response remains separate");
  const template:MexicoProposal={...qa,rule:"electoral_rules",stage:"scheduled_vote",object:"parliamentary_representation",quake:undefined,item:{...qa.item,title_original:"INE votará pluris de 2027",original_excerpt:"El Consejo General analizará una fórmula de 5%."}};
  const duplicate={...template,item:{...template.item,id:"election-other",source_url:"https://b.example/election",title_original:"INE analizará representación proporcional en 2027"}};
  assert.equal(consolidateMexicoProposals([template,duplicate]).admitted.length,1);
  assert.equal(consolidateMexicoProposals([template,{...duplicate,stage:"decision"}]).admitted.length,2,"An actual decision cannot merge with the scheduled vote");
  assert.equal(consolidateMexicoProposals([template,{...duplicate,item:{...duplicate.item,original_excerpt:"El Consejo General aprueba una fórmula de 8%."}}]).admitted.length,2,"Changed substantive percentages must remain");
  const publication={...template,rule:"national_regulation",stage:"publication",object:"fuel_toll_payments",item:{...template.item,title_original:"SHCP publica reglas de efectivo",original_excerpt:"El plazo será de 15 días."}};
  assert.equal(consolidateMexicoProposals([publication,{...duplicate,rule:"national_regulation",stage:"clarification",object:"fuel_toll_payments"}]).admitted.length,2,"Publication and corrective clarification remain distinct");
  assert.equal(consolidateMexicoProposals([publication,{...publication,item:{...publication.item,id:"new-deadline",original_excerpt:"El plazo será de 30 días."}}]).admitted.length,2,"A changed implementation deadline is a distinct development");
  assert.equal(consolidateMexicoProposals([{...publication,item:{...publication.item,original_excerpt:"Decreto 123 detalla la obligación."}},
    {...publication,item:{...publication.item,id:"other-instrument",original_excerpt:"Decreto 456 detalla la obligación."}}]).admitted.length,2,"Different legal instruments remain separate");
  const outside={...policy,countries:["BZ"] as const};assert.equal(proposeMexico({...rows[0],title:"Sismo de 6.8 en México",status:"held",reason:"review_needed"} as RecallRow,item(rows[0]),outside,now),null);
  for(const threshold of [55,60] as const)for(const country of policy.countries.filter(c=>c!=="MX")) {
    const regional={...item(rows[0]),title_original:`National event in ${country}`,geographic_tags:[country],workspace_relevance:threshold-1};
    assert.equal(mexicoPriorityGate(regional,policy,threshold).allowed,false);assert.ok(mexicoPriorityGate({...regional,workspace_relevance:threshold},policy,threshold).allowed);
  }
  const pairChecks:Array<{id:string;homeCountry:string;passed:boolean}>=[];
  const realFixes:Array<{homeCountry:string;energyBefore:string|null;energyAfter:string;clarificationBefore:string|null;clarificationAfter:string;ineBefore:number;ineAfter:number;inferredCycle:string;meetingDate:string}>=[];
  const allEvidence=combine(rows,combine(depth,targeted));
  const find=(prefix:string)=>{const r=allEvidence.find(r=>r.title.startsWith(prefix));assert.ok(r,"Real case missing: "+prefix);return r;};
  for(const homeCountry of ["NO","SE"] as const) {
    const p={...policy,homeCountry},context=allEvidence.map(r=>({row:r as RecallRow,item:item(r,p)}));
    const proposal=(r:Row)=>{const result=proposeMexico(r as RecallRow,item(r,p),p,now,context);assert.ok(result,r.title);return result;};
    const check=(id:string,work:()=>void)=>{work();pairChecks.push({id,homeCountry,passed:true});};
    const energyRow=find("Para operaciones refinería"),clarifyRow=find("¿No traes"),publicationRow=find("Más vigilancia y menos tiempos");
    const energy=proposal(energyRow),clarified=proposal(clarifyRow),published=proposal(publicationRow);
    check("real-operational-consequence",()=>{assert.equal(energy.rule,"national_energy_disruption");assert.equal(energy.stage,"operational_impact");assert.equal(energy.item.category,"energy");assert.ok(consolidateMexicoProposals([qa,qb,energy]).admitted.some(x=>x.item.id===energy.item.id));});
    check("real-government-clarification",()=>{assert.equal(clarified.rule,"national_regulation");assert.equal(clarified.stage,"clarification");assert.ok(clarified.geographyCorroborationIds?.includes(published.item.id));assert.equal(consolidateMexicoProposals([published,clarified]).admitted.length,2);});
    const meetingRow=find("Avala hoy el INE"),cycleRow=find("INE pone sobre"),meeting=proposal(meetingRow),cycle=proposal(cycleRow);
    const rawSnapshot=JSON.stringify([meetingRow,cycleRow,meeting,cycle]);
    const combined=consolidateMexicoProposals([meeting,cycle]);
    check("real-ine-missing-year",()=>{assert.equal(combined.admitted.length,1);assert.equal(combined.electionCycleInferences.length,1);assert.equal(combined.electionCycleInferences[0].cycle,"2027");assert.equal(combined.electionCycleInferences[0].meetingDate,"2026-11-30");assert.equal(JSON.stringify([meetingRow,cycleRow,meeting,cycle]),rawSnapshot);});
    check("real-ine-input-order",()=>assert.deepEqual(consolidateMexicoProposals([cycle,meeting]).admitted.map(x=>x.item.id),combined.admitted.map(x=>x.item.id)));
    check("real-ine-mexico-calendar",()=>{assert.equal(electoralSchedule(cycle).date,"2026-11-30");assert.equal(electoralSchedule(meeting).date,"2026-11-30");});
    const changed=(base:Row,id:string,title:string,excerpt:string,date=base.published_at)=>proposal({...base,id,title,excerpt,published_at:date});
    const tomorrow=changed(cycleRow,"v3-tomorrow","INE votará diputados plurinominales de 2027 mañana","El Consejo General analizará la representación proporcional.",capture.now);
    check("ine-different-meetings",()=>assert.equal(consolidateMexicoProposals([meeting,cycle,tomorrow]).admitted.length,2));
    const sunday=changed(cycleRow,"v3-sunday","INE votará diputados plurinominales de 2027 este domingo","El Consejo General analizará la fórmula.","2026-11-30T03:09:48.000Z");
    check("ine-sunday-is-not-monday",()=>{assert.equal(electoralSchedule(sunday).date,"2026-11-29");assert.equal(consolidateMexicoProposals([meeting,cycle,sunday]).admitted.length,2);});
    const differentCycle=changed(cycleRow,"v3-cycle-2028",cycleRow.title,cycleRow.excerpt.replaceAll("2027","2028"));
    check("ine-explicit-cycle-conflict",()=>{const result=consolidateMexicoProposals([meeting,cycle,differentCycle]);assert.equal(result.admitted.length,3);assert.equal(result.electionCycleInferences.length,0);});
    const undatedMeeting=changed(meetingRow,"v3-no-schedule","INE votará fórmula de diputados plurinominales","El Consejo General analizará la representación proporcional.",capture.now);
    check("ine-missing-schedule-not-inferred",()=>{assert.equal(electoralSchedule(undatedMeeting).explicit,false);assert.equal(consolidateMexicoProposals([undatedMeeting,cycle]).admitted.length,2);});
    const five=changed(cycleRow,"v3-five-percent",cycleRow.title,cycleRow.excerpt+" La fórmula será de 5%."),eight=changed(cycleRow,"v3-eight-percent",cycleRow.title,cycleRow.excerpt+" La fórmula será de 8%.");
    check("ine-changed-formula-not-bridged",()=>{const result=consolidateMexicoProposals([meeting,five,eight]);assert.equal(result.admitted.length,2);assert.ok(result.admitted.some(x=>x.item.original_excerpt.includes("5%")));assert.ok(result.admitted.some(x=>x.item.original_excerpt.includes("8%")));});
    const senators=changed(cycleRow,"v3-senators",cycleRow.title.replaceAll("diputados","senadores"),cycleRow.excerpt.replaceAll("diputados","senadores"));
    check("ine-different-office",()=>assert.equal(consolidateMexicoProposals([meeting,cycle,senators]).admitted.length,2));
    const decision=changed(cycleRow,"v3-decision","INE aprueba fórmula de diputados plurinominales en México para 2027","El Consejo General adoptó el acuerdo.",capture.now);
    check("ine-decision-vs-scheduled",()=>{assert.equal(decision.stage,"decision");assert.equal(consolidateMexicoProposals([meeting,cycle,decision]).admitted.length,2);});
    const ambiguous=changed(cycleRow,"v3-ambiguous-day","INE votará diputados plurinominales de 2027 el lunes o martes","El Consejo General analizará la representación proporcional.",capture.now);
    check("ine-ambiguous-date-not-merged",()=>{assert.equal(electoralSchedule(ambiguous).ambiguous,true);assert.equal(consolidateMexicoProposals([cycle,ambiguous]).admitted.length,2);});
    check("selected-items-never-recovered",()=>{for(const r of [energyRow,clarifyRow,meetingRow,cycleRow])assert.equal(proposeMexico({...r,status:"selected"} as RecallRow,item(r,p),p,now,context),null);});
    realFixes.push({homeCountry,energyBefore:previousPropose(energyRow as RecallRow,item(energyRow,p),p,now)?.rule??null,energyAfter:energy.rule,
      clarificationBefore:previousPropose(clarifyRow as RecallRow,item(clarifyRow,p),p,now)?.rule??null,clarificationAfter:clarified.stage,
      ineBefore:previousConsolidate([previousPropose(meetingRow as RecallRow,item(meetingRow,p),p,now)!,previousPropose(cycleRow as RecallRow,item(cycleRow,p),p,now)!]).admitted.length,
      ineAfter:combined.admitted.length,inferredCycle:combined.electionCycleInferences[0].cycle,meetingDate:combined.electionCycleInferences[0].meetingDate});
  }
  verify();assert.equal(JSON.stringify(capture),inputSnapshot);
  const report={runtimeRuleVersion:"mexico-current-45-60-v1",asOf:capture.now,runAt:new Date().toISOString(),activeEngineChanged:false,databaseWrites:0,activationPerformed:false,sourceCallsInReplay:0,newSourceAuditHttpRequests:0,reusedSourceAuditHttpRequests:sections.httpRequests,modelCalls:0,
    corpus:{stored:capture.rows.length,recent:rows.length,existingCurrent:baseline.length,mexicoDepthNew:depth.length,sectionNew:targeted.length},scenarios,
    controls:{templates:controls.cases.length,checks:checks.length,passed:checks.filter(c=>c.passed).length,failures:checks.filter(c=>!c.passed),splits:[...new Set(checks.map(c=>c.split))].map(split=>({split,checks:checks.filter(c=>c.split===split).length,passed:checks.filter(c=>c.split===split&&c.passed).length})),
      independentPublisherCorroboration:true,distinctEpicentresAndTimes:true,noChainMerging:true,distinctResponses:true,stagesAndChangedFactsPreserved:true,regionalThresholdGuards:24,profileScopeGuard:true},
    sourceAudit:sections.results.map(s=>({publisher:s.id,section:s.section,url:s.url,available:s.available,first20:s.first20Items.length,error:s.error})),
    realFixes,pairChecks,frozenInputHashesVerified:true,inputSnapshotUnchanged:true,
    validationAdjudication:{initialReport:"reports/mexico-recall-shadow-v3-initial.json",initialPassed:256,initialChecks:258,malformedCase:validationRepair.initialMalformedCase,correctedExpectation:validationRepair.correctedExpectation,
      rulesChangedAfterInitialRun:false,freshValidationTemplates:validationRepair.cases.length},
    scopeBoundary:{storedOnlyRecoveryIsCurrentSignalsOnly:true,sourceExpansionNeedsCollectionChanges:true,
      note:"The 30-item source-coverage scenarios use public articles that are not in today's store. Publishing those scenarios would require a separately reviewed collection change and could expand search/archive material. They cannot be presented as a Current-only postfilter."},
    limitations:["One current regional pilot snapshot; older feed-depth responses are reused for an isolated 20-to-60 comparison.","Editorial labels are agent-authored, not independent human validation or full-text fact verification.","Production recovery predicates are exercised offline; this test performs no collection or database writes.","Only independently corroborated quake epicentres are automatically recovered; ambiguous or single-source quakes stay for review.","Targeted feeds were read separately; category feed content can still overlap or contain commentary.","55 is a sensitivity comparison; 60 is the regional threshold chosen for this release."]};
  writeFileSync("reports/mexico-4560-controls.json",JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify({corpus:report.corpus,scenarios:scenarios.map(s=>({scope:s.scope,recover:s.recover,regionalMinimum:s.regionalMinimum,count:s.count,mexico:s.mexico,regional:s.regional,recovery:s.afterConsolidation,quakeGroups:s.quakeGroups.length})),controls:report.controls},null,2));
}finally{globalThis.fetch=originalFetch;}
