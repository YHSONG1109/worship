import { getPool, ensureTables, currentMember, newInviteCode } from "./_lib.js";

// Owner-only (own team): list members and invite codes, create / stop codes, remove members.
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
        await db.sql`INSERT INTO worship_invites (code, label, team_id) VALUES (${code}, ${label}, ${m.team_id})`;
      } else if (b.action === "leader-invite" && m.is_super) {
        const label = String(b.label || "").trim().slice(0, 30);
        await db.sql`INSERT INTO worship_invites (code, label, kind) VALUES (${newInviteCode()}, ${label}, 'leader')`;
      } else if (b.action === "rename") {
        const name = String(b.name || "").trim().slice(0, 30);
        const tid = m.is_super && b.teamId ? Number(b.teamId) : m.team_id;
        if (!name) return res.status(400).json({ error: "팀 이름을 입력해주세요." });
        await db.sql`UPDATE worship_teams SET name = ${name} WHERE id = ${tid}`;
      } else if (b.action === "delete-team" && m.is_super) {
        const tid = Number(b.teamId);
        if (tid === m.team_id) return res.status(400).json({ error: "지금 들어와 있는 팀은 지울 수 없어요. 다른 팀으로 전환한 뒤 지워주세요." });
        await db.sql`DELETE FROM worship_data WHERE user_id IN (SELECT id FROM worship_members WHERE team_id = ${tid})`;
        await db.sql`DELETE FROM worship_data WHERE user_id = ${-tid} AND (key = 'setlists' OR key LIKE 'tf:%')`;
        // the shared library goes only with the last team that uses it
        await db.sql`DELETE FROM worship_data WHERE user_id = -(SELECT grp FROM worship_teams WHERE id = ${tid})
          AND NOT EXISTS (SELECT 1 FROM worship_teams WHERE grp = (SELECT grp FROM worship_teams WHERE id = ${tid}) AND id <> ${tid})`;
        await db.sql`DELETE FROM worship_messages WHERE team_id = ${tid}`;
        await db.sql`DELETE FROM worship_posts WHERE team_id = ${tid}`;
        await db.sql`DELETE FROM worship_invites WHERE team_id = ${tid}`;
        await db.sql`DELETE FROM worship_members WHERE team_id = ${tid}`;
        await db.sql`DELETE FROM worship_teams WHERE id = ${tid}`;
      } else if (b.action === "tabs") {
        const ok = ["contee", "score", "hymn", "lyrics", "chat", "share", "stats", "metro"];
        const tabs = (Array.isArray(b.tabs) ? b.tabs : []).filter((t) => ok.includes(t));
        await db.sql`UPDATE worship_teams SET tabs = ${JSON.stringify(tabs)} WHERE id = ${m.team_id}`;
      } else if (b.action === "revoke") {
        await db.sql`UPDATE worship_invites SET revoked = true WHERE code = ${String(b.code)} AND (team_id = ${m.team_id} OR (kind = 'leader' AND ${!!m.is_super}))`;
      } else if (b.action === "merge-dups") {
        // same name + role = one person: keep the oldest row, fold the others' personal notes (personal:ann) into it
        const { rows: ms } = await db.sql`SELECT id, name, part FROM worship_members WHERE team_id = ${m.team_id} AND role = 'member' ORDER BY id`;
        const groups = {};
        ms.forEach((x) => (groups[x.name + "|" + x.part] = groups[x.name + "|" + x.part] || []).push(x.id));
        const parse = (v) => { try { const o = JSON.parse(v); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } };
        for (const ids of Object.values(groups)) {
          if (ids.length < 2) continue;
          const keep = ids[0];
          for (const dup of ids.slice(1)) {
            const { rows: a } = await db.sql`SELECT value FROM worship_data WHERE user_id = ${keep} AND key = 'personal:ann'`;
            const { rows: d } = await db.sql`SELECT value FROM worship_data WHERE user_id = ${dup} AND key = 'personal:ann'`;
            if (d.length) {
              const out = a.length ? parse(a[0].value) : {};
              const src = parse(d[0].value);
              for (const k of Object.keys(src)) {
                out[k] = out[k] || {};
                for (const img of Object.keys(src[k] || {})) {
                  const have = Array.isArray(out[k][img]) ? out[k][img] : [], add = Array.isArray(src[k][img]) ? src[k][img] : [];
                  const seen = new Set(have.map((x) => JSON.stringify(x)));
                  out[k][img] = have.concat(add.filter((x) => !seen.has(JSON.stringify(x))));
                }
              }
              await db.sql`INSERT INTO worship_data (user_id, key, value, updated_at) VALUES (${keep}, 'personal:ann', ${JSON.stringify(out)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
            }
            await db.sql`DELETE FROM worship_data WHERE user_id = ${dup}`;
            await db.sql`DELETE FROM worship_members WHERE id = ${dup}`;
          }
        }
      } else if (b.action === "remove") {
        await db.sql`DELETE FROM worship_members WHERE id = ${Number(b.id)} AND team_id = ${m.team_id} AND role <> 'owner'`;
      } else {
        return res.status(400).json({ error: "알 수 없는 요청이에요." });
      }
    } else if (req.method !== "GET") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const { rows: invites } = await db.sql`SELECT code, label, uses, revoked FROM worship_invites WHERE kind = 'member' AND team_id = ${m.team_id} ORDER BY created_at DESC`;
    const { rows: members } = await db.sql`SELECT id, name, role, part, created_at FROM worship_members WHERE team_id = ${m.team_id} ORDER BY id`;
    const { rows: tt } = await db.sql`SELECT tabs FROM worship_teams WHERE id = ${m.team_id}`;
    let tabs = null;
    try { tabs = JSON.parse(tt[0].tabs); } catch (e) {}
    const out = { invites, members, tabs };
    if (m.is_super) {
      out.leaderInvites = (await db.sql`SELECT code, label, uses, revoked FROM worship_invites WHERE kind = 'leader' ORDER BY created_at DESC`).rows;
      out.teams = (await db.sql`SELECT t.id, t.name, (SELECT group_concat(name, ', ') FROM worship_members WHERE team_id = t.id AND role = 'owner') AS leaders,
        (SELECT COUNT(*) FROM worship_members WHERE team_id = t.id) AS n FROM worship_teams t ORDER BY t.id`).rows;
    }
    return res.status(200).json(out);
  } catch (e) {
    return res.status(500).json({ error: e && e.message ? e.message : "서버 오류" });
  }
}
