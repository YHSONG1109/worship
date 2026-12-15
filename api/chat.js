import { getPool, ensureTables, currentMember } from "./_lib.js";

// Team group chat. GET ?after=<id> returns newer messages (last 100 when no id); POST {body} adds one.
export default async function handler(req, res) {
  try {
    await ensureTables();
    const me = await currentMember(req);
    if (!me) return res.status(401).json({ error: "로그인이 필요해요." });
    const db = getPool();
    if (req.method === "GET") {
      const after = parseInt(req.query.after, 10) || 0;
      const { rows } = after
        ? await db.sql`SELECT id, member_id, name, part, body, created_at FROM worship_messages WHERE id > ${after} ORDER BY id LIMIT 200`
        : await db.sql`SELECT * FROM (SELECT id, member_id, name, part, body, created_at FROM worship_messages ORDER BY id DESC LIMIT 100) t ORDER BY id`;
      return res.status(200).json({ messages: rows, me: me.id });
    }
    if (req.method === "POST") {
      const body = String((req.body || {}).body || "").trim().slice(0, 1000);
      if (!body) return res.status(400).json({ error: "메시지를 입력해주세요." });
      const { rows } = await db.sql`
        INSERT INTO worship_messages (member_id, name, part, body) VALUES (${me.id}, ${me.name}, ${me.part}, ${body})
        RETURNING id, member_id, name, part, body, created_at`;
      return res.status(200).json({ message: rows[0] });
    }
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
