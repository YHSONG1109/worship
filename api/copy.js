import { getPool, ensureTables, currentMember } from "./_lib.js";

// Leader copies a 콘티 to another team they run, together with the 악보 images, 가사 and 송폼 of its songs.
// 필기 (handwriting) is not copied. Things the target team already has are kept.
export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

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
    const get = async (key, dflt) => {
      const { rows } = await db.sql`SELECT value FROM worship_data WHERE user_id = ${uid} AND key = ${key}`;
      return rows[0] ? JSON.parse(rows[0].value) : dflt;
    };
    const put = (key, value, keep) => keep
      ? db.sql`INSERT INTO worship_data (user_id, key, value) VALUES (${uid}, ${key}, ${JSON.stringify(value)}) ON CONFLICT (user_id, key) DO NOTHING`
      : db.sql`INSERT INTO worship_data (user_id, key, value, updated_at) VALUES (${uid}, ${key}, ${JSON.stringify(value)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

    const list = await get("setlists", []);
    const same = list.findIndex((e) => e.date === entry.date);
    if (same >= 0 && !b.force) return res.status(200).json({ exists: true });
    const copy = { ...entry, id: rid() };
    if (same >= 0) list[same] = copy; else list.push(copy);
    await put("setlists", list);

    // score records: [{ hymn, title, images, songForm, ann (stamps only), parts }]
    for (const [isHymn, idxKey, prefix] of [[false, "scoreIndex", "score:"], [true, "hymnScoreIndex", "hymnScore:"]]) {
      const recs = (b.records || []).filter((r) => !!r.hymn === isHymn && typeof r.title === "string");
      if (!recs.length) continue;
      const index = await get(idxKey, {});
      for (const r of recs) {
        let id = index[r.title];
        if (!id) {
          id = rid(); index[r.title] = id;
          await put(prefix + id, { images: Array.isArray(r.images) ? r.images : [], songForm: "", ann: {} });
        }
        await put("tf:" + prefix + id, { songForm: r.songForm || "", ann: r.ann || {}, parts: r.parts || [], bpm: r.bpm || 0, sig: r.sig || "" }, true);
      }
      await put(idxKey, index);
    }
    for (const key of ["lyrics", "hymnLyrics"]) {
      const src = (b[key] && typeof b[key] === "object") ? b[key] : {};
      if (!Object.keys(src).length) continue;
      const cur = await get(key, {});
      for (const [t, text] of Object.entries(src)) if (typeof text === "string" && !(cur[t] || "").trim()) cur[t] = text;
      await put(key, cur);
    }
    await db.sql`UPDATE worship_teams SET ver = ver + 1 WHERE id = ${tid}`;
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
