import {
  getPool, ensureTables, hashPassword, verifyPassword, makeSessionToken,
  sessionCookie, clearCookie, currentMember, adoptLegacyData, PARTS,
} from "./_lib.js";

const clean = (v, max) => String(v || "").trim().slice(0, max);

export default async function handler(req, res) {
  try {
    await ensureTables();
    const db = getPool();

    if (req.method === "GET") {
      const { rows: t } = await db.sql`SELECT name FROM worship_team WHERE id = 1`;
      if (!t.length) return res.status(200).json({ setup: false, authed: false });
      const m = await currentMember(req);
      if (!m) return res.status(200).json({ setup: true, teamName: t[0].name, authed: false });
      return res.status(200).json({
        setup: true, teamName: t[0].name, authed: true,
        userId: m.id, name: m.name, part: m.part || "", owner: m.role === "owner",
      });
    }

    if (req.method === "DELETE") {
      res.setHeader("Set-Cookie", clearCookie());
      return res.status(200).json({ ok: true });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const b = req.body || {};
    const action = b.action;

    // first run: the person who sets up the team becomes the owner
    if (action === "setup") {
      const teamName = clean(b.teamName, 30), name = clean(b.name, 20), password = String(b.password || "");
      if (!teamName || !name) return res.status(400).json({ error: "팀 이름과 내 이름을 입력해주세요." });
      if (password.length < 6) return res.status(400).json({ error: "관리자 비밀번호는 6자 이상으로 해주세요." });
      const { rowCount } = await db.sql`INSERT INTO worship_team (id, name) VALUES (1, ${teamName}) ON CONFLICT (id) DO NOTHING`;
      if (!rowCount) return res.status(409).json({ error: "이미 팀이 만들어져 있어요." });
      const { salt, hash } = hashPassword(password);
      const { rows } = await db.sql`
        INSERT INTO worship_members (name, role, pw_hash, pw_salt) VALUES (${name}, 'owner', ${hash}, ${salt}) RETURNING id`;
      await adoptLegacyData();
      res.setHeader("Set-Cookie", sessionCookie(makeSessionToken(rows[0].id)));
      return res.status(200).json({ ok: true });
    }

    // owner signs back in (new phone, cleared cookies)
    if (action === "owner") {
      const { rows } = await db.sql`SELECT id, pw_hash, pw_salt FROM worship_members WHERE role = 'owner' ORDER BY id LIMIT 1`;
      const o = rows[0];
      if (!o || !verifyPassword(String(b.password || ""), o.pw_salt, o.pw_hash)) {
        return res.status(401).json({ error: "비밀번호가 맞지 않아요." });
      }
      res.setHeader("Set-Cookie", sessionCookie(makeSessionToken(o.id)));
      return res.status(200).json({ ok: true });
    }

    // everyone else: invite code + name, no password
    if (action === "join") {
      const code = clean(b.code, 20).toUpperCase().replace(/[\s-]/g, ""), name = clean(b.name, 20), part = clean(b.part, 10);
      if (!code || !name) return res.status(400).json({ error: "초대코드와 이름을 입력해주세요." });
      if (!PARTS.includes(part)) return res.status(400).json({ error: "역할을 선택해주세요." });
      const { rows: inv } = await db.sql`UPDATE worship_invites SET uses = uses + 1 WHERE code = ${code} AND NOT revoked RETURNING code`;
      if (!inv.length) return res.status(401).json({ error: "초대코드가 맞지 않거나 사용이 중지됐어요." });
      const { rows } = await db.sql`INSERT INTO worship_members (name, role, part) VALUES (${name}, 'member', ${part}) RETURNING id`;
      res.setHeader("Set-Cookie", sessionCookie(makeSessionToken(rows[0].id)));
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "알 수 없는 요청이에요." });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
