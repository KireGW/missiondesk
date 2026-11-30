import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mock } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import { personalMessages } from "../src/lib/product/messages";
import type { WorkspaceSourceStatus } from "../src/lib/product/workspace-source-status";

const hook=registerHooks({resolve(specifier,context,nextResolve){return nextResolve(specifier==="next/link"?"next/link.js":specifier,context);}});
const moduleAt=(path:string)=>pathToFileURL(resolve(path));
const originalFetch=globalThis.fetch;
const statuses: WorkspaceSourceStatus[]=[
  {id:"el-financiero",mode:"rss",connected:true,attention:false,changed:false},
  {id:"no-mx-reforma",mode:"rss",connected:true,attention:false,changed:false},
  {id:"no-mx-el-pais",mode:"rss",connected:true,attention:true,changed:false},
  {id:"el-universal-national",mode:"paused",connected:true,attention:false,changed:false},
  {id:"la-jornada-politica",mode:"rss",connected:false,attention:false,changed:false},
  {id:"no-mx-milenio",mode:"paused",connected:false,attention:false,changed:false},
  {id:"no-mx-ssb-trade",mode:"page",connected:true,attention:false,changed:false},
  {id:"no-mx-embassy-x",mode:"rss",connected:true,attention:false,changed:false},
];
try {
  globalThis.fetch=async()=>{throw new Error("Source status rendering must not call external services");};
  mock.module(moduleAt("node_modules/next/link.js"),{defaultExport:({children}: {children:ReactNode})=>createElement("span",null,children)});
  mock.module(moduleAt("src/components/product/BrandLogo.tsx"),{namedExports:{BrandLogo:()=>createElement("span",null,"MissionDesk")}});
  mock.module(moduleAt("src/components/product/ProductFooter.tsx"),{namedExports:{ProductFooter:()=>null}});
  const {ProfileSourceCatalog}=await import("../src/components/product/ProfileSourceCatalog");
  for(const language of ["sv","nb","en","es"] as const) {
    const t=personalMessages(language);
    const $=load(renderToStaticMarkup(createElement(ProfileSourceCatalog,{home:"NO",language,interfaceLanguages:[language],sourceStatus:statuses})));
    const statusFor=(name:string)=>{
      const article=$("article").toArray().find(article=>$(article).find("h3").text()===name);
      assert.ok(article,`Missing source: ${name}`);
      return $(article).children("div").last().children("span").first();
    };
    for(const name of ["El Financiero","Reforma","El País México"]) {
      assert.equal(statusFor(name).text(),t.sourcePilotConnected);
      assert.match(statusFor(name).attr("class")!,/--app-positive/);
    }
    for(const [name,label] of [["El Universal",t.sourcePaused],["La Jornada Politica",t.sourceWaiting],["Milenio",t.sourcePaused],
      ["Norges ambassade: @NoruegaMexCA",t.sourcePremium],["Expansion Mexico",t.sourceExisting]] as const) {
      assert.equal(statusFor(name).text(),label);
      assert.match(statusFor(name).attr("class")!,/--app-muted/);
    }
    assert.equal(statusFor("SSB: Utenrikshandel med varer").text(),t.sourcePageMonitor);
    assert.match(statusFor("SSB: Utenrikshandel med varer").attr("class")!,/--app-positive/);
    assert.doesNotMatch(t.sourcePilotConnected,/test|prueba/i);
    assert.match(statusFor("El País México").parent().text(),new RegExp(t.sourcePilotLimited));
  }
  assert.equal(personalMessages("en").sourcePilotConnected,"Connected to feed");
  console.log("[smoke-source-status] Four-language rendered labels and connection-based colours passed for baseline, new, limited, waiting, paused, reference, locked and saved-only sources. No live services.");
} finally {globalThis.fetch=originalFetch;mock.restoreAll();hook.deregister();}
