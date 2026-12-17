import {
  getPool, ensureTables, hashPassword, verifyPassword, makeSessionToken,
  sessionCookie, clearCookie, currentMember, PARTS,
} from "./_lib.js";

const clean = (v, max) => String(v || "").trim().slice(0, max);

export default async function handler(req, res) {
  try {
    await ensureTables();
    const db = getPool();

    if (req.method === "GET") {
      const { rows: any } = await db.sql`SELECT 1 FROM worship_teams LIMIT 1`;
      if (!any.length) return res.status(200).json({ setup: false, authed: false });
      const m = await currentMember(req);
      if (!m) return res.status(200).json({ setup: true, teamName: "", authed: false });
      const { rows: t } = await db.sql`SELECT name, tabs FROM worship_teams WHERE id = ${m.team_id}`;
      let tabs = null;
      try { tabs = JSON.parse(t[0].tabs); } catch (e) {}
      const teams = m.role === "owner"
        ? (await db.sql`SELECT m.team_id AS id, t.name FROM worship_members m JOIN worship_teams t ON t.id = m.team_id WHERE m.acct = ${m.acct} ORDER BY m.team_id`).rows
        : [];
      return res.status(200).json({
        setup: true, teamName: t[0] ? t[0].name : "", teamId: m.team_id, grp: m.grp, teams, tabs, authed: true,
        userId: m.id, name: m.name, part: m.part || "", owner: m.role === "owner", superAdmin: !!m.is_super,
      });
    }

    if (req.method === "DELETE") {
      res.setHeader("Set-Cookie", clearCookie());
      return res.status(200).json({ ok: true });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const b = req.body || {};
    const action = b.action;
    const login = async (id) => res.setHeader("Set-Cookie", sessionCookie(makeSessionToken(id)));
    const needPw = (pw) => (pw.length < 6 ? "비밀번호는 6자 이상으로 해주세요." : "");
    const mkLeader = async (teamName, name, password) => {
      const { rows: t } = await db.sql`INSERT INTO worship_teams (name) VALUES (${teamName}) RETURNING id`;
      await db.sql`UPDATE worship_teams SET grp = id WHERE id = ${t[0].id}`;
      const { salt, hash } = hashPassword(password);
      const { rows } = await db.sql`
        INSERT INTO worship_members (name, role, pw_hash, pw_salt, team_id) VALUES (${name}, 'owner', ${hash}, ${salt}, ${t[0].id}) RETURNING id`;
      await db.sql`UPDATE worship_members SET acct = id WHERE id = ${rows[0].id}`;
      return { teamId: t[0].id, id: rows[0].id };
    };

    // first run: the person who sets up becomes the owner and the super admin
    if (action === "setup") {
      const teamName = clean(b.teamName, 30), name = clean(b.name, 20), password = String(b.password || "");
      if (!teamName || !name) return res.status(400).json({ error: "팀 이름과 내 이름을 입력해주세요." });
      if (needPw(password)) return res.status(400).json({ error: needPw(password) });
      const { rows: any } = await db.sql`SELECT 1 FROM worship_teams LIMIT 1`;
      if (any.length) return res.status(409).json({ error: "이미 팀이 만들어져 있어요." });
      const r = await mkLeader(teamName, name, password);
      await db.sql`UPDATE worship_members SET is_super = true WHERE id = ${r.id}`;
      login(r.id);
      return res.status(200).json({ ok: true });
    }

    // team leader signs back in (new phone, cleared cookies): name + password
    if (action === "owner") {
      const name = clean(b.name, 20), pw = String(b.password || "");
      const { rows } = await db.sql`SELECT id, pw_hash, pw_salt FROM worship_members WHERE role = 'owner' AND name = ${name}`;
      const o = rows.find((r) => verifyPassword(pw, r.pw_salt, r.pw_hash));
      if (!o) return res.status(401).json({ error: "이름이나 비밀번호가 맞지 않아요." });
      login(o.id);
      return res.status(200).json({ ok: true });
    }

    // team leader invite code: creates a new team with the joiner as its leader
    if (action === "leader") {
      const code = clean(b.code, 20).toUpperCase().replace(/[\s-]/g, ""), teamName = clean(b.teamName, 30), name = clean(b.name, 20), password = String(b.password || "");
      if (!code || !teamName || !name) return res.status(400).json({ error: "팀장 초대코드, 팀 이름, 내 이름을 입력해주세요." });
      if (needPw(password)) return res.status(400).json({ error: needPw(password) });
      const { rows: inv } = await db.sql`UPDATE worship_invites SET uses = uses + 1, revoked = true WHERE code = ${code} AND kind = 'leader' AND NOT revoked RETURNING code`;
      if (!inv.length) return res.status(401).json({ error: "팀장 초대코드가 맞지 않거나 이미 사용됐어요." });
      const r = await mkLeader(teamName, name, password);
      login(r.id);
      return res.status(200).json({ ok: true });
    }

    // a leader who runs several teams: switch between them, or start another one
    if (action === "switch" || action === "newteam") {
      const m = await currentMember(req);
      if (!m || m.role !== "owner") return res.status(403).json({ error: "팀장만 할 수 있어요." });
      if (action === "switch") {
        const { rows } = await db.sql`SELECT id FROM worship_members WHERE acct = ${m.acct} AND team_id = ${Number(b.teamId)}`;
        if (!rows.length) return res.status(403).json({ error: "이동할 수 없는 팀이에요." });
        login(rows[0].id);
      } else {
        const teamName = clean(b.teamName, 30);
        if (!teamName) return res.status(400).json({ error: "팀 이름을 입력해주세요." });
        const { rows: t } = await db.sql`INSERT INTO worship_teams (name) VALUES (${teamName}) RETURNING id`;
        await db.sql`UPDATE worship_teams SET grp = id WHERE id = ${t[0].id}`;
        const { rows: me } = await db.sql`SELECT pw_hash, pw_salt FROM worship_members WHERE id = ${m.id}`;
        const { rows } = await db.sql`
          INSERT INTO worship_members (name, role, pw_hash, pw_salt, team_id, is_super, acct)
          VALUES (${m.name}, 'owner', ${me[0].pw_hash}, ${me[0].pw_salt}, ${t[0].id}, ${m.is_super}, ${m.acct}) RETURNING id`;
        login(rows[0].id);
      }
      return res.status(200).json({ ok: true });
    }

    // everyone else: invite code + name, no password
    if (action === "join") {
      const code = clean(b.code, 20).toUpperCase().replace(/[\s-]/g, ""), name = clean(b.name, 20), part = clean(b.part, 10);
      if (!code || !name) return res.status(400).json({ error: "초대코드와 이름을 입력해주세요." });
      if (!PARTS.includes(part)) return res.status(400).json({ error: "역할을 선택해주세요." });
      const { rows: inv } = await db.sql`UPDATE worship_invites SET uses = uses + 1 WHERE code = ${code} AND kind = 'member' AND NOT revoked RETURNING team_id`;
      if (!inv.length) return res.status(401).json({ error: "초대코드가 맞지 않거나 사용이 중지됐어요." });
      // same name + role in this team = same person on another device: reuse the member (keeps their personal notes)
      const { rows: same } = await db.sql`SELECT id FROM worship_members WHERE team_id = ${inv[0].team_id} AND name = ${name} AND part = ${part} AND role = 'member' ORDER BY id LIMIT 1`;
      if (same.length) { login(same[0].id); return res.status(200).json({ ok: true }); }
      const { rows } = await db.sql`INSERT INTO worship_members (name, role, part, team_id) VALUES (${name}, 'member', ${part}, ${inv[0].team_id}) RETURNING id`;
      login(rows[0].id);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "알 수 없는 요청이에요." });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
