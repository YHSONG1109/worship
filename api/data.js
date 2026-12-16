import { getPool, ensureTables, currentMember, sharedId } from "./_lib.js";

export const config = {
  api: {
    bodyParser: { sizeLimit: "20mb" },
  },
};

export default async function handler(req, res) {
  try {
    await ensureTables();
    const me = await currentMember(req);
    if (!me) {
      return res.status(401).json({ error: "로그인이 필요해요." });
    }
    const db = getPool();
    // "personal:*" keys (private handwriting) belong to this member only; everything else is team-wide
    // team-only keys (콘티, 송폼/필기 per team); everything else is the leader's shared library
    const isTeamKey = (key) => key === "setlists" || key.startsWith("tf:");
    const ownerOf = (key) => (key.startsWith("personal:") ? me.id : isTeamKey(key) ? -me.team_id : sharedId(me));

    if (req.method === "GET" && req.query.stamp) {
      // tiny "did anything change?" check so idle clients don't re-download the whole library
      const { rows } = await db.sql`
        SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS t FROM worship_data
        WHERE (user_id = ${-me.team_id} AND (key = 'setlists' OR key LIKE 'tf:%'))
           OR (user_id = ${sharedId(me)} AND key <> 'setlists' AND key NOT LIKE 'tf:%')
           OR (user_id = ${me.id} AND key LIKE 'personal:%')`;
      return res.status(200).json({ stamp: rows[0].n + "|" + rows[0].t });
    }

    if (req.method === "GET") {
      // the whole team shares one data set
      const { rows } = await db.sql`
        SELECT key, value FROM worship_data
        WHERE (user_id = ${-me.team_id} AND (key = 'setlists' OR key LIKE 'tf:%'))
           OR (user_id = ${sharedId(me)} AND key <> 'setlists' AND key NOT LIKE 'tf:%')
           OR (user_id = ${me.id} AND key LIKE 'personal:%')
      `;
      const out = {};
      for (const r of rows) out[r.key] = JSON.parse(r.value);
      const { rows: st } = await db.sql`
        SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS t FROM worship_data
        WHERE (user_id = ${-me.team_id} AND (key = 'setlists' OR key LIKE 'tf:%'))
           OR (user_id = ${sharedId(me)} AND key <> 'setlists' AND key NOT LIKE 'tf:%')
           OR (user_id = ${me.id} AND key LIKE 'personal:%')`;
      return res.status(200).json({ data: out, stamp: st[0].n + "|" + st[0].t });
    }

    if (req.method === "POST") {
      const sets = (req.body && req.body.sets) || [];
      const deletes = (req.body && req.body.deletes) || [];

      for (const item of sets) {
        if (!item || typeof item.key !== "string") continue;
        await db.sql`
          INSERT INTO worship_data (user_id, key, value, updated_at)
          VALUES (${ownerOf(item.key)}, ${item.key}, ${JSON.stringify(item.value)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT (user_id, key)
          DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        `;
      }
      for (const key of deletes) {
        if (typeof key !== "string") continue;
        await db.sql`DELETE FROM worship_data WHERE user_id = ${ownerOf(key)} AND key = ${key}`;
      }

      return res.status(200).json({ ok: true, written: sets.length, removed: deletes.length });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    const msg = e && e.message ? e.message : "서버 오류";
    return res.status(500).json({ error: msg, code: e && e.code ? e.code : undefined });
  }
}
