import {publicationInstant} from "@/lib/product/publication-date";
import type { IntelligenceItem } from "@/lib/types";
import { sourcePlainText } from "@/lib/product/source-text";
import { assessWorkspaceText, classifyWorkspaceText, detectWorkspaceCountries } from "@/lib/product/workspace-assessment";
import type { WorkspacePolicy } from "@/lib/product/workspace-candidates";

export interface WorkspaceArticleRow {
  id: string; title: string; excerpt: string; url: string; name: string; language: string;
  published_at: Date | null; published_date?:string|null; publication_zone?:string|null; countries: string[]; score: number | null;
  content_kind?: "news" | "reference";
  source_id?: string;
  selection?: "selected" | "held" | "rejected" | "unassessed";
}
export function workspaceArticleToItem(row: WorkspaceArticleRow, policy?: WorkspacePolicy): IntelligenceItem {
  const assessment=policy?assessWorkspaceText(row.title,row.excerpt,policy,row.source_id):null;
  const topic=assessment??classifyWorkspaceText(row.title,row.excerpt);
  const countries=assessment?.countries??detectWorkspaceCountries(row.title,row.excerpt,row.source_id);
  return {
    id: `workspace:${row.id}`, title_original: sourcePlainText(row.title), original_excerpt: sourcePlainText(row.excerpt), title_sv: "", summary_sv: "",
    source_name: row.name, source_url: row.url, source_country: "", source_language: row.language,
    published_at: publicationInstant(row)?.toISOString() ?? "",
    ...(row.published_date?{published_date:String(row.published_date).slice(0,10)}:{}), category: topic.category, country: countries.join(", "), region: "", subregion: "",
    geographic_scope: countries.length > 1 ? "cross_border" : "national", geographic_tags: countries,
    urgency_score: 0, diplomatic_relevance_score: 0, sweden_relevance_score: 0, economic_impact_score: 0,
    security_impact_score: 0, public_attention_score: 0, profile_tags: [], why_it_matters_sv: "", suggested_talking_points_sv: [],
    workspace_relevance: row.score ?? 0,
    workspace_topic_unclassified: !topic.classified,
    ...(assessment?{workspace_relevance_reasons:assessment.evidence}:{}),
    ...(row.content_kind ? { content_kind: row.content_kind } : {}),
    ...(row.selection ? { workspace_selection: row.selection } : {}),
  };
}
