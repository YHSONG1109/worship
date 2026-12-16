import { getPool, ensureTables, currentMember } from "./_lib.js";

// Team group chat. DELETE ?id= removes a message. GET ?after=<id> returns newer messages (last 100 when no id); POST {body} adds one.
export default async function handler(req, res) {
  try {
    await ensureTables();
    const me = await currentMember(req);
    if (!me) return res.status(401).json({ error: "로그인이 필요해요." });
    const db = getPool();
    if (req.method === "GET") {
      const after = parseInt(req.query.after, 10) || 0;
      const { rows } = after
        ? await db.sql`SELECT id, member_id, name, part, body, created_at FROM worship_messages WHERE team_id = ${me.team_id} AND id > ${after} ORDER BY id LIMIT 200`
        : await db.sql`SELECT * FROM (SELECT id, member_id, name, part, body, created_at FROM worship_messages WHERE team_id = ${me.team_id} ORDER BY id DESC LIMIT 100) t ORDER BY id`;
      // ids still alive in the last 100, so clients can drop deleted messages
      const { rows: alive } = await db.sql`SELECT id FROM worship_messages WHERE team_id = ${me.team_id} ORDER BY id DESC LIMIT 100`;
      return res.status(200).json({ messages: rows, me: me.id, ids: alive.map(r => r.id) });
    }
    if (req.method === "POST") {
      const body = String((req.body || {}).body || "").trim().slice(0, 1000);
      if (!body) return res.status(400).json({ error: "메시지를 입력해주세요." });
      const { rows } = await db.sql`
        INSERT INTO worship_messages (team_id, member_id, name, part, body) VALUES (${me.team_id}, ${me.id}, ${me.name}, ${me.part}, ${body})
        RETURNING id, member_id, name, part, body, created_at`;
      return res.status(200).json({ message: rows[0] });
    }
    if (req.method === "DELETE") {
      // your own messages; the owner (인도자) can delete anyone's
      const id = parseInt(req.query.id, 10) || 0;
      const { rowCount } = me.role === "owner"
        ? await db.sql`DELETE FROM worship_messages WHERE id = ${id} AND team_id = ${me.team_id}`
        : await db.sql`DELETE FROM worship_messages WHERE id = ${id} AND team_id = ${me.team_id} AND member_id = ${me.id}`;
      return res.status(rowCount ? 200 : 403).json(rowCount ? { ok: true } : { error: "지울 수 없는 메시지예요." });
    }
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
