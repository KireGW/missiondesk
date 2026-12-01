import type { PublicCandidate } from "@/lib/product/workspace-candidates";
import { publicCandidate, digest } from "@/lib/product/workspace-candidates";
import type { WorkspaceSource } from "@/lib/product/workspace-pilot-sources";
import {
  parseGovernmentNewsFeed,
  parseEftaListing,
  parseEftaArticle,
  parseUstrListing,
  parseUstrArticle,
  freshness,
  type SourceCandidate,
} from "@/lib/product/norway-news";
export interface OfficialNewsCandidate extends PublicCandidate {
  publishedDate?: string;
  publicationZone?: string;
}
/** The shared reader owns redirect/size/time limits and the persisted daily request counter. */
export async function fetchNorwayNews(
  source: WorkspaceSource,
  read: (url: string, mode: "rss" | "page") => Promise<string>,
  now = Date.now(),
) {
  const candidates: SourceCandidate[] = [],
    errors: string[] = [];
  let truncated = false;
  if (source.newsAdapter === "government") {
    const feed = parseGovernmentNewsFeed(
      await read(source.feedUrl, "rss"),
      source.feedUrl,
    );
    const relevant = feed.items.filter(
      (c) => c.countries.length && freshness(c, now) === "fresh",
    );
    candidates.push(...relevant.slice(0, 20));
    truncated = feed.truncated || relevant.length > 20;
  } else {
    const efta = source.newsAdapter === "efta";
    const links = efta
      ? parseEftaListing(await read(source.feedUrl, "page"), source.feedUrl)
      : parseUstrListing(await read(source.feedUrl, "page"), source.feedUrl);
    const publisher = efta ? "efta" : "ustr";
    const fresh = links.filter(
      (l) =>
        freshness(
          {
            publisher,
            publishedAt: null,
            publishedDate: l.publishedDate,
            datePrecision: l.publishedDate ? "day" : "unknown",
          },
          now,
        ) === "fresh",
    );
    const selected = efta
      ? fresh.slice(0, 1)
      : [
          ...fresh.filter((l) => l.bucket === "regional").slice(0, 1),
          ...fresh.filter((l) => l.bucket === "general_policy").slice(0, 1),
        ];
    truncated = efta
      ? fresh.length > 1
      : fresh.filter((l) => l.bucket !== "other").length > selected.length;
    for (const link of selected)
      try {
        const html = await read(link.url, "page"),
          c = efta
            ? parseEftaArticle(html, link.url)
            : parseUstrArticle(html, link.url);
        if (c.countries.length && freshness(c, now) === "fresh")
          candidates.push(c);
      } catch (error) {
        errors.push(
          error instanceof Error ? error.message : "News detail unavailable",
        );
      }
  }
  const items: OfficialNewsCandidate[] = candidates.map((c) => {
    const item = publicCandidate(
      {
        sourceId: source.id,
        url: c.url,
        title: c.title,
        excerpt: c.excerpt,
        publishedAt: c.publishedAt,
        contentKind: "news",
      },
      source.host,
    );
    if (c.datePrecision !== "day" || !c.publishedDate) return item;
    const zone = c.publisher === "ustr" ? "America/New_York" : "Europe/Zurich";
    return {
      ...item,
      publishedDate: c.publishedDate,
      publicationZone: zone,
      contentHash: digest(
        JSON.stringify([item.contentHash, c.publishedDate, zone]),
      ),
    };
  });
  return {
    items,
    truncated,
    rejected: 0,
    ...(errors.length ? { error: errors.join("; ").slice(0, 200) } : {}),
  };
}
