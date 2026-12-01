/** Original day-only evidence is stored separately; the instant is a retrieval/ranking bound. */
export interface PublicationRow {
  published_at: Date | null;
  published_date?: string | null;
  publication_zone?: string | null;
}
export function publicationInstant(row: PublicationRow): Date | null {
  if (row.published_at) return row.published_at;
  if (!row.published_date || !row.publication_zone) return null;
  const date = String(row.published_date).slice(0, 10),
    target = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(target)) return null;
  let time = target;
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: row.publication_zone,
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
      formatter.formatToParts(time).map((p) => [p.type, p.value]),
    );
    time +=
      target -
      Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  }
  return new Date(time);
}
// Alias is supplied only by fixed internal SQL callers.
export const publicationSql = (alias = "a") =>
  `coalesce(${alias}.published_at,(${alias}.published_date::timestamp AT TIME ZONE ${alias}.publication_zone))`;
export const publicationDateSchemaSql = `
ALTER TABLE product_public_articles ADD COLUMN IF NOT EXISTS published_date date;
ALTER TABLE product_public_articles ADD COLUMN IF NOT EXISTS publication_zone text CHECK(publication_zone IN('America/New_York','Europe/Zurich','Europe/Oslo'));
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='public_article_date_precision') THEN
 ALTER TABLE product_public_articles ADD CONSTRAINT public_article_date_precision CHECK
 ((published_date IS NULL AND publication_zone IS NULL) OR (published_date IS NOT NULL AND publication_zone IS NOT NULL AND published_at IS NULL));
END IF; END $$;
GRANT INSERT(published_date,publication_zone),UPDATE(published_date,publication_zone) ON product_public_articles TO missiondesk_personal_app;
`;
