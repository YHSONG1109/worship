import { getPool, ensureTables, currentMember, newInviteCode } from "./_lib.js";

// Owner-only: list members and invite codes, create / stop codes, remove members.
export default async function handler(req, res) {
  try {
    await ensureTables();
    const m = await currentMember(req);
    if (!m) return res.status(401).json({ error: "로그인이 필요해요." });
    if (m.role !== "owner") return res.status(403).json({ error: "관리자만 할 수 있어요." });
    const db = getPool();

    if (req.method === "POST") {
      const b = req.body || {};
      if (b.action === "invite") {
        const label = String(b.label || "").trim().slice(0, 30);
        const code = newInviteCode();
        await db.sql`INSERT INTO worship_invites (code, label) VALUES (${code}, ${label})`;
      } else if (b.action === "revoke") {
        await db.sql`UPDATE worship_invites SET revoked = true WHERE code = ${String(b.code)}`;
      } else if (b.action === "remove") {
        await db.sql`DELETE FROM worship_members WHERE id = ${Number(b.id)} AND role <> 'owner'`;
      } else {
        return res.status(400).json({ error: "알 수 없는 요청이에요." });
      }
    } else if (req.method !== "GET") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const { rows: invites } = await db.sql`SELECT code, label, uses, revoked FROM worship_invites ORDER BY created_at DESC`;
    const { rows: members } = await db.sql`SELECT id, name, role, part, created_at FROM worship_members ORDER BY id`;
    return res.status(200).json({ invites, members });
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
