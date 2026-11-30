// Current signals presentation only. Never persists or replaces a workspace assessment.
import type {IntelligenceItem,IntelligenceCategory} from "@/lib/types";
import type {WorkspacePolicy} from "@/lib/product/workspace-candidates";
import {workspaceGeography,mexicoStates} from "@/lib/product/workspace-geography";
import {normalizeWorkspaceText as norm} from "@/lib/product/workspace-text";
import {canonicalSignalUrl} from "@/lib/product/workspace-selection";
export interface RecallRow {title:string;excerpt:string;url:string;source_id?:string;published_at:string|null;content_kind?:string;status?:string|null;reason?:string|null;score:number|null}
import {mexicoPriorityGate} from "@/lib/product/current-mexico-priority";

export interface MexicoProposal {item:IntelligenceItem;rule:string;stage:string;object:string;geographyEvidence:string;score:number;geographyCorroborationIds?:string[];quake?:{magnitude:number;epicenter:string|null;state:string|null;clock:string|null}}
export interface MexicoContext {row:RecallRow;item:IntelligenceItem}
interface GeographyProof {item:IntelligenceItem;evidence:string;corroboratedBy?:string[]}
const institutions=/\b(INE|ISSSTE|IMSS|SHCP|UIF|FGR|SCJN|SAT|CFE)\b/g;
const fullInstitution=/\b(instituto nacional electoral|instituto de seguridad y servicios sociales de los trabajadores del estado|secretaria de hacienda y credito publico|banco de mexico|petroleos mexicanos)\b/;
const publisherHosts=new Set(["www.elfinanciero.com.mx","www.eluniversal.com.mx","www.jornada.com.mx","www.reforma.com","expansion.mx","elpais.com"]);
export function currentNewsQuality(row:RecallRow) {
  let path:string;try{path=decodeURIComponent(new URL(row.url).pathname);}catch{return false;}
  return !/\/(?:opinion|editorial|ensayo|columnas?|caricatura|advertorial|sponsored)(?:\/|-)/i.test(path)
    &&!/^\p{Lu}[\p{L}.*-]+(?:\s+\p{Lu}[\p{L}.*-]+){1,4}\s*:/u.test(row.title)
    &&! /\b(sponsored|patrocinado|advertisement|horoscopo)\b/i.test(`${row.title} ${row.excerpt}`);
}
export function newNewsQuality(row:RecallRow) {
  let path:string;try{path=decodeURIComponent(new URL(row.url).pathname);}catch{return false;}
  return currentNewsQuality(row)&&!(/\b(minuto a minuto|live blog|live updates)\b/i.test(row.title)||/en-vivo\/?$/.test(path));
}
export function mexicoGeography(row:RecallRow,item:IntelligenceItem,policy:WorkspacePolicy):GeographyProof|null {
  if(!policy.countries.includes("MX"))return null;
  let url:URL;try{url=new URL(row.url);if(url.protocol!=="https:"||url.username||url.password||url.port)return null;}catch{return null;}
  const test={...item,workspace_relevance:100};
  if(mexicoPriorityGate(test,policy,55,row.source_id).tier==="mexico"&&item.geographic_tags.includes("MX"))return{item,evidence:"existing_mexico_text"};
  const geography=workspaceGeography(row.title,row.excerpt,row.source_id);
  // Do not convert a foreign lead into Mexico merely because a Mexican publisher carried it.
  if(geography.countries.some(c=>!["MX",policy.homeCountry].includes(c)))return null;
  const text=norm(`${row.title} ${row.excerpt}`),tags=new Set([...(row.title+" "+row.excerpt).matchAll(institutions)].map(m=>m[1]));
  const domesticSection=/^\/(?:nacion(?:al)?|estados|mexico|economia)(?:\/|$)/.test(url.pathname)||/^\/\d{4}\/\d{2}\/\d{2}\/politica\//.test(url.pathname);
  if(!publisherHosts.has(url.hostname)||!(fullInstitution.test(text)||tags.size>=2||(domesticSection&&tags.size>=1)))return null;
  return{evidence:"approved_publisher_and_national_institution",item:{...item,geographic_tags:[...new Set([...item.geographic_tags,"MX"])],country:[...new Set([...item.geographic_tags,"MX"])].join(", ")}};
}
const clauses=(text:string)=>text.split(/(?<!\d)[.!?;]|[.!?;](?!\d)|\s+(?:pero|but|sin embargo)\s+/);
function asserted(text:string,pattern:RegExp) {
  return clauses(text).some(c=>[...c.matchAll(new RegExp(pattern.source,"g"))].some(m=>{
    const before=c.slice(0,m.index).split(/\s+/).slice(-7).join(" ");
    return !/\b(no|not|never|niega|deny|denies|denied|desmiente|podria|podrian|might|could|would|asks?|piden?|solicitan?|requests?|hipotetico|hypothetical)\b/.test(before)
      && !/^\s+(?:(?:has|was|is|will|se|ha)\s+)*(?:no|not|never)\b/.test(c.slice(m.index+m[0].length));
  }));
}
const clarification=/\b(aclara|aclaro|explica|explico|precisa|preciso|clarifies|clarified|desmiente|niega)\b/;
const publication=/\b(publica|publico|detallo|published)\b/;
const treasuryActor="(?:la\\s+)?(?:shcp|secretaria de hacienda(?: y credito publico)?|hacienda|the treasury|treasury|ministry of finance)";
function authorityClarifies(row:RecallRow) {
  const pattern=new RegExp(`\\b${treasuryActor}\\s+(?:ha\\s+|has\\s+)?(?:aclara|aclaro|explica|explico|precisa|preciso|clarifies|clarified|explains|explained|confirms|confirmed|desmiente|niega|denies|denied)\\b`);
  const headline=norm(row.title);
  if(/\b(analista|expertos?|columnista|opina|opinion)\b/.test(headline)&&!asserted(headline,pattern))return false;
  return asserted(`${headline}. ${norm(row.excerpt)}`,pattern);
}
function authorityPublishes(row:RecallRow) {
  return asserted(norm(`${row.title}. ${row.excerpt}`),new RegExp(`\\b${treasuryActor}\\s+(?:ha\\s+|has\\s+)?(?:publica|publico|detallo|published)\\b`));
}
function treasuryIdentity(row:RecallRow) {
  // A generic "Hacienda" headline alone is not an institution/country proof.
  return /\bSHCP\b/.test(`${row.title} ${row.excerpt}`)||/\bsecretaria de hacienda(?: y credito publico)?\b/.test(norm(`${row.title} ${row.excerpt}`));
}
function paymentObject(row:RecallRow) {
  const text=norm(`${row.title} ${row.excerpt}`);
  return /\b(efectivo|cash|pagos digitales|digital payments)\b/.test(text)
    &&/\b(gasoliner\w*|fuel stations?)\b/.test(text)&&/\b(casetas|peajes|tolls?)\b/.test(text);
}
let foreignRegionNames:RegExp[]|undefined;
function namesForeignRegion(text:string) {
  if(!foreignRegionNames){
    const names=new Set<string>();
    for(const language of ["es","en"]){
      const display=new Intl.DisplayNames([language],{type:"region",fallback:"none"});
      for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
        const code=String.fromCharCode(a,b);if(["MX","XA","XB","ZZ"].includes(code))continue;
        const name=display.of(code);if(name&&name!==code&&norm(name).length>=4)names.add(norm(name));
      }
    }
    foreignRegionNames=[...names].map(name=>new RegExp(`(?:^|[^a-z])${name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}(?:$|[^a-z])`));
  }
  return foreignRegionNames.some(pattern=>pattern.test(text));
}
function clarifyGeography(row:RecallRow,value:IntelligenceItem,policy:WorkspacePolicy,now:number,context:readonly MexicoContext[]):GeographyProof|null {
  if(!policy.countries.includes("MX")||!treasuryIdentity(row)||!paymentObject(row)||!authorityClarifies(row))return null;
  let url:URL;try{url=new URL(row.url);}catch{return null;}
  if(url.protocol!=="https:"||url.username||url.password||url.port||!publisherHosts.has(url.hostname)||!/^\/(?:economia|nacion|nacional|mexico)(?:\/|$)/.test(url.pathname))return null;
  const geography=workspaceGeography(row.title,row.excerpt,row.source_id);
  if(geography.countries.some(c=>c!=="MX")||namesForeignRegion(norm(`${row.title}. ${row.excerpt}`)))return null;
  const time=Date.parse(row.published_at??"");
  const corroboratedBy=context.filter(({row:r,item:i})=>{
    const refTime=Date.parse(r.published_at??"");
    if(i.id===value.id||canonicalSignalUrl(i)===canonicalSignalUrl(value)||r.content_kind!=="news"||!["selected","held"].includes(r.status??"")||!newNewsQuality(r)||!Number.isFinite(refTime)
      ||refTime<=now-7*86400000||refTime>now+300000||time<refTime||time-refTime>72*3600000)return false;
    const text=norm(`${r.title}. ${r.excerpt}`);
    // Only independent country evidence can support the link: no transitive geography inference.
    return Boolean(mexicoGeography(r,i,policy))&&treasuryIdentity(r)&&paymentObject(r)
      &&/\b(diario oficial de la federacion|dof)\b/.test(text)&&authorityPublishes(r);
  }).map(c=>c.item.id);
  if(!corroboratedBy.length)return null;
  const countries=[...new Set([...value.geographic_tags,"MX"])];
  return{item:{...value,geographic_tags:countries,country:countries.join(", ")},evidence:"authority_clarification_linked_to_explicit_mexico_publication",corroboratedBy};
}
export function quakeEvidence(row:RecallRow) {
  const heading=norm(row.title),body=norm(row.excerpt),text=`${heading} ${body}`;
  if(!/\b(sismo|terremoto|earthquake|temblor)\b/.test(heading)||/\b(simulacro|simulation|drill|fictional|hipotetico|hypothetical|aniversario|anniversary|falsa alarma|false alarm)\b/.test(text))return null;
  if(/\b(?:no (?:hubo|se registro|ocurrio|hay) (?:un |ningun )?(?:sismo|terremoto|temblor)|no earthquake|did not occur)\b/.test(text))return null;
  if(/\b(?:deny|denies|denied|niega|desmiente)\s+(?:(?:un|an|a|the|el|reports? of|that|there|was|que|hubo|hubiese|hubiera|ha habido|ocurrio|ocurriera|reported|magnitud[e]?|de)\s+|\d[.,]?\d?\s+){0,10}(?:sismo|terremoto|earthquake)\b/.test(text))return null;
  if(/\b(podri\w*|might|could|would|predic\w*|predict\w*|pronostic\w*|forecast\w*|possible|posible)\b/.test(heading))return null;
  if(/\b(?:in|en|de)\s+(?:19\d{2}|20[01]\d)\b/.test(heading))return null;
  const match=text.match(/\b(?:magnitud(?:e)?\s+(?:(?:preliminar|preliminary|de|of)\s+)*|(?:sismo|terremoto|earthquake|temblor)\s+(?:de\s+)?)([0-9](?:[.,][0-9])?)\b/);
  const magnitude=match?Number(match[1].replace(",",".")):0;if(magnitude<6||magnitude>=10)return null;
  const state=mexicoStates.map(norm).find(s=>new RegExp(`\\b${s}\\b`).test(text))??null;
  // A named epicentre after a location preposition supplies an explicit anchor.
  const raw=`${row.title}. ${row.excerpt}`;
  const epicentre=raw.match(/epicentr[oe][^.!?;]{0,85}?\b(?:de|en|near|of)\s+([A-ZÁÉÍÓÚÑ][\p{L}]+(?:\s+(?:de\s+)?[A-ZÁÉÍÓÚÑ][\p{L}]+){0,2})/u);
  const epicenter=epicentre?norm(epicentre[1]):null;
  const reportedTime=text.match(/\b(?:a las|at)\s+(\d{1,2}):(\d{2})\b/);
  const clock=reportedTime?`${reportedTime[1].padStart(2,"0")}:${reportedTime[2]}`:null;
  return{magnitude,epicenter:epicenter&&epicenter!==state?epicenter:null,state,clock};
}
export function proposeMexico(row:RecallRow,item:IntelligenceItem,policy:WorkspacePolicy,now:number,context:readonly MexicoContext[]=[]):MexicoProposal|null {
  const time=Date.parse(row.published_at??"");
  if(row.status!=="held"||!["review_needed","country_uncertain_or_outside"].includes(row.reason??"")||row.content_kind!=="news"
    ||!Number.isFinite(time)||time<=now-7*86400000||time>now+300000||!newNewsQuality(row))return null;
  const geo=mexicoGeography(row,item,policy)??clarifyGeography(row,item,policy,now,context);if(!geo)return null;
  const h=norm(row.title),b=norm(row.excerpt),text=`${h}. ${b}`;
  if(/\b(hypothetical|hipotetico|fictional|ejemplo ficticio|supuesta simulacion)\b/.test(h))return null;
  let rule="",stage="reported",object="",score=0,category:IntelligenceCategory=item.category;
  const quake=quakeEvidence(row);
  const energyHeadline=/\b(refineria|refinery|red electrica|power grid)\b/.test(h)&&/\b(sismo|terremoto|earthquake|incendio|fire|averia|outage)\b/.test(text);
  const energyStop=energyHeadline&&asserted(h,/\b(?:para operaciones|detiene (?:operaciones|produccion)|suspende (?:operaciones|produccion)|halts? (?:operations|production)|shuts? (?:refinery|operations)|stops? (?:operations|production))\b/)
    &&!/\b(programad\w*|scheduled|mantenimiento anual|annual maintenance|plans? to|planned|planea|preve|will)\b/.test(text);
  // A concrete operational consequence has its own identity even when a quake's magnitude is also quoted.
  if(energyHeadline&&!energyStop)return null;
  if(energyStop){rule="national_energy_disruption";stage="operational_impact";object="production_stop";score=60;category="energy";}
  else if(quake){
    const response=/\b(responde|respondio|responds|response|informa|informs|aclara|confirma|niega|denies)\b/.test(h)
      &&/\b(evacuad|evacuat|refugios|shelters|damaged buildings|edificios danados|sin danos|no damage|heridos|injured)/.test(b);
    rule=response?"earthquake_update":"major_earthquake";stage=response?"response":"occurrence";object="earthquake";score=64;category="security";
  }
  else if(/\b(desaparecidos|desapariciones|missing people|disappearances)\b/.test(h)&&/\b(?:[2-9]\d|\d{3,})\s+(?:casos|cases|personas|people)\b/.test(text)
    &&/\b(fiscalia|prosecutor|autoridades|authorities)\b/.test(text)&&asserted(text,/\b(entorpecer|obstruye|obstruyen|obstructs|hinders|blocking searches)\b/)) {
    rule="systemic_disappearances";object="search_obstruction";score=58;category="society";
  } else if(/\b(FGR|UIF|SCJN)\b/.test(`${row.title} ${row.excerpt}`)&&/\b(corrupcion|corruption|lavado de dinero|money laundering|delitos fiscales|evasion)\b/.test(text)
    &&asserted(text,/\b(?:denuncio|denuncia|investiga|investigan|abre|abrieron|revelo|revela|filed|investigates|opens?|(?:asegura|aseguro)\s+(?:\d+|dos|tres|cuatro|cinco|varias)\s+(?:casas|inmuebles|cuentas|properties))\b/)) {
    rule="national_investigation";stage=/\b(revela|revelo)\b/.test(h)?"findings":"investigation";
    object=/\b(lavado|money laundering|delitos fiscales|evasion)\b/.test(text)?"financial_crime":"corruption";score=58;category="domestic_politics";
  } else if(/\b(INE)\b/.test(`${row.title} ${row.excerpt}`)||/\binstituto nacional electoral\b/.test(text)) {
    if(/\b(pluris|plurinominales|representacion proporcional|diputados|curules)\b/.test(text)
      &&asserted(h,/\b(avala|aprobo|aprueba|votara|vota|analizara|discutira|discutir|proyecta|enlisto)\b/)) {
      rule="electoral_rules";stage=/\b(votara|analizara|discutira|proyecta|para hoy)\b/.test(text)?"scheduled_vote":"decision";
      object="parliamentary_representation";score=54;category="domestic_politics";
    }
  }
  if(!rule&&/\b(ISSSTE|IMSS)\b/.test(`${row.title} ${row.excerpt}`)&&/\b(senado|congreso|comisiones|legislature|committee)\b/.test(text)
    &&/\b(pension|pensiones|seguridad social|social security|viudez)\b/.test(text)&&asserted(h,/\b(avanza|avanzo|aprobo|aprueba|progresses|approved)\b/)) {
    rule="social_protection_reform";stage="committee_progress";object="social_insurance";score=54;category="domestic_politics";
  }
  if(!rule&&treasuryIdentity(row)&&/\b(gasolin|casetas|combustibles|peajes|fuel|tolls)/.test(text)
    &&/\b(pagos|payments|efectivo|cash)\b/.test(text)) {
    if(authorityClarifies(row)&&(asserted(h,clarification)||!asserted(h,publication))) {
      rule="national_regulation";stage="clarification";object="fuel_toll_payments";score=56;category="economy";
    } else if(/\b(diario oficial de la federacion|DOF)\b/i.test(text)&&asserted(text,publication)) {
      rule="national_regulation";stage="publication";object="fuel_toll_payments";score=56;category="economy";
    }
  }
  if(!rule&&/\b(embajada|embassy|embajador|ambassador|relatora|rapporteur)\b/.test(text)
    &&asserted(h,/\b(recula|retira|retiro|withdraws?|withdrew|expulsa|expelled|reacciona|reacciono|responds?|respondio)\b/)) {
    rule="diplomatic_incident";stage=/\b(recula|retira|retiro|withdraws?|withdrew)\b/.test(h)?"withdrawal":"response";object="diplomatic_representation";score=54;category="foreign_policy";
  }
  if(!rule&&/\b(soldiers|soldados|troops|militares)\b/.test(text)&&/\b(cartel|drug lord|narcotrafico)\b/.test(text)
    &&asserted(h,/\b(attacked|ataque|atacan|atacaron|ambushed)\b/)) {
    rule="organized_crime_attack";stage="attack";object="security_forces";score=58;category="security";
  }
  if(!rule)return null;
  return{rule,stage,object,score,geographyEvidence:geo.evidence,...(geo.corroboratedBy?{geographyCorroborationIds:geo.corroboratedBy}:{}),...(quake?{quake}:{}),item:{...geo.item,workspace_relevance:Math.max(geo.item.workspace_relevance??0,score),category,workspace_topic_unclassified:false,workspace_selection:"selected"}};
}

/** Recovery admission only: existing Current signals are never removed or clustered here. */
export function corroborateQuakes(proposals:MexicoProposal[]) {
  const admitted:MexicoProposal[]=[],held:Array<{id:string;reason:string}>=[],groups:Array<{key:string;members:MexicoProposal[];representative:string}>=[];
  const events=proposals.filter(p=>p.rule==="major_earthquake");
  const used=new Set<string>();
  for(const p of events.slice().sort((a,b)=>a.item.id.localeCompare(b.item.id))) {
    if(used.has(p.item.id))continue;
    if(!p.quake?.epicenter||!p.quake.state){held.push({id:p.item.id,reason:"no_explicit_epicenter_anchor"});continue;}
    const members:MexicoProposal[]=[p];
    for(const q of events.filter(q=>!used.has(q.item.id)&&q.quake?.epicenter===p.quake!.epicenter&&q.quake?.state===p.quake!.state&&q.quake?.magnitude===p.quake!.magnitude).sort((a,b)=>a.item.id.localeCompare(b.item.id))) {
      if(q.item.id===p.item.id||Math.abs(Date.parse(q.item.published_at)-Date.parse(p.item.published_at))>6*3600000)continue;
      if(members.every(m=>Math.abs(Date.parse(q.item.published_at)-Date.parse(m.item.published_at))<=6*3600000
        &&!(m.quake?.clock&&q.quake?.clock&&m.quake.clock!==q.quake.clock)))members.push(q);
    }
    const publishers=new Set(members.map(q=>new URL(q.item.source_url).hostname));
    if(publishers.size<2){held.push({id:p.item.id,reason:"not_independently_corroborated"});continue;}
    const representative=members.slice().sort((a,b)=>b.item.original_excerpt.length-a.item.original_excerpt.length||Date.parse(a.item.published_at)-Date.parse(b.item.published_at)||a.item.id.localeCompare(b.item.id))[0];
    admitted.push(representative);for(const q of members)used.add(q.item.id);
    groups.push({key:`${p.quake.state}:${p.quake.epicenter}:${p.quake.magnitude}`,members,representative:representative.item.id});
  }
  admitted.push(...proposals.filter(p=>p.rule!=="major_earthquake"));
  return{admitted,held,groups};
}

/** Same formal agenda/publication, not a general actor/topic cluster. Stages and changed identifiers remain distinct. */
export function electoralSchedule(p:MexicoProposal) {
  const text=norm(`${p.item.title_original} ${p.item.original_excerpt}`);
  const headline=norm(p.item.title_original);
  const dateText=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Mexico_City",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(p.item.published_at));
  const base=Date.parse(`${dateText}T12:00:00Z`),day=new Date(base).getUTCDay();
  const key=(offset:number)=>new Date(base+offset*86400000).toISOString().slice(0,10);
  const weekdays=[[/\b(domingo|sunday)\b/,0],[/\b(lunes|monday)\b/,1],[/\b(martes|tuesday)\b/,2],[/\b(miercoles|wednesday)\b/,3],[/\b(jueves|thursday)\b/,4],[/\b(viernes|friday)\b/,5],[/\b(sabado|saturday)\b/,6]] as const;
  const hasCue=(s:string)=>/\b(hoy|today|manana|tomorrow|ayer|yesterday|20\d{2}-\d{2}-\d{2})\b/.test(s)||weekdays.some(([r])=>r.test(s));
  const scheduleText=hasCue(headline)?headline:text,dates=new Set<string>();
  for(const match of scheduleText.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g))if(Number.isFinite(Date.parse(match[1])))dates.add(match[1]);
  if(/\b(hoy|today)\b/.test(scheduleText))dates.add(key(0));
  if(/\b(manana|tomorrow)\b/.test(scheduleText))dates.add(key(1));
  if(/\b(ayer|yesterday)\b/.test(scheduleText))dates.add(key(-1));
  for(const [pattern,target] of weekdays)if(pattern.test(scheduleText))dates.add(key(p.stage==="scheduled_vote"?(target-day+7)%7:-((day-target+7)%7)));
  const explicit=dates.size===1,ambiguous=dates.size>1,date=explicit?[...dates][0]:dateText;
  const withoutDates=text.replace(/\b20\d{2}-\d{2}-\d{2}\b/g,"");
  return{date,explicit,ambiguous,cycles:[...new Set(withoutDates.match(/\b20\d{2}\b/g)??[])].sort()};
}
function electoralOffice(p:MexicoProposal) {
  const text=norm(`${p.item.title_original} ${p.item.original_excerpt}`);
  const senate=/\b(senadores|senators|senatorial)\b/.test(text),deputies=/\b(diputados|diputaciones|deputies|chamber of deputies)\b/.test(text);
  return senate&&deputies?"both":senate?"senate":deputies?"deputies":"unspecified";
}

export function consolidateMexicoProposals(proposals:MexicoProposal[]) {
  const quakes=corroborateQuakes(proposals),admitted:MexicoProposal[]=[],groups:Array<{rule:string;representative:string;members:string[]}>=[];
  const pending=quakes.admitted.slice().sort((a,b)=>a.item.id.localeCompare(b.item.id));
  const schedules=new Map(pending.filter(p=>p.rule==="electoral_rules").map(p=>[p.item.id,electoralSchedule(p)]));
  const resolvedCycles=new Map<string,string>(),electionCycleInferences:Array<{id:string;cycle:string;meetingDate:string;corroborators:string[]}>=[];
  for(const p of pending.filter(p=>p.rule==="electoral_rules")) {
    const schedule=schedules.get(p.item.id)!;
    if(schedule.cycles.length){resolvedCycles.set(p.item.id,schedule.cycles.join(","));continue;}
    if(!schedule.explicit)continue;
    const supports=pending.filter(q=>q.rule===p.rule&&q.stage===p.stage&&q.object===p.object&&electoralOffice(q)===electoralOffice(p)&&q.item.id!==p.item.id
      &&schedules.get(q.item.id)!.explicit&&schedules.get(q.item.id)!.date===schedule.date&&schedules.get(q.item.id)!.cycles.length>0
      &&Math.abs(Date.parse(q.item.published_at)-Date.parse(p.item.published_at))<=24*3600000);
    const cycles=new Set(supports.map(q=>schedules.get(q.item.id)!.cycles.join(",")));
    // Ambiguous/multiple cycles never use an unspecified report as a bridge.
    if(cycles.size===1&&[...cycles][0].split(",").length===1){
      const cycle=[...cycles][0];resolvedCycles.set(p.item.id,cycle);
      electionCycleInferences.push({id:p.item.id,cycle,meetingDate:schedule.date,corroborators:supports.map(q=>q.item.id)});
    }
  }
  const key=(p:MexicoProposal)=>{
    if(p.rule!=="electoral_rules")return`${p.rule}:${p.stage}:${p.object}`;
    const schedule=schedules.get(p.item.id)!;
    const cycle=schedule.ambiguous?`ambiguous:${p.item.id}`:resolvedCycles.get(p.item.id)??`unresolved:${p.item.id}`;
    return`${p.rule}:${p.stage}:${p.object}:${electoralOffice(p)}:${schedule.date}:${cycle}`;
  };
  const explicitFacts=(p:MexicoProposal)=>{
    const text=norm(`${p.item.title_original} ${p.item.original_excerpt}`);
    return{percent:[...text.matchAll(/\b\d+(?:[.,]\d+)?\s*%/g)].map(m=>m[0]).sort().join(","),
      instrument:[...text.matchAll(/\b(?:decreto|decree|instrumento|resolucion)\s+(?:numero\s+)?([a-z0-9/-]+)/g)].map(m=>m[1]).sort().join(","),
      deadline:[...text.matchAll(/\b(\d+)\s+(?:dias|days)\b/g)].map(m=>m[1]).sort().join(",")};
  };
  while(pending.length) {
    const p=pending.shift()!,members=[p];
    if(["electoral_rules","national_regulation"].includes(p.rule))for(let i=0;i<pending.length;) {
      const q=pending[i];
      const compatible=key(q)===key(p)&&members.every(m=>{
        if(Math.abs(Date.parse(q.item.published_at)-Date.parse(m.item.published_at))>24*3600000)return false;
        const a=explicitFacts(m),b=explicitFacts(q);return Object.keys(a).every(k=>!a[k as keyof typeof a]||!b[k as keyof typeof b]||a[k as keyof typeof a]===b[k as keyof typeof b]);
      });
      if(compatible){members.push(q);pending.splice(i,1);}else i++;
    }
    const detail=(p:MexicoProposal)=>{const f=explicitFacts(p);return Number(Boolean(f.instrument))*4+Number(Boolean(f.percent))*3+Number(Boolean(f.deadline))*2;};
    const representative=members.slice().sort((a,b)=>detail(b)-detail(a)||b.item.original_excerpt.length-a.item.original_excerpt.length||a.item.id.localeCompare(b.item.id))[0];
    admitted.push(representative);if(members.length>1)groups.push({rule:p.rule,representative:representative.item.id,members:members.map(m=>m.item.id)});
  }
  return{admitted,held:quakes.held,groups,quakeGroups:quakes.groups,electionCycleInferences};
}
