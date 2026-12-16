import { getPool, ensureTables, currentMember } from "./_lib.js";

// 묵상나눔: free-form posts, newest first. DELETE ?id= (own post; the owner can delete any).
export default async function handler(req, res) {
  try {
    await ensureTables();
    const me = await currentMember(req);
    if (!me) return res.status(401).json({ error: "로그인이 필요해요." });
    const db = getPool();
    if (req.method === "GET") {
      const { rows } = await db.sql`SELECT id, member_id, name, part, body, created_at FROM worship_posts WHERE team_id = ${me.team_id} ORDER BY id DESC LIMIT 100`;
      return res.status(200).json({ posts: rows, me: me.id });
    }
    if (req.method === "POST") {
      const body = String((req.body || {}).body || "").trim().slice(0, 3000);
      if (!body) return res.status(400).json({ error: "내용을 입력해주세요." });
      await db.sql`INSERT INTO worship_posts (team_id, member_id, name, part, body) VALUES (${me.team_id}, ${me.id}, ${me.name}, ${me.part}, ${body})`;
      return res.status(200).json({ ok: true });
    }
    if (req.method === "DELETE") {
      const id = parseInt(req.query.id, 10) || 0;
      const { rowCount } = me.role === "owner"
        ? await db.sql`DELETE FROM worship_posts WHERE id = ${id} AND team_id = ${me.team_id}`
        : await db.sql`DELETE FROM worship_posts WHERE id = ${id} AND team_id = ${me.team_id} AND member_id = ${me.id}`;
      return res.status(rowCount ? 200 : 403).json(rowCount ? { ok: true } : { error: "지울 수 없는 글이에요." });
    }
    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
