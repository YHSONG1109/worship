import crypto from "crypto";
import { createClient } from "@libsql/client/web";

const COOKIE_NAME = "wd_session";

// Turso (libSQL over HTTP). Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel.
export function connectionString() {
  const v = process.env.TURSO_DATABASE_URL;
  return v && v.trim() ? v.trim() : null;
}
export function foundConnVar() {
  return connectionString() ? "TURSO_DATABASE_URL" : null;
}

// Small adapter so handlers can write db.sql`... ${value} ...` and get { rows, rowCount }.
const arg = (v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v);
function wrap(client) {
  const run = async (text, params = []) => {
    const r = await client.execute({ sql: text, args: params.map(arg) });
    const rows = r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
    return { rows, rowCount: r.rowsAffected || rows.length };
  };
  return {
    query: run,
    sql: (strs, ...vals) => run(strs.reduce((q, s, i) => q + (i ? "?" : "") + s, ""), vals),
  };
}

let pool = null;
export function getPool() {
  if (pool) return pool;
  const cs = connectionString();
  if (!cs) {
    const err = new Error(
      "데이터베이스가 연결되지 않았어요. Vercel 환경 변수에 TURSO_DATABASE_URL과 TURSO_AUTH_TOKEN을 넣고 Redeploy 해주세요."
    );
    err.code = "NO_DB";
    throw err;
  }
  pool = wrap(createClient({ url: cs, authToken: process.env.TURSO_AUTH_TOKEN }));
  return pool;
}

function secret() {
  // AUTH_SECRET signs session cookies. Falling back to the DB string keeps the app
  // usable if it's missing, but sessions then reset whenever that changes.
  return process.env.AUTH_SECRET || connectionString() || "worship-dashboard-fallback";
}

// ---------- password hashing (scrypt) ----------
export function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), s, 64).toString("hex");
  return { salt: s, hash };
}

export function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash);
  const b = Buffer.from(expectedHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- session cookie: "<userId>.<hmac>" ----------
function sign(value) {
  return crypto.createHmac("sha256", secret()).update(String(value)).digest("hex");
}

export function makeSessionToken(userId) {
  return `${userId}.${sign(userId)}`;
}

export function currentUserId(req) {
  const raw = req.headers.cookie || "";
  const found = raw
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(COOKIE_NAME + "="));
  if (!found) return null;
  const token = decodeURIComponent(found.slice(COOKIE_NAME.length + 1));
  const idx = token.lastIndexOf(".");
  if (idx < 1) return null;
  const id = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = sign(id);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function sessionCookie(token) {
  return [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Secure",
    "Max-Age=" + 60 * 60 * 24 * 365,
  ].join("; ");
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`;
}

// ---------- schema ----------
// Teams (worship_teams) each have a leader (role 'owner') and members who join with an invite code.
// worship_data rows: user_id = -team_id for team-only keys (setlists, tf:*), -grp for the leader's
// shared library (teams with the same grp), member id for personal:* keys.
export const sharedId = (m) => -Number(m.grp);

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
let ensured = false;
export async function ensureTables() {
  if (ensured) return;
  const db = getPool();
  const SCHEMA_VERSION = "3";
  await db.query(`CREATE TABLE IF NOT EXISTS worship_meta (k TEXT PRIMARY KEY, v TEXT)`);
  const { rows: ver } = await db.query(`SELECT v FROM worship_meta WHERE k = 'schema'`);
  if (!(ver.length && ver[0].v === SCHEMA_VERSION)) {
    const stmts = [
      `CREATE TABLE IF NOT EXISTS worship_teams (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, tabs TEXT, grp INTEGER, ver INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${NOW}))`,
      `CREATE TABLE IF NOT EXISTS worship_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
        pw_hash TEXT, pw_salt TEXT, part TEXT, team_id INTEGER, is_super INTEGER NOT NULL DEFAULT 0, acct INTEGER,
        created_at TEXT NOT NULL DEFAULT (${NOW}))`,
      `CREATE TABLE IF NOT EXISTS worship_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, team_id INTEGER NOT NULL DEFAULT 1, member_id INTEGER NOT NULL,
        name TEXT NOT NULL, part TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (${NOW}))`,
      `CREATE TABLE IF NOT EXISTS worship_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, team_id INTEGER NOT NULL DEFAULT 1, member_id INTEGER NOT NULL,
        name TEXT NOT NULL, part TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (${NOW}))`,
      `CREATE TABLE IF NOT EXISTS worship_invites (
        code TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', uses INTEGER NOT NULL DEFAULT 0,
        revoked INTEGER NOT NULL DEFAULT 0, team_id INTEGER, kind TEXT NOT NULL DEFAULT 'member',
        created_at TEXT NOT NULL DEFAULT (${NOW}))`,
      `CREATE TABLE IF NOT EXISTS worship_data (
        user_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (${NOW}),
        PRIMARY KEY (user_id, key))`,
      `CREATE INDEX IF NOT EXISTS msg_team ON worship_messages (team_id, id)`,
      `CREATE INDEX IF NOT EXISTS post_team ON worship_posts (team_id, id)`,
    ];
    for (const q of stmts) await db.query(q);
    // v3: per-team change counter so clients can check "anything new?" with a one-row read
    try { await db.query(`ALTER TABLE worship_teams ADD COLUMN ver INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* already there */ }
    // v2: every team has its own library (no sharing between a leader's teams)
    await db.query(`UPDATE worship_teams SET grp = id`);
    await db.query(`INSERT INTO worship_meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, [SCHEMA_VERSION]);
  }
  // keep the free tier small: chat and 묵상나눔 older than 6 months are dropped
  await db.query(`DELETE FROM worship_messages WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-6 months')`);
  await db.query(`DELETE FROM worship_posts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-6 months')`);
  ensured = true;
}

// The signed-in member (row) or null. A removed member's cookie stops working.
export async function currentMember(req) {
  const id = currentUserId(req);
  if (!id) return null;
  const { rows } = await getPool().sql`SELECT m.id, m.name, m.role, m.part, m.team_id, m.is_super, m.acct, t.grp FROM worship_members m JOIN worship_teams t ON t.id = m.team_id WHERE m.id = ${id}`;
  return rows[0] || null;
}

// 8 chars from an alphabet without look-alikes (0/O, 1/I/L)
export function newInviteCode() {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const b = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += A[b[i] % A.length];
  return out;
}

export const PARTS = ["싱어", "일렉", "통기타", "베이스", "키보드", "신디", "드럼"];
