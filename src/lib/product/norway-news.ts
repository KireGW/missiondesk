// Verified official-source parsers. HTTP requests are supplied by the shared bounded ingestion reader.
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { load } from "cheerio";
import { createHash } from "node:crypto";
export const monitored = ["MX", "NI", "CR", "GT", "HN", "SV", "BZ"] as const;
const names: Record<string, RegExp> = {
  MX: /\b(mexico|mexiko|mexican\w*)\b/,
  NI: /\bnicaragua\b/,
  CR: /\bcosta rica\b/,
  GT: /\bguatemala\b/,
  HN: /\bhonduras\b/,
  SV: /\bel salvador\b/,
  BZ: /\b(belize|belice)\b/,
};
const no =
  /\b(norge|noreg|noregs|norway|norwegian\w*|noruega|noruego\w*|noruegas|norsk\w*)\b/;
const norm = (v: string) =>
  v
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
const clean = (v: string) => v.replace(/\s+/g, " ").trim();
export interface SourceCandidate {
  id: string;
  publisher: "government-no" | "efta" | "ustr";
  url: string;
  title: string;
  excerpt: string;
  language: string;
  publishedAt: string | null;
  publishedDate: string | null;
  datePrecision: "instant" | "day" | "unknown";
  countries: string[];
  norwayEvidence: "explicit_text" | "efta_member_relation" | "none";
  evidenceSpans: Array<{
    text: string;
    start: number;
    end: number;
  }>;
  originalBodyHash: string;
}
export interface ListingItem {
  url: string;
  title: string;
  publishedDate: string | null;
  bucket?: "regional" | "general_policy" | "other";
}
function safe(raw: string, base: string, host: string) {
  const u = new URL(raw, base);
  if (
    u.protocol !== "https:" ||
    u.hostname !== host ||
    u.username ||
    u.password ||
    u.port
  )
    throw Error("Unapproved source host");
  u.hash = "";
  for (const k of [...u.searchParams.keys()])
    if (k.startsWith("utm_")) u.searchParams.delete(k);
  return u.href;
}
function midnight(date: string, zone: string) {
  const target = Date.parse(date + "T00:00:00Z");
  let value = target;
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(
      f.formatToParts(new Date(value)).map((p) => [p.type, p.value]),
    );
    const local = Date.UTC(
      +p.year,
      +p.month - 1,
      +p.day,
      +p.hour,
      +p.minute,
      +p.second,
    );
    value += target - local;
  }
  return value;
}
export function freshness(
  c: Pick<
    SourceCandidate,
    "publishedAt" | "publishedDate" | "datePrecision"
  > & {
    publisher?: SourceCandidate["publisher"];
  },
  now: number,
) {
  const t = c.publishedAt ? Date.parse(c.publishedAt) : NaN;
  if (c.datePrecision === "instant" && Number.isFinite(t))
    return t > now + 300000
      ? "future"
      : t <= now - 7 * 86400000
        ? "stale"
        : "fresh";
  if (c.datePrecision !== "day" || !c.publishedDate) return "unknown";
  // Preserve date-only evidence. Do not invent a publication time or use HTTP Last-Modified.
  const day = Date.parse(c.publishedDate + "T00:00:00Z");
  if (
    !Number.isFinite(day) ||
    new Date(day).toISOString().slice(0, 10) !== c.publishedDate
  )
    return "unknown";
  // Adapter contract: day labels use the publisher's local civil date, not an invented article timestamp.
  const zone =
    c.publisher === "ustr"
      ? "America/New_York"
      : c.publisher === "efta"
        ? "Europe/Zurich"
        : null;
  const nextDay = new Date(day + 86400000).toISOString().slice(0, 10);
  const earliest = zone ? midnight(c.publishedDate, zone) : day - 14 * 3600000,
    latest = zone ? midnight(nextDay, zone) - 1 : day + 38 * 3600000;
  return latest <= now - 7 * 86400000
    ? "stale"
    : earliest > now + 300000
      ? "future"
      : earliest > now - 7 * 86400000 && latest <= now + 300000
        ? "fresh"
        : "boundary_uncertain";
}
function candidate(
  input: Omit<
    SourceCandidate,
    | "id"
    | "countries"
    | "norwayEvidence"
    | "evidenceSpans"
    | "originalBodyHash"
    | "excerpt"
  >,
  body: string,
): SourceCandidate {
  const text = clean(body),
    all = norm(input.title + " " + text),
    countries = Object.entries(names)
      .filter(([, r]) => r.test(all))
      .map(([c]) => c);
  const norwayEvidence = no.test(all)
    ? "explicit_text"
    : input.publisher === "efta" &&
        countries.includes("MX") &&
        /\befta\b/.test(all)
      ? "efta_member_relation"
      : "none";
  // Original sentences only. Keep the regional/Norway evidence even when it lies after character 600.
  // Unicode sentence boundaries preserve abbreviations such as U.S.; no generated text.
  const segmenter = new Intl.Segmenter(input.language, {
    granularity: "sentence",
  });
  const sentences = [...segmenter.segment(text)].map((m) => ({
    text: clean(m.segment),
    start: m.index,
    end: m.index + m.segment.length,
  }));
  const evidenceSpans = sentences.filter(
    (s) =>
      Object.values(names).some((r) => r.test(norm(s.text))) ||
      no.test(norm(s.text)),
  );
  const selected = [
    ...new Set([...(sentences.length ? [sentences[0]] : []), ...evidenceSpans]),
  ];
  let excerpt = "";
  for (const s of selected) {
    if ((excerpt.length ? excerpt.length + 3 : 0) + s.text.length <= 600)
      excerpt += (excerpt ? " … " : "") + s.text;
  }
  if (
    evidenceSpans.length &&
    !Object.values(names).some((r) => r.test(norm(excerpt)))
  )
    excerpt = evidenceSpans.find((s) => s.text.length <= 600)?.text ?? "";
  if (!excerpt && text.length <= 600) excerpt = text;
  return {
    ...input,
    id: createHash("sha256")
      .update(input.publisher + "\n" + input.url)
      .digest("hex"),
    excerpt,
    countries,
    norwayEvidence,
    evidenceSpans,
    originalBodyHash: createHash("sha256").update(text).digest("hex"),
  };
}
export function parseGovernmentNewsFeed(xml: string, url: string) {
  if (
    !/^https:\/\/www\.regjeringen\.no\/(?:no|en)\/rss\/Rss\/2006120\/$/.test(
      url,
    )
  )
    throw Error(
      "Only verified news-and-press-release feeds are admitted; generic calendar feeds stay paused",
    );
  if (
    XMLValidator.validate(xml) !== true ||
    /<!DOCTYPE|<!ENTITY/i.test(
      xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, ""),
    )
  )
    throw Error("Unsafe XML");
  const p = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
    }).parse(xml),
    raw = p.rss?.channel?.item;
  if (!raw) throw Error("Not a news feed");
  const entries = Array.isArray(raw) ? raw : [raw];
  const items = entries.slice(0, 100).map((r: Record<string, string>) => {
    const articleUrl = safe(r.link, url, "www.regjeringen.no");
    if (!/\/id\d+\/?$/.test(new URL(articleUrl).pathname))
      throw Error("Missing stable government content ID");
    const time = Date.parse(r.pubDate ?? "");
    const publishedAt = Number.isFinite(time)
      ? new Date(time).toISOString()
      : null;
    const $ = load(r.description ?? "");
    return candidate(
      {
        publisher: "government-no",
        url: articleUrl,
        title: clean(String(r.title ?? "")),
        language: url.includes("/en/") ? "en" : "no",
        publishedAt,
        publishedDate: publishedAt?.slice(0, 10) ?? null,
        datePrecision: publishedAt ? "instant" : "unknown",
      },
      $.text(),
    );
  });
  return { items, rawCount: entries.length, truncated: entries.length > 100 };
}
const months: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};
export function dateOnly(s: string) {
  const iso = s.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const a = s.match(/\b(\d{1,2}) (\w+) (20\d{2})\b/),
    b = s.match(/\b(\w+) (\d{1,2}), (20\d{2})\b/);
  const month = months[(a?.[2] ?? b?.[1] ?? "").toLowerCase()],
    day = a?.[1] ?? b?.[2],
    year = a?.[3] ?? b?.[3];
  return month && day && year
    ? `${year}-${month}-${day.padStart(2, "0")}`
    : null;
}
export function parseEftaListing(html: string, url: string): ListingItem[] {
  const $ = load(html),
    seen = new Set<string>();
  return $("main article")
    .toArray()
    .flatMap((e) => {
      const a = $(e).find("h3 a").first();
      if (!a.length) return [];
      const link = safe(a.attr("href")!, url, "www.efta.int");
      if (seen.has(link)) return [];
      seen.add(link);
      return [
        {
          url: link,
          title: clean(a.text()),
          publishedDate: dateOnly($(e).find("time").first().text()),
        },
      ];
    })
    .slice(0, 20);
}
export function parseEftaArticle(html: string, url: string): SourceCandidate {
  const $ = load(html),
    title = clean($("main h1").first().text()),
    publishedDate = dateOnly($("main time").first().text());
  if (!title || !publishedDate)
    throw Error("EFTA article title/publication date missing");
  const paragraphs = $("main .abstract-text p, main .field-item p")
    .toArray()
    .map((e) => clean($(e).text()))
    .filter(Boolean);
  if (!paragraphs.length) throw Error("EFTA news body missing");
  return candidate(
    {
      publisher: "efta",
      url: safe(url, url, "www.efta.int"),
      title,
      language: "en",
      publishedAt: null,
      publishedDate,
      datePrecision: "day",
    },
    paragraphs.join(" "),
  );
}
export function parseUstrListing(html: string, url: string): ListingItem[] {
  const $ = load(html),
    seen = new Set<string>();
  return $("li a[href*='/press-releases/20']")
    .toArray()
    .flatMap((e) => {
      const a = $(e),
        link = safe(a.attr("href")!, url, "ustr.gov");
      if (seen.has(link)) return [];
      seen.add(link);
      const title = clean(a.text()),
        t = norm(title),
        regional = Object.values(names).some((r) => r.test(t)) || no.test(t);
      const foreignOnly =
        /\b(china|brazil|rwanda|south africa|india|korea|vietnam)\b/.test(t) &&
        !regional;
      const bucket: ListingItem["bucket"] = regional
        ? "regional"
        : !foreignOnly &&
            /\b(determinations?|proposes? actions?|investigations?|global trade|tariffs?)\b/.test(
              t,
            )
          ? "general_policy"
          : "other";
      return [
        {
          url: link,
          title,
          publishedDate: dateOnly(
            $(e)
              .closest("li")
              .clone()
              .find("a,script,style")
              .remove()
              .end()
              .text(),
          ),
          bucket,
        },
      ];
    })
    .slice(0, 20);
}
export function parseUstrArticle(html: string, url: string): SourceCandidate {
  const $ = load(html),
    title = clean($("h1").first().text());
  const article = $("article.node--type-general").first();
  if (!title || !article.length) throw Error("USTR news structure missing");
  const dates = $("p")
    .toArray()
    .filter((e) => $(e).children().length === 0)
    .map((e) => dateOnly(clean($(e).text())))
    .filter(Boolean);
  const publishedDate = dates[0] ?? null;
  if (!publishedDate) throw Error("USTR publication date missing");
  return candidate(
    {
      publisher: "ustr",
      url: safe(url, url, "ustr.gov"),
      title,
      language: "en",
      publishedAt: null,
      publishedDate,
      datePrecision: "day",
    },
    article.find(".field--name-body").text(),
  );
}
export const sourceRoutes = {
  governmentNo: "https://www.regjeringen.no/no/rss/Rss/2006120/",
  governmentEn: "https://www.regjeringen.no/en/rss/Rss/2006120/",
  efta: "https://www.efta.int/media-resources/news?keyword=Mexico",
  ustr: "https://ustr.gov/about-us/policy-offices/press-office/press-releases",
} as const;
