import { getPool, ensureTables, currentMember } from "./_lib.js";

// Leader copies a 콘티 to another team they run. The 송폼/필기 of its songs come along only where the target has none.
export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

export default async function handler(req, res) {
  try {
    await ensureTables();
    const me = await currentMember(req);
    if (!me) return res.status(401).json({ error: "로그인이 필요해요." });
    if (me.role !== "owner") return res.status(403).json({ error: "팀장만 할 수 있어요." });
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    const b = req.body || {};
    const tid = Number(b.teamId), entry = b.entry;
    const db = getPool();
    const { rows: ok } = await db.sql`SELECT 1 FROM worship_members WHERE acct = ${me.acct} AND team_id = ${tid}`;
    if (!ok.length || tid === me.team_id) return res.status(403).json({ error: "복사할 수 없는 팀이에요." });
    if (!entry || typeof entry.date !== "string" || !Array.isArray(entry.songs)) return res.status(400).json({ error: "콘티 정보가 없어요." });

    const uid = -tid;
    const { rows } = await db.sql`SELECT value FROM worship_data WHERE user_id = ${uid} AND key = 'setlists'`;
    const cur = rows[0] ? JSON.parse(rows[0].value) : [];
    const list = Array.isArray(cur) ? cur : [];
    const same = list.findIndex((e) => e.date === entry.date);
    if (same >= 0 && !b.force) return res.status(200).json({ exists: true });
    const copy = { ...entry, id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36) };
    if (same >= 0) list[same] = copy; else list.push(copy);
    await db.sql`INSERT INTO worship_data (user_id, key, value, updated_at) VALUES (${uid}, 'setlists', ${JSON.stringify(list)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
    for (const [key, value] of Object.entries(b.overlays || {})) {
      if (!key.startsWith("tf:")) continue;
      await db.sql`INSERT INTO worship_data (user_id, key, value, updated_at) VALUES (${uid}, ${key}, ${JSON.stringify(value)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT (user_id, key) DO NOTHING`;
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
