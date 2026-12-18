import crypto from 'node:crypto';
import { config, DEFAULT_TENANT_SLUG } from './config.js';
import { get, run, tenantStorage } from './db.js';
import { forbidden, unauthorized } from './errors.js';
import { BLOCKED_ACCOUNT_MESSAGE, accountBlock, accountTimezone, enterAccountSpace, isPersonalSpace } from './personal.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, key] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(expected, actual);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function sign(data) {
  return crypto.createHmac('sha256', config.secret).update(data).digest('base64url');
}

/** Compact signed token: <payload>.<hmac>. No third-party JWT dependency needed. */
export function issueToken(user, tenantSlug) {
  const payload = b64url(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      tenant: tenantSlug ?? DEFAULT_TENANT_SLUG,
      exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds,
    }),
  );
  return `${payload}.${sign(payload)}`;
}

/**
 * Operator-console token, for the person who runs the platform rather than
 * any one gym.
 *
 * Deliberately a different shape from a gym token: it carries `scope` and no
 * `tenant`. requireAuth rejects it everywhere in the gym API (its tenant check
 * compares against a real slug, and undefined never matches), and
 * requirePlatformAdmin rejects every gym token in return (they carry no
 * scope). Neither can be mistaken for the other, in either direction.
 */
export function issuePlatformToken(email) {
  const payload = b64url(
    JSON.stringify({
      scope: 'platform',
      email,
      exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds,
    }),
  );
  return `${payload}.${sign(payload)}`;
}

/**
 * Partner-shop token, for a supplement shop signed in to its own panel — not a
 * gym, not a member, not the operator. `scope: 'seller'` makes it inert on
 * every other surface (each of them checks its own scope), and `ver` is the
 * shop's session_version: bumping it on a password change, a reset or a pause
 * signs out every device the shop was signed in on.
 */
export function issueSellerToken(seller) {
  const payload = b64url(
    JSON.stringify({
      scope: 'seller',
      sub: seller.id,
      ver: seller.session_version,
      exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds,
    }),
  );
  return `${payload}.${sign(payload)}`;
}

/**
 * Sliding sessions: a token past half its life comes back renewed in this
 * header on any request it authorises, and the app swaps it in (api.js). So
 * someone who opens the app at least once per tokenTtlSeconds stays signed in
 * for good, and only a device left unused that long has to sign in again.
 */
export const RENEWED_TOKEN_HEADER = 'X-Renewed-Token';

const needsRenewal = (claims) => claims.exp - Math.floor(Date.now() / 1000) < config.tokenTtlSeconds / 2;

export function readToken(token) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = sign(payload);
  if (
    expected.length !== signature.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
  ) {
    return null;
  }
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

/**
 * Member-portal token, for the self-service app a member/student signs into
 * directly — a different person from any `users` row, and a different shape
 * of token again: `scope: 'member'` (vs. a staff token's bare `role`, and a
 * platform token's `scope: 'platform'`), so a token lifted from any one of
 * the three surfaces is inert on the other two in both directions.
 *
 * Each one is also a row in member_sessions, named by the token's `sid`: the
 * member's Devices screen lists those rows, and deleting one signs that
 * device out at its next request instead of at the token's expiry.
 */
/** The X-Device-Name header the member app sends ("vivo Y21") — printable
 * text only and kept short, since it is shown back on the Devices screen. */
export function deviceNameOf(req) {
  const raw = req.get?.('x-device-name');
  if (!raw) return null;
  let name = String(raw);
  try {
    name = decodeURIComponent(name);
  } catch {
    /* sent unencoded — use as is */
  }
  name = name.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return name || null;
}

export function issueMemberToken(member, tenantSlug, { userAgent = null, deviceName = null } = {}) {
  const sid = crypto.randomBytes(18).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + config.tokenTtlSeconds;
  run("DELETE FROM member_sessions WHERE expires_at < datetime('now')");
  run(
    `INSERT INTO member_sessions (id, member_id, user_agent, device_name, expires_at)
     VALUES (?, ?, ?, ?, datetime(?, 'unixepoch'))`,
    [sid, member.id, userAgent ? String(userAgent).slice(0, 400) : null, deviceName, exp],
  );
  return memberToken(member, tenantSlug, sid, exp);
}

function memberToken(member, tenantSlug, sid, exp) {
  const payload = b64url(
    JSON.stringify({
      scope: 'member',
      sub: member.id,
      member_id: member.id,
      code: member.code,
      sid,
      tenant: tenantSlug ?? DEFAULT_TENANT_SLUG,
      exp,
    }),
  );
  return `${payload}.${sign(payload)}`;
}

/** The same device's session, with its expiry pushed out a full
 * tokenTtlSeconds — same `sid`, so the Devices screen still shows one row. */
function renewMemberToken(member, tenantSlug, sid) {
  const exp = Math.floor(Date.now() / 1000) + config.tokenTtlSeconds;
  run("UPDATE member_sessions SET expires_at = datetime(?, 'unixepoch') WHERE id = ?", [exp, sid]);
  return memberToken(member, tenantSlug, sid, exp);
}

/**
 * Any claims object as a signed token — for surfaces with their own `scope`
 * (the ChatGPT connector's codes and tokens, src/routes/mcp.js).
 */
export function signClaims(claims) {
  const payload = b64url(JSON.stringify(claims));
  return `${payload}.${sign(payload)}`;
}

/**
 * What an AI connector token (`scope: 'mcp'`, src/routes/mcp.js — ChatGPT,
 * Claude, Gemini…) may do in the member API: exactly the calls its tools
 * make, and nothing else. It rides on a real member_sessions row, so the
 * member sees "Claude" or "ChatGPT" on their Devices screen and signing it
 * out there cuts it off — but a token lifted from an AI app still cannot
 * change a password, pay, place an order, or read the member's profile, and
 * it can delete only the workouts it logged itself. The
 * store calls it may make drop the member's phone and address
 * (req.viaConnector, routes/portal.js).
 */
const MCP_ALLOWED = [
  ['GET', /^\/api\/portal\/workouts\/(current|routines|routines\/\d+|logs|logs\/\d+|prs|exercise-history|exercises)$/],
  ['POST', /^\/api\/portal\/workouts\/routines$/],
  ['PUT', /^\/api\/portal\/workouts\/routines\/\d+$/],
  ['GET', /^\/api\/portal\/diets\/(summary|current|daily|meal-plans|food-search)$/],
  // Logging from chat. A workout it deletes must be one it logged
  // (DELETE /workouts/logs/:id in routes/portal.js checks).
  ['GET', /^\/api\/portal\/(nutrition|weight)$/],
  ['POST', /^\/api\/portal\/(workouts\/logs|diets\/entries|diets\/water|weight)$/],
  ['DELETE', /^\/api\/portal\/(workouts\/logs|diets\/entries)\/\d+$/],
  // Body stats and targets from chat, and the app's target calculator.
  ['PUT', /^\/api\/portal\/nutrition$/],
  ['POST', /^\/api\/portal\/nutrition\/suggest$/],
  ['GET', /^\/api\/portal\/store(\/orders|\/desk-holds)?$/],
];
const mcpMayCall = (req) => {
  const path = `${req.baseUrl}${req.path}`.replace(/\/+$/, '');
  return MCP_ALLOWED.some(([method, re]) => method === req.method && re.test(path));
};

export function requireMemberAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const claims = readToken(header.startsWith('Bearer ') ? header.slice(7) : header);
  const viaChatGpt = claims?.scope === 'mcp';
  if (!claims || (claims.scope !== 'member' && !(viaChatGpt && mcpMayCall(req)))) {
    return next(unauthorized('Your session has expired, please sign in again'));
  }

  const currentTenant = req.tenant?.slug ?? DEFAULT_TENANT_SLUG;
  if (claims.tenant !== currentTenant) {
    return next(unauthorized('Your session has expired, please sign in again'));
  }

  const member = get('SELECT * FROM members WHERE id = ?', [claims.sub]);
  if (!member) return next(unauthorized('This account no longer exists'));

  // A token from before sessions were recorded has no `sid`, and is simply
  // signed in again — they only ever lasted tokenTtlSeconds anyway.
  const session = claims.sid
    ? get('SELECT id FROM member_sessions WHERE id = ? AND member_id = ?', [claims.sid, member.id])
    : null;
  if (!session) return next(unauthorized('You were signed out of this device, please sign in again'));
  // "Active now" on the Devices screen; at most one write a minute per device.
  run(
    `UPDATE member_sessions SET last_seen_at = datetime('now'), user_agent = COALESCE(?, user_agent),
       device_name = COALESCE(?, device_name)
     WHERE id = ? AND last_seen_at < datetime('now', '-60 seconds')`,
    [req.get('user-agent')?.slice(0, 400) ?? null, deviceNameOf(req), session.id],
  );
  // A ChatGPT token is renewed through its own refresh grant, never into a
  // full member token.
  if (!viaChatGpt && needsRenewal(claims)) {
    res.set(RENEWED_TOKEN_HEADER, renewMemberToken(member, claims.tenant, session.id));
  }

  req.member = member;
  req.memberSessionId = session.id;
  req.viaConnector = viaChatGpt;
  if (isPersonalSpace()) {
    // Blocking signs every device out, so this only catches a request already
    // in flight; it is checked anyway so a block never depends on that.
    if (accountBlock(member.id)) return next(forbidden(BLOCKED_ACCOUNT_MESSAGE));
    // A personal account has no gym clock: "today" is the account's own.
    const store = tenantStorage.getStore();
    if (store && !store.timezone) store.timezone = accountTimezone(member.id) ?? undefined;
    return next();
  }
  // A gym member linked to a GymVym account keeps their fitness data there:
  // those calls continue against the account (src/personal.js).
  if (enterAccountSpace(req, member, next)) return undefined;
  return next();
}

export function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const claims = readToken(header.startsWith('Bearer ') ? header.slice(7) : header);
  // A staff token carries no `scope` at all — only a member token (`'member'`)
  // and a platform token (`'platform'`) do. Without this check, a member
  // token's `sub` (a members.id) would be looked up against `users.id` below,
  // and the two ID spaces both start at 1 and collide constantly.
  if (!claims || claims.scope) return next(unauthorized('Your session has expired, please sign in again'));

  const currentTenant = req.tenant?.slug ?? DEFAULT_TENANT_SLUG;
  if (claims.tenant !== currentTenant) {
    return next(unauthorized('Your session has expired, please sign in again'));
  }

  const row = get(`SELECT id, name, email, role, active, ${PERMISSION_COLUMNS} FROM users WHERE id = ?`, [claims.sub]);
  if (!row || !row.active) return next(unauthorized('This account is no longer active'));
  if (needsRenewal(claims)) res.set(RENEWED_TOKEN_HEADER, issueToken(row, claims.tenant));

  req.user = withPermissions(row);
  return next();
}

/**
 * What the gym owner lets each staff account see and do with money, set per
 * account on the Staff screen. Read from the row on every request (never from
 * the token), so switching one off takes effect on the very next call.
 *
 * - finance: revenue, collections, the payment ledger, P&L, expenses and
 *   money reports — "how much has the gym taken".
 * - fees: record a payment, sell a membership, confirm an app payment, and see
 *   the payment history of the one member being served.
 *
 * An admin is the owner and always holds every permission.
 */
export const PERMISSIONS = ['finance', 'fees'];
const PERMISSION_COLUMNS = PERMISSIONS.map((p) => `perm_${p}`).join(', ');

export function withPermissions(row) {
  const { active, ...user } = row;
  const permissions = {};
  for (const perm of PERMISSIONS) {
    permissions[perm] = row.role === 'admin' || Boolean(row[`perm_${perm}`]);
    delete user[`perm_${perm}`];
  }
  return { ...user, active, permissions };
}

export function userCan(user, perm) {
  return Boolean(user?.permissions?.[perm]);
}

const PERMISSION_DENIED = {
  finance: 'Your account does not have access to revenue and collections. Ask the gym owner to turn it on.',
  fees: 'Your account cannot collect fees. Ask the gym owner to turn it on.',
};

/** Passes if the signed-in staff account holds any one of `perms`. */
export function requirePermission(...perms) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!perms.some((perm) => userCan(req.user, perm))) return next(forbidden(PERMISSION_DENIED[perms[0]]));
    return next();
  };
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(forbidden(`This action is limited to: ${roles.join(', ')}`));
    }
    return next();
  };
}

/** Roles allowed to change money/membership records. */
export const MANAGES_BILLING = ['admin', 'manager'];
