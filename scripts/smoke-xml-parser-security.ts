import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";

// --capture runs the same application entry points against an isolated old/new install.
// No source fetches or database writes: legacy fetches receive local XML responses.
const appRoot=process.env.MISSIONDESK_XML_TEST_ROOT??process.cwd();
const capture=process.argv.includes("--capture");
const output=process.env.MISSIONDESK_XML_TEST_OUTPUT??"reports/xml-parser-capture.json";
const version=JSON.parse(readFileSync(resolve(appRoot,"node_modules/fast-xml-parser/package.json"),"utf8")).version;
const {parsePilotFeed}=await import(pathToFileURL(resolve(appRoot,"src/lib/product/workspace-ingestion.ts")).href);
const {fetchRssSource}=await import(pathToFileURL(resolve(appRoot,"src/lib/ingestion/rss.ts")).href);
const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const source={id:"xml-regression",feedUrl:"https://fixture.example/feed",host:"fixture.example"};
const legacySource={id:source.id,name:"XML regression",type:"rss",url:source.feedUrl,language:"es",country:"Mexico"};
const date="Mon, 30 Nov 2026 12:00:00 GMT";
const rss=(title:string,body:string)=>`<?xml version="1.0"?><rss><channel><item><title>${title}</title><link>https://fixture.example/story?utm_source=test</link><pubDate>${date}</pubDate><description>${body}</description></item></channel></rss>`;
const cases=[
  {name:"rss-single",xml:rss("México &amp; Noruega","Energy and trade")},
  {name:"rss-cdata-html-entities",xml:rss("<![CDATA[México &#8217; &amp; 🇳🇴]]>","<![CDATA[<p>Guatemala &eacute;xito &#x1F1F3;&#x1F1F4; &amp; Belize</p>]]>")},
  {name:"rss-crlf-and-comments",xml:rss("Norge\r\n y México","One\r\n two<!-- preserved text --> three")},
  {name:"rss-namespaces",xml:`<rss xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>Mexico national update</title><link>https://fixture.example/namespaced</link><dc:date>2026-11-30T12:00:00Z</dc:date><description>Original summary</description><content:encoded><![CDATA[<p>Full original content</p>]]></content:encoded></item></channel></rss>`},
  {name:"rss-literal-html-declaration",xml:rss("Mexico trade","<![CDATA[<!DOCTYPE html><p>Original public content</p>]]>")},
  {name:"rss-numeric-title",xml:rss("001234","2026.50")},
  {name:"rss-undated",xml:'<rss><channel><item><title>Mexico undated</title><link>https://fixture.example/undated</link></item></channel></rss>'},
  {name:"rss-multiple",xml:'<rss><channel>'+Array.from({length:25},(_,i)=>`<item><title>Mexico story ${i}</title><link>https://fixture.example/${i}</link><pubDate>${date}</pubDate><description>Original ${i}</description></item>`).join("")+'</channel></rss>'},
  {name:"atom-single",xml:'<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Mexico Atom</title><link rel="alternate" href="https://fixture.example/atom"/><published>2026-11-30T12:00:00Z</published><summary>Original Atom summary</summary></entry></feed>'},
  {name:"atom-multiple-links",xml:'<feed><entry><title>Norway Mexico</title><link rel="self" href="https://fixture.example/self"/><link rel="enclosure" href="https://fixture.example/audio"/><link rel="alternate" href="https://fixture.example/article"/><published>2026-11-30T12:00:00Z</published><summary><![CDATA[<b>Original summary</b>]]></summary><content><![CDATA[<p>Full story</p>]]></content></entry></feed>'},
  {name:"atom-updated-only",xml:'<feed><entry><title>Mexico update</title><link href="https://fixture.example/update"/><updated>2026-11-30T12:00:00Z</updated></entry></feed>'},
];
const oldFetch=globalThis.fetch;
const results:Array<{name:string;pilot:unknown;legacy:unknown}>=[];
try{
  for(const test of cases){
    const pilot=parsePilotFeed(test.xml,source);
    globalThis.fetch=async()=>new Response(test.xml,{headers:{"content-type":"application/xml"}});
    const legacy=await fetchRssSource(legacySource,{preserveRawContent:true});
    results.push({name:test.name,pilot,legacy:legacy.map((d:Record<string,unknown>)=>({...d,
      id:String(d.id).replace(String(d.retrievedAt),"<capture-time>"),retrievedAt:"<capture-time>"}))});
  }
}finally{globalThis.fetch=oldFetch;}

interface Candidate {id:string;sourceId:string;url:string;title:string;excerpt:string;publishedAt:string|null;contentKind:string;contentHash:string;countries:string[]}
interface Feed {id:string;url:string;section:string;first20Items:Candidate[];extraAfter20:Candidate[]}
const fixture=JSON.parse(readFileSync(resolve(appRoot,"scripts/fixtures/current-mexico-section-feeds-2026-11-30.json"),"utf8")) as {results:Feed[]};
const frozenFeeds=[];
for(const feed of fixture.results){
  const entries=[...feed.first20Items,...feed.extraAfter20];
  const xml='<rss><channel>'+entries.map(i=>`<item><title>${escape(i.title)}</title><link>${escape(i.url)}</link>${i.publishedAt?`<pubDate>${i.publishedAt}</pubDate>`:""}<description>${escape(i.excerpt)}</description></item>`).join("")+'</channel></rss>';
  const actual=parsePilotFeed(xml,{id:feed.id,feedUrl:feed.url,host:new URL(feed.url).hostname});
  const expected=feed.first20Items.map(i=>({id:i.id,sourceId:i.sourceId,url:i.url,title:i.title,excerpt:i.excerpt,
    publishedAt:i.publishedAt,contentKind:i.contentKind,contentHash:i.contentHash,countries:i.countries}));
  assert.deepEqual(actual.items,expected,feed.id+" / "+feed.section+": frozen IDs, hashes, text, countries and dates");
  assert.equal(actual.truncated,entries.length>20);
  frozenFeeds.push({name:feed.id+":"+feed.section,result:actual});
}
for(const xml of ['<!DOCTYPE rss [<!ENTITY external SYSTEM "file:///etc/passwd">]><rss><channel/></rss>',
  '<!DOCTYPE rss [<!ENTITY boom "x">]><rss/>','<rss><channel><item>','<html>Not a feed</html>'])assert.throws(()=>parsePilotFeed(xml,source));
assert.throws(()=>parsePilotFeed(rss("Mexico","Original text").replace("https://fixture.example/story","https://other.example/story"),source));

writeFileSync(output,JSON.stringify({version,results,frozenFeeds},null,2)+"\n");
if(!capture){
  assert.equal(version,"5.12.1");
  // Exercise the upstream advisory's non-default stopNodes path in a bounded child.
  // The application itself never enables stopNodes. The child must reject the 600 KB payload promptly.
  const child=spawnSync(process.execPath,["--input-type=module","-e",`import assert from 'node:assert/strict';import{XMLParser}from'fast-xml-parser';const parser=new XMLParser({stopNodes:['stop']});assert.equal(parser.parse('<stop><a good="yes"/></stop>').stop,'<a good="yes"/>');assert.throws(()=>parser.parse('<stop>'+'<a '.repeat(200000)));`],
    {cwd:appRoot,encoding:"utf8",timeout:5000});
  assert.equal(child.status,0,"Unterminated stop-node regression must reject within five seconds: "+(child.error?.message??child.stderr));
  console.log(`[smoke:xml-parser-security] ${cases.length} RSS/Atom cases, ${frozenFeeds.length} frozen feeds, original IDs/hashes/dates/text, malicious XML/host guards and bounded stop-node regression passed; no external source calls.`);
}
