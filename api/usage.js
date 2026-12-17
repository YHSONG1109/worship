import { list } from "@vercel/blob";
import { getPool, ensureTables } from "./_lib.js";

// Aggregate usage numbers only (no names, no content) so a scheduled check can warn before the free tiers fill up.
export default async function handler(req, res) {
  const out = { at: new Date().toISOString() };
  try {
    await ensureTables();
    const db = getPool();
    const one = async (q) => (await db.query(q)).rows[0] || {};
    out.db = {
      dataRows: (await one("SELECT COUNT(*) n FROM worship_data")).n,
      dataBytes: (await one("SELECT COALESCE(SUM(LENGTH(value)),0) n FROM worship_data")).n,
      biggestRecordBytes: (await one("SELECT COALESCE(MAX(LENGTH(value)),0) n FROM worship_data")).n,
      bytesByKind: (await db.query(`SELECT CASE WHEN key LIKE 'personal:%' THEN 'personal' WHEN key LIKE 'tf:%' THEN 'team-records' WHEN key LIKE 'score:%' OR key LIKE 'hymnScore:%' THEN 'score-records' ELSE key END AS kind, COALESCE(SUM(LENGTH(value)),0) bytes FROM worship_data GROUP BY kind ORDER BY bytes DESC LIMIT 12`)).rows,
      messages: (await one("SELECT COUNT(*) n FROM worship_messages")).n,
      messageBytes: (await one("SELECT COALESCE(SUM(LENGTH(body)),0) n FROM worship_messages")).n,
      posts: (await one("SELECT COUNT(*) n FROM worship_posts")).n,
      members: (await one("SELECT COUNT(*) n FROM worship_members")).n,
      teams: (await one("SELECT COUNT(*) n FROM worship_teams")).n,
    };
    try { const p = await one("PRAGMA page_count"), s = await one("PRAGMA page_size"); out.db.fileBytes = Number(Object.values(p)[0]) * Number(Object.values(s)[0]); } catch (e) {}
  } catch (e) { out.dbError = e && e.message ? e.message : "db error"; }
  try {
    let cursor, bytes = 0, files = 0, pages = 0;
    do {
      const r = await list({ cursor, limit: 1000 });
      r.blobs.forEach((b) => { bytes += b.size; files++; });
      cursor = r.hasMore ? r.cursor : null;
    } while (cursor && ++pages < 30);
    out.blob = { files, bytes, truncated: Boolean(cursor) };
  } catch (e) { out.blobError = e && e.message ? e.message : "blob error"; }
  return res.status(200).json(out);
}
