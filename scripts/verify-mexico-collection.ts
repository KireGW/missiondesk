import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {workspaceSources} from '../src/lib/product/workspace-pilot-sources';
import {workspaceSourceRequestBudget} from '../src/lib/product/mexico-source-feeds';
import {refreshWorkspaceStep} from '../src/lib/product/workspace-refresh';
import {fetchPilotFeed} from '../src/lib/product/workspace-ingestion';
const ownerFile=process.env.MISSIONDESK_SELECTION_TEST_OWNER_URL_FILE!,appFile=process.env.MISSIONDESK_SELECTION_TEST_APP_URL_FILE!;
assert.ok(ownerFile&&appFile&&process.env.MISSIONDESK_SELECTION_TEST_HOST);
const ownerUrl=readFileSync(ownerFile,'utf8').trim(),appUrl=readFileSync(appFile,'utf8').trim();
for(const u of [ownerUrl,appUrl])assert.equal(new URL(u).hostname,process.env.MISSIONDESK_SELECTION_TEST_HOST);
const owner=new Pool({connectionString:ownerUrl,max:2}),app=new Pool({connectionString:appUrl,max:4}),oldFetch=globalThis.fetch;
const ids={a:randomUUID(),b:randomUUID(),w:randomUUID()},sources=workspaceSources.filter(s=>s.mode!=='paused');
let requests=0,redirectAll=false,failSections=false;
const calls:string[]=[];
const xml=(source:any,url:string)=>`<rss><channel>${Array.from({length:25},(_,i)=>`<item><title>Mexico energy investment ${i}</title><link>https://${source.host}/national/collection-test-${ids.w}-${i}</link><description>Mexico announces national energy investment and new economic regulation.</description><pubDate>${new Date().toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
globalThis.fetch=async input=>{
 const url=String(input);requests++;calls.push(url);
 const s=sources.find(s=>s.feedUrl===url||s.sectionFeedUrls?.includes(url)||new URL(s.feedUrl).hostname===new URL(url).hostname)!;assert.ok(s,'Only approved sources');
 if(redirectAll)return new Response(null,{status:302,headers:{location:new URL('/redirect-'+requests,url).toString()}});
 if(failSections&&s.sectionFeedUrls?.includes(url))return new Response('',{status:503});
 return new Response(s.mode==='rss'?xml(s,url):'<html><main>'+('Public official reference information for Mexico. '.repeat(10))+'</main></html>',{headers:{'content-type':s.mode==='rss'?'application/xml':'text/html'}});
};
try{
 assert.ok((await owner.query('SELECT auth_subject FROM product_accounts')).rows.every(r=>r.auth_subject.startsWith('selection-test:')),'Refusing real accounts');
 for(const a of [ids.a,ids.b])await owner.query("INSERT INTO product_accounts(id,auth_subject,status) VALUES($1,$2,'active')",[a,'selection-test:collection:'+a]);
 await owner.query("INSERT INTO product_workspaces(id,slug,home_country,countries,enabled) VALUES($1,$2,'NO','[\"MX\",\"NI\",\"CR\",\"GT\",\"HN\",\"SV\",\"BZ\"]',true)",[ids.w,'collection-'+ids.w]);
 for(const a of [ids.a,ids.b])await owner.query("INSERT INTO product_workspace_members(workspace_id,account_id,role) VALUES($1,$2,'owner')",[ids.w,a]);
 for(const s of sources){
  await owner.query(`INSERT INTO product_public_sources(id,name,feed_url,article_host,language,fetch_mode) VALUES($1,$2,$3,$4,$5,$6)
   ON CONFLICT(id) DO UPDATE SET fetch_mode=EXCLUDED.fetch_mode,last_success_at=NULL`,[s.id,s.name,s.feedUrl,s.host,s.language,s.mode]);
  await owner.query('INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)',[ids.w,s.id]);
 }
 assert.equal(sources.length,19);assert.equal(sources.reduce((n,s)=>n+1+(s.sectionFeedUrls?.length??0),0),25);
 const concurrent=await Promise.all([refreshWorkspaceStep(ids.a,'NO',app),refreshWorkspaceStep(ids.b,'NO',app)]);assert.ok(concurrent.every(r=>['progress','busy'].includes(r.state)));
 let result=concurrent.at(-1)!;
 for(let i=0;i<25&&!['complete','reused'].includes(result.state);i++)result=await refreshWorkspaceStep(ids.a,'NO',app);
 assert.ok(['complete','reused'].includes(result.state));assert.equal(result.processed,19);assert.equal(requests,25);
 const run=(await owner.query('SELECT * FROM product_workspace_scan_runs WHERE workspace_id=$1',[ids.w])).rows;
 assert.equal(run.length,1);assert.equal(run[0].source_ids.length,19);assert.equal(run[0].report.reduce((n:any,r:any)=>n+(r.requests??0),0),25);
 const today=(await owner.query("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text AS day")).rows[0].day;assert.equal(run[0].run_day.toISOString().slice(0,10),today);
 for(let i=0;i<3;i++)assert.equal((await refreshWorkspaceStep(ids.b,'NO',app)).state,'reused');assert.equal(requests,25);
 const ef=sources.find(s=>s.id==='el-financiero')!;
 const articles=(await owner.query('SELECT count(*)::int AS count FROM product_public_articles WHERE source_id=$1 AND url LIKE $2',[ef.id,'%collection-test-'+ids.w+'-%'])).rows[0].count;
 assert.equal(articles,20,'Overlap from section feeds keeps original article identity; each parser stays at 20');
 failSections=true;const budget={used:0,remaining:3};const partial=await fetchPilotFeed(ef,budget);assert.equal(partial.items.length,20);assert.ok(partial.error);assert.equal(budget.used,3);failSections=false;
 // A second synthetic workspace tests an exhausted redirect budget independently of the completed daily run.
 const w= randomUUID(),a=randomUUID();
 await owner.query("INSERT INTO product_accounts(id,auth_subject,status) VALUES($1,$2,'active')",[a,'selection-test:budget:'+a]);
 await owner.query("INSERT INTO product_workspaces(id,slug,home_country,countries,enabled) VALUES($1,$2,'NO','[\"MX\"]',true)",[w,'budget-'+w]);
 await owner.query("INSERT INTO product_workspace_members(workspace_id,account_id,role) VALUES($1,$2,'owner')",[w,a]);
 for(const s of sources){await owner.query('INSERT INTO product_workspace_sources(workspace_id,source_id) VALUES($1,$2)',[w,s.id]);await owner.query('UPDATE product_public_sources SET last_success_at=NULL WHERE id=$1',[s.id]);}
 redirectAll=true;const start=requests;
 let exhausted;
 for(let i=0;i<25;i++){exhausted=await refreshWorkspaceStep(a,'NO',app);if(['complete','reused'].includes(exhausted.state))break;}
 assert.equal(requests-start,workspaceSourceRequestBudget);assert.equal(exhausted!.partial,true);
 assert.equal((await refreshWorkspaceStep(a,'NO',app)).state,'reused');assert.equal(requests-start,33);
 const report={verifiedAt:new Date().toISOString(),syntheticAccountsOnly:true,approvedSources:19,sectionFeeds:6,normalHttpRequests:25,hardHttpCapWithRedirects:33,parserLimitPerFeed:20,overlapPreservesArticleIdentity:true,partialChannelFailureKeepsPrimaryArticles:true,mexicoCityDay:true,oneSharedRunPerWorkspaceDay:true,concurrentMemberClicks:true,resumeWithoutDuplicateFetch:true,completedAndPartialRunsReused:true,productionCalls:0};
 writeFileSync('reports/mexico-collection-verification.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}finally{globalThis.fetch=oldFetch;await app.end();await owner.end();}
