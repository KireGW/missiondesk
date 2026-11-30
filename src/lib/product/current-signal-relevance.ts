// Reviewed v2 rules for Current signals only. Stored assessments and other views never call this module.
import type { IntelligenceItem } from "@/lib/types";
import type { WorkspacePolicy } from "@/lib/product/workspace-candidates";
import { normalizeWorkspaceText as normalize } from "@/lib/product/workspace-text";

export type CurrentSignalSelectionReason="unchanged"|"routine_training"|"routine_traffic"|"routine_crop_cooperation"|"substantial_job_loss"|"border_system_disruption"|"judicial_rights_decision";
export interface CurrentSignalSelectionAssessment { score:number;reason:CurrentSignalSelectionReason;protectedBy:string[];category:IntelligenceItem["category"] }
const judicialActor=/\b(court|tribunal|corte|juez|jueza)\b/;
const clauses=(heading:string,body:string)=>[heading,body].flatMap(part=>part.split(/[.!?;:,\n]|\s+(?:but|however|pero|sin embargo)\s+/));
function nonAsserted(clause:string,index:number,length:number):boolean {
  const before=clause.slice(0,index).trim().split(/\s+/).slice(-8).join(" ");
  const after=clause.slice(index+length).trim();
  return /\b(no|not|never|neither|ningun|ninguna|tampoco|denies|denied|rejects|rejected|desmiente|niega|rechaza|descarta|could|might|should|would|podria|deberia|hypothetical|example|examples|ejemplo|hipotetico)\b/.test(before)
    || /\b(?:doesn['’]t|isn['’]t|wasn['’]t|didn['’]t|hasn['’]t|haven['’]t|won['’]t|can['’]t)\b/.test(before)
    || /^(?:(?:has|have|had|is|are|was|were|will|ha|han|fue|fueron|se|sera|es)\s+)*(?:not|no|never|tampoco)\b/.test(after)
    || /^(?:(?:remains?|sigue|permanece)\s+)?(?:unchanged|sin cambios|unapproved|unadopted|rechazada|rechazado)\b/.test(after);
}
function affirmativePolicy(heading:string,body:string):boolean {
  const cues=/\b(enters? into force|came into force|comes into force|new legislation|new law|prohibition law|entra en vigor|entro en vigor|aprueba una ley|aprueba la ley|nueva ley|new travel restrictions|nuevas restricciones de viaje|national policy|politica nacional)\b/g;
  return clauses(heading,body).some(clause=>[...clause.matchAll(cues)].some(match=>!nonAsserted(clause,match.index,match[0].length)));
}
function affirmativeJudicialRights(heading:string,body:string):boolean {
  // A reported finite decision, a judicial actor and a rights issue must share a clause.
  // Generic references to a court, proposed relief or hypothetical training examples do not suffice.
  if(/\b(hypothetical|fictional|example|examples|ejemplo|hipotetico|simulacro)\b/.test(heading))return false;
  const rights=/\b(arbitrary detentions?|detencion(?:es)? arbitraria(?:s)?|unconstitutional|inconstitucional(?:es)?|illegal|unlawful|ilegal(?:es)?|due process|debido proceso|torture|tortura)\b/;
  const decisions=/\b(rules that|ruled|strikes down|struck down|declares|declared|orders|ordered|declara|declaro|anula|anulo|ordena|ordeno|resuelve|resolvio|invalida|invalido|prohibe|prohibio)\b/g;
  const affirmative=(clause:string)=>judicialActor.test(clause)
    && [...clause.matchAll(decisions)].some(match=>judicialActor.test(clause.slice(0,match.index))&&!nonAsserted(clause,match.index,match[0].length));
  // An explicit ruling in the headline may have its rights detail in the excerpt.
  return clauses(heading,"").some(clause=>affirmative(clause)&&rights.test(`${clause} ${body}`))
    || clauses("",body).some(clause=>affirmative(clause)&&rights.test(clause));
}
const substantialJobLoss=(heading:string)=>{
  if(/\b(denies|denied|desmiente|niega|no jobs lost|no se perdieron|no hubo despidos)\b/.test(heading))return false;
  const count="(\\d{1,3}(?:[,. ]\\d{3})+|\\d{4,})",jobs="(?:jobs?|empleos?|puestos de trabajo|trabajadores|puestos laborales)";
  const before=new RegExp(`\\b(?:lost|loses|lose|cuts?|cutting|slashed|shed|pierde|pierden|perdio|perdieron|recorta|recortan|elimina|eliminan)\\s+(?:(?:nearly|about|unos|cerca de|mas de)\\s+)?${count}\\s+${jobs}\\b`,"g");
  const after=new RegExp(`\\b${count}\\s+${jobs}\\s+(?:(?:were|fueron)\\s+)?(?:lost|cut|eliminated|perdidos|eliminados)\\b`,"g");
  return [...heading.matchAll(before),...heading.matchAll(after)].some(match=>Number(match[1].replace(/[,. ]/g,""))>=1000);
};
const borderSystemDisruption=(heading:string,body:string)=>
  !/\b(drill|simulation|simulacro|no airport delays|no border delays|sin retrasos|sin demoras)\b/.test(heading)
  && /\b(airport|airports|border|borders|exit checks|aeropuerto|aeropuertos|frontera|fronteras|controles de salida)\b/.test(heading)
  && /\b(outage|failure|disruption|slowed|delays|falla|fallo|caida del sistema|retrasos|demoras)\b/.test(heading)
  && /\b(immigration|exit checks|migracion|inmigracion|controles migratorios|controles de salida)\b/.test(`${heading} ${body}`)
  && /\b(all land borders|both airports|all airports|nationwide|national system|todas las fronteras|ambos aeropuertos|todos los aeropuertos|sistema nacional|a nivel nacional)\b/.test(body);

export function assessCurrentSignalSelection(item:IntelligenceItem,policy:WorkspacePolicy):CurrentSignalSelectionAssessment {
  const heading=normalize(item.title_original),body=normalize(item.original_excerpt),text=`${heading} ${body}`;
  const original=item.workspace_relevance??0;
  const protectedBy:string[]=[];
  if(item.workspace_relevance_reasons?.includes("home_connection"))protectedBy.push("home_connection");
  if(/\b(torture|tortura|detainee rights|human rights|derechos humanos|systemic abuse|forced disappearances|desapariciones forzadas)\b/.test(text))protectedBy.push("rights_scrutiny");
  const judicialRights=affirmativeJudicialRights(heading,body);
  if(judicialRights)protectedBy.push("judicial_rights_control");
  if(affirmativePolicy(heading,body))protectedBy.push("concrete_policy");
  if(/\b(joint (security|military) operations|operaciones (militares |de seguridad )?conjuntas|bilateral (treaty|agreement)|tratado bilateral|acuerdo bilateral)\b/.test(text))protectedBy.push("international_operations_or_treaty");
  if(/\b(confirmed outbreak|declares? (a |an )?(national |phytosanitary )?emergency|export ban|exports (halted|suspended)|border closure|brote confirmado|declara (la |una )?(emergencia|alerta nacional)|prohibicion de exportaciones|suspende exportaciones|cierre de fronteras)\b/.test(text))protectedBy.push("material_crisis");
  const jobLoss=substantialJobLoss(heading),borderDisruption=borderSystemDisruption(heading,body);
  if(jobLoss)protectedBy.push("measurable_employment_loss");
  if(borderDisruption)protectedBy.push("widespread_border_disruption");
  // Evidence must remain inside the existing monitored geography. No source/country weighting.
  const inRegion=item.geographic_tags.some(country=>policy.countries.includes(country as typeof policy.countries[number]));
  if(!inRegion)return {score:original,category:item.category,reason:"unchanged",protectedBy};
  let reason:CurrentSignalSelectionReason="unchanged";
  if(!protectedBy.length) {
    if(/\b(training|workshops?|capacity building|capacitacion|capacitaciones|taller|talleres|curso|cursos)\b/.test(heading))reason="routine_training";
    else if(/\b(checkpoints?|road checks|retenes|controles policiales)\b/.test(heading)
      && !judicialActor.test(heading)
      && /\b(traffic delays|traffic congestion|reroute|drivers|congestion vehicular|retrasos de trafico|desviar el trafico|conductores)\b/.test(body))reason="routine_traffic";
    else if(/\b(agricultural|agricola|agricolas|crop|crops|cultivos)\b/.test(heading)
      && /\b(pests?|plagas|phytosanitary|fitosanitaria|fitosanitario)\b/.test(text)
      && /\b(partnership|cooperation|collaboration|cooperacion|colaboracion|alianza)\b/.test(body))reason="routine_crop_cooperation";
  }
  if(reason!=="unchanged")return {score:Math.min(original,44),category:item.category,reason,protectedBy};
  if(judicialRights && original<45)return {score:54,category:"society",reason:"judicial_rights_decision",protectedBy};
  if(jobLoss && original<54)return {score:54,category:"economy",reason:"substantial_job_loss",protectedBy};
  if(borderDisruption && original<58)return {score:58,category:"migration",reason:"border_system_disruption",protectedBy};
  return {score:original,category:item.category,reason,protectedBy};
}
