import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const cookieName = 'upgoose_token';
const authSchemaPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sql', 'auth-schema.sql');

export function createAuth({ psqlRows, psqlExec, sqlLiteral, jsonLiteral, readJson }) {
  async function ensureAuthSchema() {
    await psqlExec(await readFile(authSchemaPath, 'utf8'));
    await seedUser();
  }

  async function seedUser() {
    const username = normalizeUsername(process.env.AUTH_SEED_USERNAME);
    const password = String(process.env.AUTH_SEED_PASSWORD || '');
    if (!username || !password) return;
    const passwordHash = await hashPassword(password);
    const rows = await psqlRows(`
      select user_id
      from public.app_users
      where lower(username) = lower(${sqlLiteral(username)})
      limit 1
    `);
    const userId = rows[0]?.user_id || `user-${username}`;
    await psqlExec(`
      insert into public.app_users (user_id, display_name, auth_provider, external_subject, username, password_hash, role, status, quota_config, usage_state, updated_at)
      values (${sqlLiteral(userId)}, ${sqlLiteral(username)}, 'password', ${sqlLiteral(username)}, ${sqlLiteral(username)}, ${sqlLiteral(passwordHash)}, 'admin', 'active', '{}'::jsonb, '{}'::jsonb, now())
      on conflict (user_id) do update set
        display_name = excluded.display_name,
        auth_provider = 'password',
        external_subject = excluded.external_subject,
        username = excluded.username,
        password_hash = excluded.password_hash,
        role = excluded.role,
        status = 'active',
        updated_at = now();
    `);
  }

  async function login(req, res, sendJson) {
    const body = await readJson(req);
    const username = normalizeUsername(body.username);
    const password = String(body.password || '');
    if (!username || !password) return sendJson(res, { ok: false, error: '请输入用户名和密码。' }, 400);
    if (!jwtSecret()) return sendJson(res, { ok: false, error: '服务端未配置 JWT_SECRET。' }, 500);

    const rows = await psqlRows(`
      select user_id, display_name, username, password_hash, role, status
      from public.app_users
      where lower(username) = lower(${sqlLiteral(username)})
      limit 1
    `);
    const row = rows[0];
    if (!row || row.status !== 'active' || !await verifyPassword(password, row.password_hash || '')) {
      return sendJson(res, { ok: false, error: '用户名或密码不正确。' }, 401);
    }

    await psqlExec(`update public.app_users set last_login_at = now(), updated_at = now() where user_id = ${sqlLiteral(row.user_id)};`);
    const user = await buildUser(row);
    res.setHeader('Set-Cookie', buildCookie(signToken(user), cookieMaxAge()));
    return sendJson(res, { ok: true, user });
  }

  function logout(res, sendJson) {
    res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return sendJson(res, { ok: true });
  }

  async function me(req) {
    return requireUser(req);
  }

  async function requireUser(req) {
    const token = parseCookies(req.headers.cookie || '')[cookieName] || '';
    const payload = verifyToken(token);
    if (!payload?.sub) throw authError('请先登录。');
    const rows = await psqlRows(`
      select user_id, display_name, username, role, status
      from public.app_users
      where user_id = ${sqlLiteral(payload.sub)} and status = 'active'
      limit 1
    `);
    if (!rows[0]) throw authError('登录已失效，请重新登录。');
    return buildUser(rows[0]);
  }

  async function requirePermission(user, permissionKey) {
    const currentUser = user?.permissions ? user : await buildUser(user || {});
    if (!currentUser.permissions.includes(permissionKey)) throw permissionError(permissionKey);
    return currentUser;
  }

  async function buildUser(row) {
    const user = publicUser(row);
    user.permissions = await loadPermissions(user.userId, user.role);
    return user;
  }

  async function loadPermissions(userId, role) {
    const rows = await psqlRows(`
      with role_permissions as (
        select permission_key, 'allow'::text as effect
        from public.app_role_permissions
        where role = ${sqlLiteral(role || 'user')}
      ),
      user_permissions as (
        select permission_key, effect
        from public.app_user_permissions
        where user_id = ${sqlLiteral(userId)}
      ),
      merged as (
        select * from role_permissions
        union all
        select * from user_permissions
      )
      select permission_key
      from merged
      group by permission_key
      having bool_or(effect = 'allow') and not bool_or(effect = 'deny')
      order by permission_key
    `);
    return rows.map((row) => row.permission_key);
  }

  return { ensureAuthSchema, login, logout, me, requireUser, requirePermission };
}

function publicUser(row) {
  return {
    userId: row.user_id,
    displayName: row.display_name || row.username || row.user_id,
    username: row.username || '',
    role: row.role || 'user',
  };
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('base64url');
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${Buffer.from(key).toString('base64url')}`;
}

async function verifyPassword(password, passwordHash) {
  const [scheme, salt, expected] = String(passwordHash || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const actual = Buffer.from(await scrypt(password, salt, 64));
  const expectedBuffer = Buffer.from(expected, 'base64url');
  return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
}

function signToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: user.userId, username: user.username, iat: now, exp: now + cookieMaxAge() };
  const header = { alg: 'HS256', typ: 'JWT' };
  const unsigned = `${base64Json(header)}.${base64Json(payload)}`;
  return `${unsigned}.${hmac(unsigned)}`;
}

function verifyToken(token) {
  if (!jwtSecret()) return null;
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const unsigned = `${parts[0]}.${parts[1]}`;
  if (!constantEqual(parts[2], hmac(unsigned))) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (payload.exp && Number(payload.exp) < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function hmac(value) {
  return createHmac('sha256', jwtSecret()).update(value).digest('base64url');
}

function constantEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function base64Json(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function parseCookies(header) {
  return Object.fromEntries(String(header || '').split(';').map((part) => {
    const [key, ...rest] = part.trim().split('=');
    return [key, decodeURIComponent(rest.join('='))];
  }).filter(([key]) => key));
}

function buildCookie(token, maxAge) {
  return `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function cookieMaxAge() {
  return Math.max(60, Number(process.env.JWT_EXPIRES_SECONDS || 60 * 60 * 24 * 7));
}

function jwtSecret() {
  return String(process.env.JWT_SECRET || '').trim();
}

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function authError(message) {
  const error = new Error(message);
  error.status = 401;
  return error;
}

function permissionError(permissionKey) {
  const error = new Error('没有权限访问该功能。');
  error.status = 403;
  error.permission = permissionKey;
  return error;
}
