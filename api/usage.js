import { list, del } from "@vercel/blob";
import { getPool, ensureTables, currentMember } from "./_lib.js";

const LIMITS = { db: 5 * 1024 ** 3, blob: 1024 ** 3 };   // free tiers (Turso 5 GB, Vercel Blob ~1 GB)
const KEEP_DAYS = 90;                                       // the button trims chat/posts older than this

// score images that no record points to any more (deleted songs, replaced uploads); files younger than 1 h are never touched
async function orphans(db) {
  const used = new Set();
  const { rows } = await db.query("SELECT value FROM worship_data WHERE key LIKE 'score:%' OR key LIKE 'hymnScore:%'");
  rows.forEach((r) => { for (const m of String(r.value).matchAll(/"url":"([^"]+)"/g)) used.add(m[1]); });
  const out = []; let cursor, pages = 0;
  do {
    const r = await list({ cursor, limit: 1000 });
    r.blobs.forEach((b) => { if (!used.has(b.url) && Date.now() - new Date(b.uploadedAt).getTime() > 3600e3) out.push({ url: b.url, size: b.size }); });
    cursor = r.hasMore ? r.cursor : null;
  } while (cursor && ++pages < 30);
  return out;
}

// Aggregate usage numbers only (no names, no content) so a scheduled check can warn before the free tiers fill up.
export default async function handler(req, res) {
  // super-admin (총관리자) panel: usage + what the cleanup button would remove; POST runs the cleanup
  if (req.query && req.query.admin || req.method === "POST") {
    try {
      await ensureTables();
      const m = await currentMember(req);
      if (!m || !m.is_super) return res.status(403).json({ error: "총관리자만 볼 수 있어요." });
      const db = getPool();
      const old = `datetime('now','-${KEEP_DAYS} days')`;
      const o = await orphans(db);
      if (req.method === "POST") {
        for (let i = 0; i < o.length; i += 100) await del(o.slice(i, i + 100).map((x) => x.url));
        const a = await db.query(`DELETE FROM worship_messages WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', ${old})`);
        const b = await db.query(`DELETE FROM worship_posts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', ${old})`);
        return res.status(200).json({ ok: true, images: o.length, bytes: o.reduce((n, x) => n + x.size, 0), messages: a.rowCount, posts: b.rowCount });
      }
      const one = async (q) => Object.values((await db.query(q)).rows[0] || {})[0];
      let blobBytes = 0, blobFiles = 0, cursor, pages = 0;
      do { const r = await list({ cursor, limit: 1000 }); r.blobs.forEach((b) => { blobBytes += b.size; blobFiles++; }); cursor = r.hasMore ? r.cursor : null; } while (cursor && ++pages < 30);
      let dbBytes = Number(await one("SELECT COALESCE(SUM(LENGTH(value)),0) FROM worship_data"));
      try { dbBytes = Number(await one("PRAGMA page_count")) * Number(await one("PRAGMA page_size")); } catch (e) {}
      return res.status(200).json({
        limits: LIMITS, dbBytes, blobBytes, blobFiles,
        cleanable: { images: o.length, imageBytes: o.reduce((n, x) => n + x.size, 0), keepDays: KEEP_DAYS,
          messages: Number(await one(`SELECT COUNT(*) FROM worship_messages WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', ${old})`)),
          posts: Number(await one(`SELECT COUNT(*) FROM worship_posts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', ${old})`)) },
      });
    } catch (e) { return res.status(500).json({ error: e && e.message ? e.message : "확인하지 못했어요." }); }
  }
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
