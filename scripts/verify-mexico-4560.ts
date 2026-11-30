import assert from "node:assert/strict";
import {AsyncLocalStorage} from "node:async_hooks";
import {randomUUID,createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {registerHooks} from "node:module";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {mock} from "node:test";
import {Pool} from "pg";
import {JSDOM} from "jsdom";
import type {ReactNode} from "react";
import type {PersonalFeed} from "../src/lib/product/feed";
import type {PersonalPreferences} from "../src/lib/product/profiles";
import {workspacePolicyKey} from "../src/lib/product/workspace-candidates";
import {workspaceArticleToItem,type WorkspaceArticleRow} from "../src/lib/product/workspace-items";
import {selectBalancedWorkspaceItems} from "../src/lib/product/workspace-selection";
import {getPersonalSelections,changePersonalSelection} from "../src/lib/product/selections-store";
import {initializeCurrentReview,getCurrentReview} from "../src/lib/product/current-review-store";
import {searchWorkspace,parseWorkspaceSearch} from "../src/lib/product/workspace-search";

const ownerFile=process.env.MISSIONDESK_SELECTION_TEST_OWNER_URL_FILE,appFile=process.env.MISSIONDESK_SELECTION_TEST_APP_URL_FILE;
if(!ownerFile||!appFile||!process.env.MISSIONDESK_SELECTION_TEST_HOST)throw new Error("Explicit isolated test connections required");
const ownerUrl=readFileSync(ownerFile,"utf8").trim(),appUrl=readFileSync(appFile,"utf8").trim();
for(const url of [ownerUrl,appUrl])assert.equal(new URL(url).hostname,process.env.MISSIONDESK_SELECTION_TEST_HOST);
assert.equal(new URL(appUrl).username,"missiondesk_personal_app");
const owner=new Pool({connectionString:ownerUrl,max:2}),app=new Pool({connectionString:appUrl,max:3});
const savedEnv={...process.env},savedFetch=globalThis.fetch,origin="http://localhost:3001";
Object.assign(process.env,{DATABASE_URL:appUrl,MISSIONDESK_ACCESS_MODE:"personal",MISSIONDESK_WORKSPACE_PILOT:"true",MISSIONDESK_WORKSPACE_REFRESH:"false",APP_BASE_URL:origin});
const replay=JSON.parse(readFileSync("reports/mexico-4560-runtime-replay.json","utf8"));
const old=JSON.parse(readFileSync("scripts/fixtures/selection-relevance-2026-11-29.json","utf8"));
const older=old.rows.filter((r:any)=>r.title.includes("Coconut Training")||r.title.includes("18,816 Jobs")).map((r:any)=>({...r,published_at:replay.asOf}));
const fixture={now:replay.asOf,policy:old.policy,rows:[...replay.rows.filter((r:any)=>r.status),...older.filter((r:any)=>!replay.rows.some((old:any)=>old.id===r.id))]};
const reviewed={expectedCurrent:replay.items.map((i:any)=>({id:i.id,score:i.workspace_relevance,category:i.category})),importantBelize:replay.items.filter((i:any)=>i.geographic_tags.includes("BZ")&&(i.workspace_relevance??0)>=60).map((i:any)=>i.title_original)};
const ids={a:randomUUID(),b:randomUUID(),wa:randomUUID(),wb:randomUUID()};
const subjectA=`selection-test:variant-b:${ids.a}`,subjectB=`selection-test:variant-b:${ids.b}`;
const preferences:PersonalPreferences={homeCountry:"NO",targetCountry:"MX",language:"en",contentLanguage:"original"};
const policy={...fixture.policy,id:ids.wa},key=workspacePolicyKey(policy),now=Date.now(),shift=now-Date.parse(fixture.now);
type Row=WorkspaceArticleRow&{status:string;reason:string};
const rows:Row[]=fixture.rows.map((row:Row)=>({...row,published_at:row.published_at?new Date(new Date(row.published_at).getTime()+shift):null}));
const originalSelected=selectBalancedWorkspaceItems(rows.filter(row=>row.status==="selected"&&row.published_at&&row.published_at.getTime()>now-7*86400000&&row.published_at.getTime()<=now+300000).map(row=>workspaceArticleToItem(row,policy)),policy,rows.length,now);
const routine=rows.find(row=>row.title.includes("Coconut Training"))!,jobs=rows.find(row=>row.title.includes("18,816 Jobs"))!;
const sessions=new AsyncLocalStorage<string|null>(),inSession=<T>(subject:string|null,work:()=>T)=>sessions.run(subject,work);
const moduleAt=(path:string)=>pathToFileURL(resolve(path));
const hook=registerHooks({resolve(specifier,context,next){return next(specifier==="next/link"?"next/link.js":specifier,context);}});
const empty:PersonalFeed={items:[],briefings:[],activeSourceCount:0,updates:{}};
try {
  assert.ok((await owner.query("SELECT auth_subject FROM product_accounts")).rows.every(row=>row.auth_subject.startsWith("selection-test:")),"Refusing real accounts");
  await owner.query("INSERT INTO product_accounts(id,auth_subject,status) VALUES($1,$2,'active'),($3,$4,'active')",[ids.a,subjectA,ids.b,subjectB]);
  for(const [account,workspace] of [[ids.a,ids.wa],[ids.b,ids.wb]]) {
    await owner.query("INSERT INTO product_account_preferences(account_id,home_country,target_country,language,content_language) VALUES($1,'NO','MX','en','original')",[account]);
    await owner.query("INSERT INTO product_workspaces(id,slug,home_country,countries,enabled) VALUES($1,$2,'NO',$3::jsonb,true)",[workspace,`variant-b-${workspace}`,JSON.stringify(policy.countries)]);
    await owner.query("INSERT INTO product_workspace_members(workspace_id,account_id,role) VALUES($1,$2,'owner')",[workspace,account]);
  }
  const sources=[...new Map(rows.map(row=>[row.source_id!,row])).values()];
  for(const row of sources) {
    await owner.query("INSERT INTO product_public_sources(id,name,feed_url,article_host,language,last_success_at) VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(id) DO NOTHING",
      [row.source_id,row.name,`https://${new URL(row.url).hostname}/fixture-feed`,new URL(row.url).hostname,row.language]);
    await owner.query("INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)",[ids.wa,row.source_id]);
  }
  for(const row of rows) {
    await owner.query(`INSERT INTO product_public_articles(id,source_id,url,title,excerpt,published_at,countries,content_hash,content_kind)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'variant-b-frozen',$8) ON CONFLICT(id) DO UPDATE SET published_at=excluded.published_at,content_hash=excluded.content_hash,title=excluded.title,excerpt=excluded.excerpt,countries=excluded.countries,content_kind=excluded.content_kind`,
      [row.id,row.source_id,row.url,row.title,row.excerpt,row.published_at,JSON.stringify(row.countries),row.content_kind]);
    await owner.query(`INSERT INTO product_workspace_candidates(workspace_id,article_id,content_hash,policy_key,status,score,reason) VALUES($1,$2,'variant-b-frozen',$3,$4,$5,$6)`,
      [ids.wa,row.id,key,row.status,row.score,row.reason]);
  }
  const privateSource=`variant-b-private-${ids.b}`;
  await owner.query("INSERT INTO product_public_sources(id,name,feed_url,article_host,language) VALUES($1,'Private test source','https://fixture.example/feed','fixture.example','en')",[privateSource]);
  await owner.query("INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)",[ids.wb,privateSource]);
  const guards=["expired","future","reference","wrong-hash","wrong-policy","wrong-reason","rejected","undated","outside-region","private-source"];
  const guardIds:string[]=[];
  for(const kind of guards) {
    const id=createHash("sha256").update(`${ids.a}:${kind}`).digest("hex");guardIds.push(`workspace:${id}`);
    await owner.query(`INSERT INTO product_public_articles(id,source_id,url,title,excerpt,published_at,countries,content_hash,content_kind)
      VALUES($1,$2,$3,$4,'Public employment report.',$5,'["MX"]','guard',$6)`,[id,kind==="private-source"?privateSource:rows[0].source_id,
      `https://fixture.example/${id}`,`${kind==="outside-region"?"France":"Mexico"} lost 18,816 jobs ${kind}`,
      kind==="undated"?null:new Date(now+(kind==="expired"?-8*86_400_000:kind==="future"?600_000:-1000)),kind==="reference"?"reference":"news"]);
    await owner.query(`INSERT INTO product_workspace_candidates(workspace_id,article_id,content_hash,policy_key,status,score,reason) VALUES($1,$2,$3,$4,$5,22,$6)`,
      [ids.wa,id,kind==="wrong-hash"?"stale":"guard",kind==="wrong-policy"?"stale":key,kind==="rejected"?"rejected":"held",kind==="wrong-reason"?"country_uncertain_or_outside":"review_needed"]);
  }
  const save=(kind:"priority"|"meeting",row:Row)=>changePersonalSelection(ids.a,preferences,"free",{kind,itemId:`workspace:${row.id}`,selected:true},app);
  await save("priority",routine);await save("priority",jobs);await save("meeting",routine);let selections=await save("meeting",jobs);
  selections=await changePersonalSelection(ids.a,preferences,"free",{kind:"meeting",details:{title:"Variant B verification",date:"2026-12-01"},revision:selections.revision},app);
  selections=await changePersonalSelection(ids.a,preferences,"free",{kind:"meeting",move:{itemId:`workspace:${jobs.id}`,direction:"up"},revision:selections.revision},app);
  const reviewBefore=await initializeCurrentReview(ids.a,preferences,"free",originalSelected.slice(0,30).map(item=>item.id),app);
  const tables=["product_public_articles","product_workspace_candidates","product_public_sources","product_workspace_sources","product_workspace_scan_runs","product_usage","raw_source_items","processed_items","product_account_selections","product_account_selection_state","product_account_meeting_briefs","product_account_current_review"];
  const fingerprint=async()=>{
    const state:Record<string,unknown>={};for(const table of tables)
      if((await owner.query("SELECT to_regclass($1) AS name",[`public.${table}`])).rows[0].name)
        state[table]=(await owner.query(`SELECT count(*)::int AS count,md5(string_agg(md5(row_to_json(v)::text),'' ORDER BY md5(row_to_json(v)::text))) AS hash FROM ${table} v`)).rows[0];
    return state;
  };
  const before=await fingerprint();
  globalThis.fetch=async()=>{throw new Error("No source, refresh or LLM network calls permitted");};
  mock.module(moduleAt("src/lib/product/auth.ts"),{namedExports:{getPersonalIdentity:async()=>sessions.getStore()?{subject:sessions.getStore()}:null}});
  mock.module(moduleAt("src/lib/product/feed-store.ts"),{namedExports:{getPersonalFeed:async()=>empty}});
  const route=await import("../src/app/api/personal/feed/route");
  const api=async(subject:string|null)=>inSession(subject,()=>route.GET());
  assert.equal((await api(null)).status,401);
  const response=await api(subjectA);assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"private, no-store");
  const feed=await response.json() as PersonalFeed;
  assert.deepEqual(await (await api(subjectA)).json(),feed,"Reload/new verified request reproduces the feed");
  assert.deepEqual(feed.items,JSON.parse(JSON.stringify(originalSelected.slice(0,30))),"Original feed pool, scores and order unchanged");
  const current=feed.currentItems??feed.items;
  assert.deepEqual(current.map(item=>({id:item.id,score:item.workspace_relevance,category:item.category})),reviewed.expectedCurrent,"Actual API/SQL reproduces reviewed B order and scores");
  assert.equal(current.length,30);assert.equal(current.filter(item=>item.geographic_tags.includes("BZ")&&(item.workspace_relevance??0)>=60).length,3);
  for(const title of reviewed.importantBelize)assert.ok(current.some(entry=>entry.title_original===title),`Important Belize story retained: ${title}`);
  assert.ok(guardIds.every(id=>!current.some(item=>item.id===id)),"All SQL/recovery admission guards hold");
  assert.ok(!current.some(item=>item.id===`workspace:${jobs.id}`),"Regional 54-point recovery stays below the approved 60 threshold");
  assert.equal((await getPersonalSelections(ids.a,preferences,"free",app)).retained[`workspace:${jobs.id}`].workspace_relevance,22);
  assert.deepEqual(await getPersonalSelections(ids.a,preferences,"free",app),selections);
  assert.deepEqual(await getCurrentReview(ids.a,app),reviewBefore);
  assert.equal(((await (await api(subjectB)).json()) as PersonalFeed).items.length,0);
  assert.deepEqual((await getPersonalSelections(ids.b,preferences,"free",app)).priorities,[]);
  const {addWorkspaceFeed}=await import("../src/lib/product/workspace-feed");
  const premium=await addWorkspaceFeed(ids.a,preferences,empty,"premium");
  assert.ok(premium.items.length>=feed.items.length);assert.ok(premium.currentItems!.length>=30&&premium.currentItems!.length<=100);
  assert.deepEqual(await fingerprint(),before,"Feed reads cannot change articles, base scores, source/scan/usage rows or account documents");
  for(const [query,id,score,status] of [["Coconut Training",routine.id,routine.score,"selected"],["18,816 Jobs",jobs.id,22,"held"]] as const) {
    let result=await searchWorkspace(ids.a,"NO","free",parseWorkspaceSearch({query})!,app);
    let item=result.items.find(item=>item.id===`workspace:${id}`);
    const cursors=new Set<string>();
    // Repeated runs share public publishers. Synthetic guard stories may fill the first page.
    while(!item&&result.nextCursor&&cursors.size<20){
      assert.ok(!cursors.has(result.nextCursor),"Search pagination must advance");cursors.add(result.nextCursor);
      result=await searchWorkspace(ids.a,"NO","free",parseWorkspaceSearch({query,cursor:result.nextCursor})!,app);
      item=result.items.find(item=>item.id===`workspace:${id}`);
    }
    assert.ok(item,"Filtered and recovered news remain searchable");assert.equal(item.workspace_relevance,score);assert.equal(item.workspace_selection,status);
  }
  assert.deepEqual(await fingerprint(),before,"Search retains original assessments and saved documents");
  const searchLimits=(await owner.query("SELECT minute_requests,day_requests FROM product_workspace_search_limits WHERE workspace_id=$1",[ids.wa])).rows;
  await api(subjectA);assert.deepEqual((await owner.query("SELECT minute_requests,day_requests FROM product_workspace_search_limits WHERE workspace_id=$1",[ids.wa])).rows,searchLimits,"Current feed consumes no search quota");
  const dom=new JSDOM("<!doctype html><html><body></body></html>",{url:origin});
  for(const [name,value] of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,HTMLElement:dom.window.HTMLElement,Event:dom.window.Event,MouseEvent:dom.window.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
  const React=await import("react"),{createRoot}=await import("react-dom/client");
  mock.module(moduleAt("node_modules/next/link.js"),{defaultExport:({children}:{children:ReactNode})=>React.createElement("span",null,children)});
  mock.module(moduleAt("src/components/product/BrandLogo.tsx"),{namedExports:{BrandLogo:()=>React.createElement("span",null,"MissionDesk")}});
  mock.module(moduleAt("src/components/product/ProductFooter.tsx"),{namedExports:{ProductFooter:()=>null}});
  const selectionsRoute=await import("../src/app/api/personal/selections/route");
  globalThis.fetch=async input=>{assert.equal(String(input),"/api/personal/selections");return inSession(subjectA,()=>selectionsRoute.GET());};
  const {PersonalDashboard}=await import("../src/components/product/PersonalDashboard");
  const container=dom.window.document.createElement("div");dom.window.document.body.append(container);const root=createRoot(container);
  const order=()=>Array.from(container.querySelectorAll("article h3")).map(node=>node.textContent);
  const tab=async(label:string)=>React.act(async()=>{Array.from(container.querySelectorAll<HTMLButtonElement>("nav button")).find(node=>node.textContent?.includes(label))!.click();});
  await React.act(async()=>root.render(React.createElement(PersonalDashboard,{initialFeed:feed,initialPreferences:preferences,plan:"free",selectionAccountId:ids.a,initialSelections:selections,initialCurrentReview:reviewBefore})));
  assert.deepEqual(order(),current.map(item=>item.title_original));
  await tab("Prioritized");assert.deepEqual(new Set(order()),new Set([routine.title,jobs.title]));
  await tab("Meeting brief");assert.deepEqual(order(),[jobs.title,routine.title]);
  assert.equal(container.querySelector<HTMLInputElement>('input[name="meeting-title"]')!.value,"Variant B verification");
  assert.equal(container.querySelector<HTMLInputElement>('input[name="meeting-date"]')!.value,"2026-12-01");
  assert.equal(container.querySelector(".missiondesk-print-title")!.textContent,"Variant B verification");
  await tab("Current signals");assert.deepEqual(order(),current.map(item=>item.title_original));
  await React.act(async()=>root.unmount());dom.window.close();
  assert.deepEqual(await getPersonalSelections(ids.a,preferences,"free",app),selections);assert.deepEqual(await fingerprint(),before);
  const report={verifiedAt:new Date().toISOString(),isolatedDatabase:true,frozenPublicRows:rows.length,currentSignals:30,mexico:26,regional:4,importantBelizeRetained:3,
    actualFeedApiAndScopedSql:true,allTenAdmissionGuards:true,originalFeedItemsAndOrderUnchanged:true,baseAssessmentsAndEngineFingerprintsUnchanged:true,
    noExternalCalls:true,searchOriginalScoresAndStatuses:true,noFeedSearchQuota:true,accountIsolation:true,storedSelectionsUnchanged:true,reviewBaselineUnchanged:true,
    actualDashboardCurrentPrioritizedMeeting:true,meetingTitleDateOrderAndPrintMarkupUnchanged:true,freeAndPremiumCaps:true,
    identityVerification:"Actual API/account mapping, PostgreSQL and React DOM with verified identity fixtures; no manual Auth0 browser login."};
  if(process.env.MISSIONDESK_MEXICO_TEST_REPORT)writeFileSync(process.env.MISSIONDESK_MEXICO_TEST_REPORT,JSON.stringify(report,null,2)+"\n");
  console.log("[verify:mexico-4560] Actual API/SQL and dashboard: 30 signals, 26 Mexico / 4 regional, 3 important Belize stories, all admission guards, unchanged original feed/engine/search/account lists/document and review state passed.");
} finally {
  globalThis.fetch=savedFetch;mock.restoreAll();hook.deregister();const {getProductPool}=await import("../src/lib/product/store");await getProductPool().end();await app.end();await owner.end();
  for(const key of ["DATABASE_URL","MISSIONDESK_ACCESS_MODE","MISSIONDESK_WORKSPACE_PILOT","MISSIONDESK_WORKSPACE_REFRESH","APP_BASE_URL"])if(savedEnv[key]===undefined)delete process.env[key];else process.env[key]=savedEnv[key];
}
