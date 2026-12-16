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

    const getVer = async () => String((await db.sql`SELECT ver FROM worship_teams WHERE id = ${me.team_id}`).rows[0]?.ver ?? 0);
    if (req.method === "GET" && req.query.stamp) {
      // one-row "did anything change?" check: clients poll this every few seconds
      return res.status(200).json({ stamp: await getVer() });
    }

    if (req.method === "GET") {
      const stamp = await getVer();   // read before the data: a write in between just triggers one more refresh
      // the whole team shares one data set
      const { rows } = await db.sql`
        SELECT key, value FROM worship_data
        WHERE (user_id = ${-me.team_id} AND (key = 'setlists' OR key LIKE 'tf:%'))
           OR (user_id = ${sharedId(me)} AND key <> 'setlists' AND key NOT LIKE 'tf:%')
           OR (user_id = ${me.id} AND key LIKE 'personal:%')
      `;
      const out = {};
      for (const r of rows) out[r.key] = JSON.parse(r.value);
      return res.status(200).json({ data: out, stamp });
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

      if ([...sets.map((x) => x && x.key), ...deletes].some((k) => typeof k === "string" && !k.startsWith("personal:"))) {
        await db.sql`UPDATE worship_teams SET ver = ver + 1 WHERE id = ${me.team_id}`;
      }
      return res.status(200).json({ ok: true, written: sets.length, removed: deletes.length });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    const msg = e && e.message ? e.message : "서버 오류";
    return res.status(500).json({ error: msg, code: e && e.code ? e.code : undefined });
  }
}
