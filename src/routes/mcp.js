import crypto from 'node:crypto';
import express, { Router } from 'express';
import { readToken, signClaims } from '../auth.js';
import { config, DEFAULT_TENANT_SLUG } from '../config.js';
import { get, run, tenantStorage } from '../db.js';
import { MUSCLE_GROUPS } from '../muscles.js';
import { countTenants, findTenantByGymCode, findTenantBySlug, isValidSlug, tenantDbPath } from '../tenants.js';

/**
 * GymVym for AI apps — Claude, ChatGPT, Gemini and any other MCP client: a
 * remote MCP server at /mcp, plus the OAuth 2.1 authorization server members
 * sign in through. The member connects it once ("custom connector" in Claude,
 * "connector" in ChatGPT, an MCP server URL elsewhere) and can then chat about
 * their workouts, routines, diet and the gym's store.
 *
 * How the pieces fit:
 *
 * - The AI app finds the sign-in from /.well-known/oauth-protected-resource,
 *   registers itself at /oauth/register (dynamic client registration), and
 *   sends the member to /oauth/authorize, where they type their gym code and
 *   the same member ID/phone + password as the app.
 * - That sign-in goes through the real POST /api/portal/login, so it gets the
 *   app's rate limiting and password rules, and leaves a member_sessions row
 *   named after the AI app ("Claude", "ChatGPT") on the member's Devices
 *   screen. Signing that device out cuts it off on its next call.
 * - Every tool forwards to the member API over loopback with a `scope: 'mcp'`
 *   token, which requireMemberAuth (auth.js) accepts for only the handful of
 *   calls the tools make. All the validation, gating (fitness add-on, module
 *   switches, lapsed gyms) and business rules are the app's own, unchanged.
 *
 * Nothing here needs a table: client registrations, codes and tokens are all
 * signed claims (auth.js signClaims). Codes are one-time via an in-memory
 * set, which assumes one server process — true for this deployment.
 */
export const mcpRoutes = Router();

const BRAND = 'GymVym';
const SCOPE = 'workouts';
const ACCESS_TTL = 60 * 60; // an hour; AI apps refresh on their own
const CODE_TTL = 5 * 60;
const CLIENT_TTL = 10 * 365 * 24 * 60 * 60;
// routes/portal.js describeDevice() recognises this to show the AI app's name.
const CONNECTOR_USER_AGENT = 'GymVym AI connector';

/** The name members know an AI app by, from the client_name it registered
 * with ("Claude", "ChatGPT", "Gemini CLI MCP Client" → "Gemini"). It is shown
 * on the sign-in page and the Devices screen. */
function assistantName(clientName) {
  const name = String(clientName ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  const known = [
    [/claude|anthropic/i, 'Claude'],
    [/chatgpt|openai/i, 'ChatGPT'],
    [/gemini|google/i, 'Gemini'],
    [/copilot/i, 'Copilot'],
    [/perplexity/i, 'Perplexity'],
    [/cursor/i, 'Cursor'],
  ].find(([re]) => re.test(name));
  return known ? known[1] : name.slice(0, 40) || 'AI assistant';
}
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const now = () => Math.floor(Date.now() / 1000);

/** The public address ChatGPT reaches us at. MCP_PUBLIC_URL pins it when the
 * proxy in front doesn't pass the scheme through (TRUST_PROXY off). */
function publicOrigin(req) {
  if (process.env.MCP_PUBLIC_URL) return process.env.MCP_PUBLIC_URL.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/** Where this same process answers, for the loopback calls into the member API. */
function internalOrigin(req) {
  if (process.env.MCP_INTERNAL_URL) return process.env.MCP_INTERNAL_URL.replace(/\/+$/, '');
  return `http://127.0.0.1:${req.socket.localPort}`;
}

const tenantPrefix = (slug) => (slug === DEFAULT_TENANT_SLUG ? '' : `/g/${slug}`);

function inTenant(slug, fn) {
  return tenantStorage.run(
    { slug, dbFile: slug === DEFAULT_TENANT_SLUG ? undefined : tenantDbPath(slug), businessType: 'gym' },
    fn,
  );
}

const sha256url = (text) => crypto.createHash('sha256').update(text).digest('base64url');

/* ── Discovery ────────────────────────────────────────────────────────── */

mcpRoutes.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
  const origin = publicOrigin(req);
  res.json({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: BRAND,
  });
});

mcpRoutes.get('/.well-known/oauth-authorization-server', (req, res) => {
  const origin = publicOrigin(req);
  res.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    scopes_supported: [SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
});

/* ── Dynamic client registration (RFC 7591) ──────────────────────────── */

/** https anywhere, or http only back to this machine (local MCP inspectors). */
function acceptableRedirect(uri) {
  try {
    const url = new URL(uri);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

mcpRoutes.post('/oauth/register', (req, res) => {
  const body = req.body ?? {};
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!redirectUris.length || redirectUris.length > 10 || !redirectUris.every(acceptableRedirect)) {
    return res.status(400).json({
      error: 'invalid_redirect_uri',
      error_description: 'redirect_uris must be https URLs (or http to localhost)',
    });
  }
  const clientName = assistantName(body.client_name);
  const issuedAt = now();
  const clientId = signClaims({ scope: 'mcp_client', name: clientName, redirect_uris: redirectUris, exp: issuedAt + CLIENT_TTL });
  return res.status(201).json({
    client_id: clientId,
    client_id_issued_at: issuedAt,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: SCOPE,
  });
});

function readClient(clientId) {
  const claims = readToken(clientId);
  return claims?.scope === 'mcp_client' ? claims : null;
}

/* ── Authorization: the sign-in page ─────────────────────────────────── */

const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const AUTH_PARAMS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];

function page(title, inner) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --bg:#f4f5f7; --card:#fff; --text:#15171a; --muted:#5d6470; --line:#d9dce1; --accent:#1f6feb; --err:#b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0d0f12; --card:#171a1f; --text:#eef0f3; --muted:#9aa3ae; --line:#2b3038; --accent:#4c8dff; --err:#ff8a80; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--text);
         font:16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; padding:16px; }
  main { width:100%; max-width:400px; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:28px 24px; }
  h1 { font-size:22px; margin:0 0 4px; }
  p { margin:0 0 20px; color:var(--muted); font-size:14px; }
  label { display:block; font-size:14px; font-weight:600; margin:14px 0 6px; }
  input { width:100%; padding:12px; font-size:16px; border-radius:10px; border:1px solid var(--line); background:transparent; color:inherit; }
  input:focus { outline:2px solid var(--accent); outline-offset:1px; }
  button { width:100%; margin-top:22px; padding:13px; font-size:16px; font-weight:600; border:0; border-radius:10px; background:var(--accent); color:#fff; cursor:pointer; }
  .err { color:var(--err); background:color-mix(in srgb, var(--err) 10%, transparent); padding:10px 12px; border-radius:10px; font-size:14px; margin-bottom:8px; }
  ul { margin:0 0 4px; padding-left:20px; color:var(--muted); font-size:14px; }
  .hint { font-size:13px; color:var(--muted); margin-top:6px; }
</style></head><body><main>${inner}</main></body></html>`;
}

function signInPage(res, params, client, { error, values = {} } = {}) {
  const hidden = AUTH_PARAMS.map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(params[k])}">`).join('');
  const html = page(`Connect ${BRAND} to ${client.name}`, `
    <h1>Connect ${BRAND}</h1>
    <p><strong>${escapeHtml(client.name)}</strong> wants to use your ${BRAND} account to:</p>
    <ul><li>read your workouts, personal records, diet plan, food log, and body stats (age, height, weight, goal)</li><li>log food, water, weight and workouts for you, update your body stats and calorie and protein targets, and create and edit your routines</li><li>browse your gym's store and your past orders</li></ul>
    <p class="hint">It can't place orders, see your payments, phone or address, or change your password. You can disconnect it any time from Devices in the app.</p>
    ${error ? `<div class="err" role="alert">${escapeHtml(error)}</div>` : ''}
    <form method="post" action="/oauth/authorize">
      ${hidden}
      <label for="gym_code">Gym code</label>
      <input id="gym_code" name="gym_code" autocomplete="off" autocapitalize="characters" value="${escapeHtml(values.gym_code)}" placeholder="e.g. IRN482">
      <div class="hint">The 6-character code you used to find your gym in the app.</div>
      <label for="identifier">Member ID or phone</label>
      <input id="identifier" name="identifier" autocomplete="username" required value="${escapeHtml(values.identifier)}">
      <label for="password">App password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <button type="submit">Sign in and connect</button>
    </form>`);
  return res.status(error ? 400 : 200).type('html').send(html);
}

function badAuthRequest(res, message) {
  return res.status(400).type('html').send(page('Cannot connect', `<h1>Cannot connect</h1><p>${escapeHtml(message)}</p>`));
}

/** Checks the request the AI app sent the member here with. Problems with the
 * client or redirect are shown on the page — redirecting an unverified URI
 * would make this an open redirector. */
function checkAuthRequest(params) {
  const client = readClient(params.client_id);
  if (!client) return { error: 'This connection request is not valid. Start again from your AI app.' };
  const from = assistantName(client.name);
  if (!client.redirect_uris.includes(params.redirect_uri)) {
    return { error: `This connection request has an unexpected return address. Start again from ${from}.` };
  }
  if (!params.code_challenge || params.code_challenge_method !== 'S256') {
    return { error: `This connection request is missing its security check (PKCE S256). Start again from ${from}.` };
  }
  return { client };
}

const authParamsOf = (source) => Object.fromEntries(AUTH_PARAMS.map((k) => [k, source[k] === undefined ? '' : String(source[k])]));

mcpRoutes.get('/oauth/authorize', (req, res) => {
  const params = authParamsOf(req.query);
  if (req.query.response_type !== 'code') return badAuthRequest(res, 'Only the authorization code flow is supported.');
  const { client, error } = checkAuthRequest(params);
  if (error) return badAuthRequest(res, error);
  return signInPage(res, params, client);
});

/** The gym a typed code names: a gym code ("IRN 482"), or its address slug as
 * a fallback. A single-gym install with no registry needs neither. */
function gymFromInput(input) {
  const typed = String(input ?? '').trim();
  if (!typed) return countTenants() === 0 ? { slug: DEFAULT_TENANT_SLUG } : null;
  const byCode = findTenantByGymCode(typed);
  if (byCode) return byCode;
  const slug = typed.toLowerCase();
  return isValidSlug(slug) ? findTenantBySlug(slug) ?? null : null;
}

mcpRoutes.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
  const params = authParamsOf(req.body ?? {});
  const { client, error } = checkAuthRequest(params);
  if (error) return badAuthRequest(res, error);

  const values = { gym_code: String(req.body.gym_code ?? '').slice(0, 60), identifier: String(req.body.identifier ?? '').slice(0, 60) };
  const gym = gymFromInput(values.gym_code);
  if (!gym) return signInPage(res, params, client, { values, error: 'We could not find a gym with that code. Check the code shown in your app.' });

  // The app's own sign-in, so its rate limits and password rules apply as-is.
  let login;
  try {
    const response = await fetch(`${internalOrigin(req)}${tenantPrefix(gym.slug)}/api/portal/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': CONNECTOR_USER_AGENT,
        // Names the Devices-screen row after the AI app, e.g. "Claude".
        'X-Device-Name': encodeURIComponent(assistantName(client.name)),
        'X-Forwarded-For': req.ip,
      },
      body: JSON.stringify({ identifier: values.identifier, password: String(req.body.password ?? '').slice(0, 200) }),
    });
    login = { status: response.status, body: await response.json().catch(() => ({})) };
  } catch {
    return signInPage(res, params, client, { values, error: 'Something went wrong signing you in. Please try again.' });
  }
  if (login.status !== 200 || !login.body.token) {
    const message = login.body?.details?.reason === 'no_password'
      ? "You haven't set an app password yet. Set one in the GymVym app first, then come back."
      : login.body?.error || 'Sign-in failed. Please try again.';
    return signInPage(res, params, client, { values, error: message });
  }

  // The app's full member token is discarded here: ChatGPT only ever gets the
  // narrow `mcp` scope, bound to the session row that sign-in just created.
  const member = readToken(login.body.token);
  const code = signClaims({
    scope: 'mcp_code',
    jti: crypto.randomBytes(12).toString('base64url'),
    sub: member.sub,
    sid: member.sid,
    tenant: member.tenant,
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    cc: params.code_challenge,
    exp: now() + CODE_TTL,
  });

  const target = new URL(params.redirect_uri);
  target.searchParams.set('code', code);
  if (params.state) target.searchParams.set('state', params.state);
  target.searchParams.set('iss', publicOrigin(req));
  return res.redirect(302, target.toString());
});

/* ── Token endpoint ──────────────────────────────────────────────────── */

const usedCodes = new Map(); // jti → exp
function claimCode(jti, exp) {
  const t = now();
  for (const [key, until] of usedCodes) if (until < t) usedCodes.delete(key);
  if (usedCodes.has(jti)) return false;
  usedCodes.set(jti, exp);
  return true;
}

function issueTokens(grant) {
  const t = now();
  const base = { sub: grant.sub, member_id: grant.sub, sid: grant.sid, tenant: grant.tenant };
  // The session row is what keeps both alive: pushing its expiry out with
  // every refresh means a connector in regular use never has to sign in again.
  inTenant(grant.tenant, () =>
    run("UPDATE member_sessions SET expires_at = datetime(?, 'unixepoch'), last_seen_at = datetime('now') WHERE id = ?", [
      t + config.tokenTtlSeconds,
      grant.sid,
    ]),
  );
  return {
    access_token: signClaims({ scope: 'mcp', ...base, exp: t + ACCESS_TTL }),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL,
    refresh_token: signClaims({ scope: 'mcp_refresh', ...base, client_id: grant.client_id, exp: t + config.tokenTtlSeconds }),
    scope: SCOPE,
  };
}

const sessionAlive = (grant) =>
  inTenant(grant.tenant, () =>
    Boolean(get("SELECT 1 AS ok FROM member_sessions WHERE id = ? AND member_id = ? AND expires_at > datetime('now')", [grant.sid, grant.sub])),
  );

const tokenError = (res, error, description) => {
  res.set('Cache-Control', 'no-store');
  return res.status(400).json({ error, error_description: description });
};

mcpRoutes.post('/oauth/token', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
  const body = req.body ?? {};
  res.set('Cache-Control', 'no-store');

  if (body.grant_type === 'authorization_code') {
    const code = readToken(body.code);
    if (code?.scope !== 'mcp_code') return tokenError(res, 'invalid_grant', 'The code is invalid or has expired');
    if (body.client_id && body.client_id !== code.client_id) return tokenError(res, 'invalid_grant', 'The code was issued to another client');
    if (body.redirect_uri !== code.redirect_uri) return tokenError(res, 'invalid_grant', 'redirect_uri does not match');
    if (!body.code_verifier || sha256url(String(body.code_verifier)) !== code.cc) {
      return tokenError(res, 'invalid_grant', 'PKCE verification failed');
    }
    if (!claimCode(code.jti, code.exp)) return tokenError(res, 'invalid_grant', 'The code has already been used');
    if (!sessionAlive(code)) return tokenError(res, 'invalid_grant', 'The sign-in was revoked');
    return res.json(issueTokens(code));
  }

  if (body.grant_type === 'refresh_token') {
    const refresh = readToken(body.refresh_token);
    if (refresh?.scope !== 'mcp_refresh') return tokenError(res, 'invalid_grant', 'The refresh token is invalid or has expired');
    if (body.client_id && body.client_id !== refresh.client_id) return tokenError(res, 'invalid_grant', 'The token was issued to another client');
    if (!sessionAlive(refresh)) return tokenError(res, 'invalid_grant', 'This connection was signed out from the app');
    return res.json(issueTokens(refresh));
  }

  return tokenError(res, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
});

/* ── Tools ───────────────────────────────────────────────────────────── */

/** Demo media and coaching text the app shows beside an exercise: noise to a
 * model, and most of the bytes of a routine or session. */
const NOISE_KEYS = new Set(['media_url', 'media_type', 'instructions', 'secondary_muscles', 'member_id', 'thumbnail_url', 'image_url', 'video_url']);
function lean(value) {
  if (Array.isArray(value)) return value.map(lean);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !NOISE_KEYS.has(k)).map(([k, v]) => [k, lean(v)]));
  }
  return value;
}

const EXERCISE_SCHEMA = {
  type: 'object',
  properties: {
    exercise_name: { type: 'string', description: 'Exact name from search_exercises where possible, so the app shows its demo and history.' },
    muscle_group: { type: 'string', enum: MUSCLE_GROUPS },
    target_sets: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
    target_reps: { type: 'string', description: 'A number or range, e.g. "8-12" or "5".', default: '8-12' },
    target_rpe: { type: 'number', minimum: 1, maximum: 10 },
    rest_seconds: { type: 'integer', minimum: 0, maximum: 900, default: 90 },
    notes: { type: 'string', maxLength: 300 },
  },
  required: ['exercise_name'],
};

const ROUTINE_FIELDS = {
  name: { type: 'string', minLength: 2, maxLength: 100 },
  description: { type: 'string', maxLength: 1000 },
  days: {
    type: 'array',
    minItems: 1,
    maxItems: 7,
    description: 'Each training day of the routine, in order.',
    items: {
      type: 'object',
      properties: {
        day_name: { type: 'string', maxLength: 120, description: 'e.g. "Push", "Day 1 – Upper"' },
        notes: { type: 'string', maxLength: 500 },
        exercises: { type: 'array', minItems: 1, maxItems: 30, items: EXERCISE_SCHEMA },
      },
      required: ['day_name', 'exercises'],
    },
  },
};

const READ = { readOnlyHint: true, openWorldHint: false, destructiveHint: false };
const status = (invoking, invoked) => ({ 'openai/toolInvocation/invoking': invoking, 'openai/toolInvocation/invoked': invoked });
const qs = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s ? `?${s}` : '';
};

/** GET or PUT /nutrition as the body-profile tools report it. */
function bodyProfile(state) {
  const p = state.profile ?? {};
  return {
    age: state.age ?? null,
    sex: p.sex ?? null,
    height_cm: p.height_cm ?? null,
    latest_weight: state.latest_weight ?? null,
    goal: p.goal,
    goal_weight_kg: p.goal_weight_kg ?? null,
    goal_rate_kg_per_week: p.goal_rate_kg,
    activity_level: p.activity_level,
    training_days_per_week: p.training_days,
    training_intensity: p.training_intensity,
    daily_targets: state.effective?.targets ?? null,
    targets_from: state.effective?.source ?? null,
    trainer_diet_plan: state.trainer_plan ? state.trainer_plan.name : null,
    missing: ['height_cm', 'sex']
      .filter((k) => p[k] == null)
      .concat(state.age == null ? ['age'] : [], state.latest_weight ? [] : ['weight']),
  };
}

/** Each tool: its MCP descriptor, and what it does with the member API. */
const TOOLS = [
  {
    name: 'get_workout_history',
    title: 'Workout history',
    description: "The member's logged workout sessions, newest first, with duration, volume, sets, reps and PR count, plus lifetime totals. Use for questions about consistency, frequency or progress over time.",
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 30 },
        since: { type: 'string', description: 'Only sessions on or after this date (YYYY-MM-DD).' },
      },
    },
    annotations: READ,
    _meta: status('Reading your workouts…', 'Read your workouts'),
    async run(call, args) {
      const data = await call('GET', `/workouts/logs${qs({ limit: args.limit })}`);
      const items = data.items
        .filter((l) => !args.since || l.log_date >= args.since)
        .map((l) => ({
          id: l.id,
          workout_name: l.workout_name,
          log_date: l.log_date,
          duration_minutes: Math.round(l.duration_seconds / 60),
          total_volume_kg: l.total_volume_kg,
          total_sets: l.total_sets,
          total_reps: l.total_reps,
          pr_count: l.pr_count,
          notes: l.notes,
        }));
      return { workouts: items, lifetime: data.stats };
    },
  },
  {
    name: 'get_workout',
    title: 'Workout details',
    description: 'One logged session with every set (exercise, weight in kg, reps, set type) and the records it set. Get ids from get_workout_history.',
    inputSchema: { type: 'object', properties: { workout_id: { type: 'integer', minimum: 1 } }, required: ['workout_id'] },
    annotations: READ,
    _meta: status('Opening workout…', 'Opened workout'),
    run: (call, args) => call('GET', `/workouts/logs/${Number(args.workout_id)}`),
  },
  {
    name: 'get_personal_records',
    title: 'Personal records',
    description: "The member's best lift per exercise (heaviest weight, reps, estimated 1RM in kg), strongest first.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Reading your PRs…', 'Read your PRs'),
    async run(call) {
      return { records: (await call('GET', '/workouts/prs')).items };
    },
  },
  {
    name: 'get_exercise_progress',
    title: 'Exercise progress',
    description: 'Every session one exercise appeared in, with its sets and the all-time bests — for questions like "how is my bench progressing?".',
    inputSchema: { type: 'object', properties: { exercise_name: { type: 'string', maxLength: 120 } }, required: ['exercise_name'] },
    annotations: READ,
    _meta: status('Checking progress…', 'Checked progress'),
    run: (call, args) => call('GET', `/workouts/exercise-history${qs({ name: args.exercise_name })}`),
  },
  {
    name: 'search_exercises',
    title: 'Search exercises',
    description: "Searches the gym's exercise library by name and/or muscle group, with the member's last set of each. Use it to pick exact exercise names before creating a routine.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 60 },
        muscle_group: { type: 'string', enum: MUSCLE_GROUPS },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
    },
    annotations: READ,
    _meta: status('Searching exercises…', 'Searched exercises'),
    async run(call, args) {
      const data = await call('GET', `/workouts/exercises${qs({ q: args.query, muscle_group: args.muscle_group })}`);
      return {
        exercises: data.items.slice(0, args.limit ?? 25).map((e) => ({
          name: e.name,
          muscle_group: e.muscle_group,
          equipment: e.equipment,
          last_set: e.previous ?? null,
        })),
      };
    },
  },
  {
    name: 'get_current_workout',
    title: "Today's workout",
    description: "The routine the member is following (their own or their trainer's), which day is up next, and their last session.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status("Checking today's workout…", "Checked today's workout"),
    async run(call) {
      const d = await call('GET', '/workouts/current');
      return { source: d.source, plan: d.plan, today_day: d.today_day, sessions_logged: d.sessions_logged, last_workout: d.last_workout };
    },
  },
  {
    name: 'list_routines',
    title: 'List routines',
    description: "The member's own routines, which one is active, and their trainer's assigned plan if any.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Reading routines…', 'Read routines'),
    run: (call) => call('GET', '/workouts/routines'),
  },
  {
    name: 'get_routine',
    title: 'Routine details',
    description: 'One of the member\'s own routines with every day and exercise target.',
    inputSchema: { type: 'object', properties: { routine_id: { type: 'integer', minimum: 1 } }, required: ['routine_id'] },
    annotations: READ,
    _meta: status('Opening routine…', 'Opened routine'),
    run: (call, args) => call('GET', `/workouts/routines/${Number(args.routine_id)}`),
  },
  {
    name: 'create_routine',
    title: 'Save new routine',
    description: "Saves a new routine to the member's GymVym account, ready to train from in the app. Prefer exact names from search_exercises. Set activate=true to make it the routine the Workout tab follows. Members can keep up to 20 routines.",
    inputSchema: {
      type: 'object',
      properties: { ...ROUTINE_FIELDS, activate: { type: 'boolean', default: false } },
      required: ['name', 'days'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: status('Saving routine to GymVym…', 'Saved routine to GymVym'),
    run: (call, args) =>
      call('POST', '/workouts/routines', { name: args.name, description: args.description, days: args.days, activate: Boolean(args.activate) }),
  },
  {
    name: 'update_routine',
    title: 'Update routine',
    description: "Replaces one of the member's own routines with the given name, description and full list of days (send every day, not just the changed ones — call get_routine first). Trainer-assigned plans cannot be edited.",
    inputSchema: {
      type: 'object',
      properties: { routine_id: { type: 'integer', minimum: 1 }, ...ROUTINE_FIELDS },
      required: ['routine_id', 'name', 'days'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: status('Updating routine…', 'Updated routine'),
    run: (call, args) =>
      call('PUT', `/workouts/routines/${Number(args.routine_id)}`, { name: args.name, description: args.description, days: args.days }),
  },
  {
    name: 'get_nutrition_summary',
    title: 'Nutrition summary',
    description: 'Daily calories, protein, carbs, fats, fibre, sugar and water the member logged, against their targets and calories burned, for up to 31 days.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 31, default: 7 },
        end: { type: 'string', description: 'Last day to include (YYYY-MM-DD); defaults to today.' },
      },
    },
    annotations: READ,
    _meta: status('Reading nutrition…', 'Read nutrition'),
    run: (call, args) => call('GET', `/diets/summary${qs({ days: args.days, end: args.end })}`),
  },
  {
    name: 'get_body_profile',
    title: 'Body profile',
    description: "The member's body stats and goal from their GymVym profile: age, sex, height, latest weight and weigh-in trend, goal (lose / maintain / gain), goal weight and weekly rate, activity level, training days and intensity, and the daily calorie and macro targets in use. Use it to personalise advice, check progress against goals, or judge whether intake fits their body.",
    inputSchema: {
      type: 'object',
      properties: { weight_days: { type: 'integer', minimum: 7, maximum: 730, default: 90, description: 'How many days of weigh-ins to include.' } },
    },
    annotations: READ,
    _meta: status('Reading your profile…', 'Read your profile'),
    async run(call, args) {
      const [state, weight] = await Promise.all([
        call('GET', '/nutrition'),
        call('GET', `/weight${qs({ days: args.weight_days ?? 90 })}`),
      ]);
      return { ...bodyProfile(state), weigh_ins: weight.items };
    },
  },
  {
    name: 'update_body_profile',
    title: 'Update body profile',
    description: "Saves body stats the member tells you to their GymVym profile: height, age (or exact date of birth), sex, goal, goal weight and weekly rate, activity level outside the gym, and training days and intensity. Send only the fields the member gave. For weight use log_weight. Saving stats does not change the daily targets: use suggest_targets to work targets out from them, and set_nutrition_targets to save targets.",
    inputSchema: {
      type: 'object',
      properties: {
        height_cm: { type: 'number', minimum: 100, maximum: 250, description: 'Convert feet/inches to cm.' },
        age: { type: 'integer', minimum: 13, maximum: 100, description: 'Years. Saved as an approximate birth date; prefer birth_date when the member gives it.' },
        birth_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        sex: { type: 'string', enum: ['male', 'female', 'other'] },
        goal: { type: 'string', enum: ['lose', 'maintain', 'gain'] },
        goal_weight_kg: { type: 'number', minimum: 30, maximum: 350 },
        goal_rate_kg: { type: 'number', minimum: 0.1, maximum: 1, description: 'kg per week to lose or gain.' },
        activity_level: {
          type: 'string',
          enum: ['sedentary', 'light', 'moderate', 'very_active'],
          description: 'Daily life outside the gym, e.g. desk job = sedentary.',
        },
        training_days: { type: 'integer', minimum: 0, maximum: 7, description: 'Workouts per week.' },
        training_intensity: { type: 'string', enum: ['light', 'moderate', 'hard'] },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: status('Updating your profile…', 'Updated your profile'),
    async run(call, args) {
      const fields = ['height_cm', 'birth_date', 'sex', 'goal', 'goal_weight_kg', 'goal_rate_kg', 'activity_level', 'training_days', 'training_intensity'];
      const body = Object.fromEntries(fields.filter((k) => args[k] !== undefined && args[k] !== null).map((k) => [k, args[k]]));
      let birthDateApproximate = false;
      if (!body.birth_date && Number.isInteger(args.age)) {
        // Only an age: a birth date half a year before that birthday is the
        // right age for the next six months either way. A stored date that
        // already gives this age is more exact, so it is kept.
        const current = await call('GET', '/nutrition');
        if (current.age !== args.age) {
          const d = new Date();
          d.setUTCFullYear(d.getUTCFullYear() - args.age);
          d.setUTCDate(d.getUTCDate() - 182);
          body.birth_date = d.toISOString().slice(0, 10);
          birthDateApproximate = true;
        }
      }
      if (!Object.keys(body).length) {
        return { ...bodyProfile(await call('GET', '/nutrition')), saved: [] };
      }
      const state = await call('PUT', '/nutrition', body);
      return {
        ...bodyProfile(state),
        saved: Object.keys(body).map((k) => (k === 'birth_date' ? 'age' : k)),
        ...(birthDateApproximate ? { note: 'Age saved from years only; the member can set their exact date of birth in the app.' } : {}),
      };
    },
  },
  {
    name: 'log_weight',
    title: 'Log weight',
    description: 'Records a weigh-in in kg (one per day; logging again the same day replaces it). Only log a weight the member gave.',
    inputSchema: {
      type: 'object',
      properties: {
        weight_kg: { type: 'number', minimum: 25, maximum: 350 },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Defaults to today.' },
      },
      required: ['weight_kg'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: status('Logging weight…', 'Logged weight'),
    run: (call, args) => call('POST', '/weight', { weight_kg: args.weight_kg, log_date: args.date }),
  },
  {
    name: 'suggest_targets',
    title: 'Suggest targets',
    description: "Works out daily calorie, protein, carbs and fats targets with the app's own calculator from the member's saved body stats and goal (BMR, maintenance calories, weeks to goal weight). Nothing is saved: show the member, and call set_nutrition_targets if they want them. If stats are missing it says which; ask the member and save them with update_body_profile or log_weight first.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Working out your targets…', 'Worked out your targets'),
    async run(call) {
      const r = await call('POST', '/nutrition/suggest', {});
      return {
        suggested_targets: r.targets ?? null,
        bmr: r.bmr,
        maintenance_calories: r.maintenance,
        weeks_to_goal: r.weeks_to_goal,
        based_on: r.input ? { ...r.input } : null,
        ...Object.fromEntries(Object.entries(r).filter(([k]) => !['targets', 'bmr', 'maintenance', 'weeks_to_goal', 'input'].includes(k))),
      };
    },
  },
  {
    name: 'set_nutrition_targets',
    title: 'Set nutrition targets',
    description: "Saves the member's own daily targets: calories and/or protein, and optionally carbs, fats, fibre and water. Fields not given keep their current value; if only calories or protein change, carbs and fats are rescaled to fill the rest of the calories in their current split (the result says so). If the member's trainer assigned a diet plan, the first call explains it and asks for override_trainer_plan: true — only send that once the member confirms they want their own targets instead of the trainer's. Only set targets the member asked for or agreed to.",
    inputSchema: {
      type: 'object',
      properties: {
        target_calories: { type: 'integer', minimum: 800, maximum: 10000 },
        target_protein_g: { type: 'integer', minimum: 0, maximum: 1000 },
        target_carbs_g: { type: 'integer', minimum: 0, maximum: 2000 },
        target_fats_g: { type: 'integer', minimum: 0, maximum: 1000 },
        target_fiber_g: { type: 'integer', minimum: 0, maximum: 200 },
        target_water_ml: { type: 'integer', minimum: 0, maximum: 15000 },
        override_trainer_plan: { type: 'boolean', default: false },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: status('Saving your targets…', 'Saved your targets'),
    async run(call, args) {
      const given = (k) => Number.isFinite(args[k]);
      const keys = ['target_calories', 'target_protein_g', 'target_carbs_g', 'target_fats_g', 'target_fiber_g', 'target_water_ml'];
      if (!keys.some(given)) throw new ToolError('Give at least one target to set, e.g. target_calories or target_protein_g.');

      const state = await call('GET', '/nutrition');
      const plan = state.trainer_plan;
      if (plan && !state.profile?.use_own_targets && !args.override_trainer_plan) {
        throw new ToolError(
          `The member's trainer assigned the diet plan "${plan.name}" (${plan.target_calories} kcal, ${plan.target_protein_g} g protein a day), which their targets follow now. ` +
            'Saving their own targets replaces those in the app (they can switch back in the app). Ask the member to confirm, then call again with override_trainer_plan: true.',
        );
      }

      const current = state.effective?.targets ?? {};
      const next = Object.fromEntries(keys.map((k) => [k, given(k) ? Math.round(args[k]) : current[k] ?? null]));
      // Moving calories or protein without saying how the rest splits: carbs
      // and fats fill what is left, in the split they had, so the day still
      // adds up.
      let rebalanced = false;
      const macrosMoved = (given('target_calories') && args.target_calories !== current.target_calories)
        || (given('target_protein_g') && args.target_protein_g !== current.target_protein_g);
      if (macrosMoved && !(given('target_carbs_g') && given('target_fats_g'))) {
        const left = Math.max(0, next.target_calories - next.target_protein_g * 4);
        if (given('target_carbs_g')) {
          next.target_fats_g = Math.max(0, Math.round((left - next.target_carbs_g * 4) / 9));
        } else if (given('target_fats_g')) {
          next.target_carbs_g = Math.max(0, Math.round((left - next.target_fats_g * 9) / 4));
        } else {
          const carbKcal = (current.target_carbs_g ?? 0) * 4;
          const fatKcal = (current.target_fats_g ?? 0) * 9;
          const carbShare = carbKcal + fatKcal > 0 ? carbKcal / (carbKcal + fatKcal) : 0.55;
          next.target_carbs_g = Math.round((left * carbShare) / 4);
          next.target_fats_g = Math.round((left * (1 - carbShare)) / 9);
        }
        rebalanced = true;
      }
      // Fibre left alone follows calories, as it does in the app.
      if (!given('target_fiber_g')) delete next.target_fiber_g;
      for (const k of Object.keys(next)) if (next[k] === null) delete next[k];

      const saved = await call('PUT', '/nutrition', { ...next, use_own_targets: true });
      return {
        daily_targets: saved.effective?.targets ?? null,
        targets_from: saved.effective?.source ?? null,
        ...(rebalanced ? { note: 'Carbs and fats were adjusted to fill the remaining calories.' } : {}),
        ...(plan ? { replaced_trainer_plan: plan.name } : {}),
      };
    },
  },
  {
    name: 'get_diet_plan',
    title: 'Diet plan',
    description: "The diet plan the member's trainer assigned (its meals and foods, if any), and the daily calorie and macro targets the member is following and where they come from.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Reading your diet plan…', 'Read your diet plan'),
    run: (call) => call('GET', '/diets/current'),
  },
  {
    name: 'get_food_log',
    title: 'Food log',
    description: 'Everything the member logged eating on one day, split by meal, with calories, macros, water and the day totals. Use get_nutrition_summary for trends across days.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'The day (YYYY-MM-DD); defaults to today.' } },
    },
    annotations: READ,
    _meta: status('Reading your food log…', 'Read your food log'),
    run: (call, args) => call('GET', `/diets/daily${qs({ date: args.date })}`),
  },
  {
    name: 'list_meal_plans',
    title: 'Saved meal plans',
    description: 'Meal plans the member saved in the app to log again, with their meals and foods.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Reading meal plans…', 'Read meal plans'),
    run: (call) => call('GET', '/diets/meal-plans'),
  },
  {
    name: 'browse_store',
    title: 'Browse the store',
    description: "Products in the member's gym store (supplements, gear and the like): price and MRP in ₹, flavours and sizes with stock, nutrition facts, plus current offers and delivery or desk-pickup times. Filter by a search query or category. Use it to answer questions about what's for sale, compare products, or suggest something that fits the member's goals. It cannot place orders: send the member to the Store tab in the app to buy.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 60, description: 'Words to match in the product name, brand, category or description, e.g. "whey", "creatine".' },
        category: { type: 'string', maxLength: 40, description: 'A category from an earlier browse_store result, e.g. "protein".' },
        limit: { type: 'integer', minimum: 1, maximum: 60, default: 25 },
      },
    },
    annotations: READ,
    _meta: status('Browsing the store…', 'Browsed the store'),
    async run(call, args) {
      const store = await call('GET', '/store');
      if (store.status !== 'live') {
        return { store_open: false, message: "The gym's store isn't open yet." };
      }
      const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const matches = store.products.filter((p) => {
        if (args.category && p.category !== String(args.category).toLowerCase()) return false;
        const text = [p.title, p.brand, p.category, p.description, ...(p.flavors ?? [])].join(' ').toLowerCase();
        return words.every((w) => text.includes(w));
      });
      return {
        store_open: true,
        categories: [...new Set(store.products.map((p) => p.category))],
        total_matches: matches.length,
        products: matches.slice(0, args.limit ?? 25).map((p) => ({
          id: p.id,
          title: p.title,
          brand: p.brand,
          category: p.category,
          description: p.description ? String(p.description).slice(0, 400) : null,
          price: p.from_price,
          mrp: p.mrp,
          featured: Boolean(p.featured),
          nutrition_facts: p.nutrition_facts,
          badges: (p.badges ?? []).map((b) => b.name ?? b).filter(Boolean),
          variants: (p.variants ?? []).map((v) => ({
            label: v.label,
            price: v.effective_price,
            mrp: v.effective_mrp,
            in_stock: Boolean(v.in_stock),
          })),
        })),
        offers: (store.banners ?? []).map((b) => ({ title: b.title, subtitle: b.subtitle })),
        delivery: store.delivery,
        currency: 'INR',
      };
    },
  },
  {
    name: 'get_store_orders',
    title: 'Store orders',
    description: "The member's store orders, newest first: what they bought, totals in ₹, payment and delivery status, and tracking.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Reading your orders…', 'Read your orders'),
    run: (call) => call('GET', '/store/orders'),
  },
  {
    name: 'get_desk_holds',
    title: 'Desk holds',
    description: 'Products the member asked the front desk to keep aside for them, and until when.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    _meta: status('Checking desk holds…', 'Checked desk holds'),
    run: (call) => call('GET', '/store/desk-holds'),
  },

  /* Logging from chat. Every figure the member sees afterwards — macros of a
   * library food, workout totals, calories burned, PRs — is worked out by the
   * app's own endpoints, exactly as when they log in the app. */
  {
    name: 'search_foods',
    title: 'Search foods',
    description: "Searches the gym's food library (Indian home food, packaged foods and more). Each food gives its calories and macros per serving_unit, and its portions (e.g. 1 katori, 1 roti) with the key log_food takes. Use it before log_food so entries use the library's figures.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 80, description: 'e.g. "dal", "paneer", "banana"' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 8 },
      },
      required: ['query'],
    },
    annotations: READ,
    _meta: status('Searching foods…', 'Searched foods'),
    async run(call, args) {
      const data = await call('GET', `/diets/food-search${qs({ q: args.query, external: '0', limit: args.limit ?? 8 })}`);
      return {
        foods: (data.items ?? []).slice(0, args.limit ?? 8).map((f) => ({
          food_id: f.id,
          name: f.name,
          serving_unit: f.serving_unit,
          calories: f.calories,
          protein_g: f.protein_g,
          carbs_g: f.carbs_g,
          fats_g: f.fats_g,
          fiber_g: f.fiber_g,
          portions: (f.portions ?? []).map((p) => ({ key: p.key, label: p.label, grams: p.grams })),
        })),
      };
    },
  },
  {
    name: 'log_food',
    title: 'Log food',
    description: "Adds what the member ate to their GymVym food log, one meal at a time. For each item, either give a food_id from search_foods (with a portion key and how many, or a quantity of its serving_unit) so the app works out the macros, or, for a food not in the library, give food_name and the total calories and macros for what was eaten. Only log what the member says they ate; confirm amounts if unclear. Returns the new entries (their ids can be undone with delete_food_entry) and the day's totals.",
    inputSchema: {
      type: 'object',
      properties: {
        meal_type: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'] },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day eaten (YYYY-MM-DD); defaults to today.' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              food_id: { type: 'integer', minimum: 1 },
              portion: { type: 'string', maxLength: 60, description: 'A portion key from search_foods, e.g. "1-katori".' },
              amount: { type: 'number', minimum: 0.1, maximum: 100, description: 'How many of that portion, e.g. 1.5.' },
              quantity: { type: 'number', minimum: 0.05, maximum: 100, description: 'Multiples of the food\'s serving_unit, when not using a portion.' },
              food_name: { type: 'string', maxLength: 120, description: 'Only for a food not in the library.' },
              serving_unit: { type: 'string', maxLength: 60 },
              calories: { type: 'integer', minimum: 0, maximum: 20000 },
              protein_g: { type: 'number', minimum: 0, maximum: 2000 },
              carbs_g: { type: 'number', minimum: 0, maximum: 2000 },
              fats_g: { type: 'number', minimum: 0, maximum: 2000 },
              fiber_g: { type: 'number', minimum: 0, maximum: 500 },
              sugar_g: { type: 'number', minimum: 0, maximum: 2000 },
            },
          },
        },
      },
      required: ['meal_type', 'items'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: status('Logging food…', 'Logged food'),
    async run(call, args) {
      const items = Array.isArray(args.items) ? args.items : [];
      const logged = [];
      for (const [index, item] of items.entries()) {
        try {
          const entry = await call('POST', '/diets/entries', { ...item, meal_type: args.meal_type, log_date: args.date });
          logged.push({
            entry_id: entry.id,
            food_name: entry.food_name,
            portion: entry.portion_label ?? `${entry.quantity} × ${entry.serving_unit}`,
            calories: entry.calories,
            protein_g: entry.protein_g,
            carbs_g: entry.carbs_g,
            fats_g: entry.fats_g,
          });
        } catch (err) {
          // Say what did land, so the model neither re-logs it nor leaves it.
          const done = logged.length ? ` Items before it were logged: ${JSON.stringify(logged.map((e) => ({ entry_id: e.entry_id, food_name: e.food_name })))}.` : '';
          throw new ToolError(`Item ${index + 1} was not logged: ${err.message}.${done}`);
        }
      }
      const day = await call('GET', `/diets/daily${qs({ date: args.date })}`);
      return { logged, date: day.log_date ?? args.date, day_totals: day.totals, calorie_budget: day.budget };
    },
  },
  {
    name: 'delete_food_entry',
    title: 'Delete food entry',
    description: 'Removes one entry from the food log, e.g. to undo a mistaken log_food. Get entry ids from log_food or get_food_log.',
    inputSchema: { type: 'object', properties: { entry_id: { type: 'integer', minimum: 1 } }, required: ['entry_id'] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: status('Removing entry…', 'Removed entry'),
    run: (call, args) => call('DELETE', `/diets/entries/${Number(args.entry_id)}`),
  },
  {
    name: 'log_water',
    title: 'Log water',
    description: "Adds water the member drank to the day's total, in ml (a glass is about 250 ml).",
    inputSchema: {
      type: 'object',
      properties: {
        add_ml: { type: 'integer', minimum: 1, maximum: 5000 },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Defaults to today.' },
      },
      required: ['add_ml'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: status('Logging water…', 'Logged water'),
    run: (call, args) => call('POST', '/diets/water', { add_ml: args.add_ml, log_date: args.date }),
  },
  {
    name: 'log_workout',
    title: 'Log workout',
    description: "Saves a finished workout session to the member's GymVym history, as if they had tracked it in the app: totals, calories burned and new personal records are worked out by the app and returned. Use exact names from search_exercises. Weights in kg; a bodyweight set is weight_kg 0. For cardio or holds give duration_seconds (and distance_km) instead of reps. Only log what the member says they did, and ask for anything missing (sets, reps, weight). It can be undone with delete_workout.",
    inputSchema: {
      type: 'object',
      properties: {
        workout_name: { type: 'string', minLength: 1, maxLength: 120, description: 'e.g. "Push day", "Morning run"' },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day trained (YYYY-MM-DD), within the last 60 days; defaults to today.' },
        duration_minutes: { type: 'integer', minimum: 0, maximum: 1440 },
        notes: { type: 'string', maxLength: 1000 },
        exercises: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: {
            type: 'object',
            properties: {
              exercise_name: { type: 'string', maxLength: 120 },
              muscle_group: { type: 'string', enum: MUSCLE_GROUPS },
              sets: {
                type: 'array',
                minItems: 1,
                maxItems: 30,
                items: {
                  type: 'object',
                  properties: {
                    weight_kg: { type: 'number', minimum: 0, maximum: 1000 },
                    reps: { type: 'integer', minimum: 0, maximum: 1000 },
                    set_type: { type: 'string', enum: ['normal', 'warmup', 'drop', 'failure'], default: 'normal' },
                    rpe: { type: 'number', minimum: 1, maximum: 10 },
                    duration_seconds: { type: 'integer', minimum: 0, maximum: 86400 },
                    distance_km: { type: 'number', minimum: 0, maximum: 1000 },
                  },
                },
              },
            },
            required: ['exercise_name', 'sets'],
          },
        },
      },
      required: ['workout_name', 'exercises'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: status('Saving workout to GymVym…', 'Saved workout to GymVym'),
    async run(call, args) {
      const sets = (Array.isArray(args.exercises) ? args.exercises : []).flatMap((exercise) =>
        (Array.isArray(exercise?.sets) ? exercise.sets : []).map((set, index) => ({
          ...set,
          exercise_name: exercise.exercise_name,
          muscle_group: exercise.muscle_group,
          set_number: index + 1,
          completed: true,
        })),
      );
      const today = new Date().toISOString().slice(0, 10);
      // Noon UTC is the same calendar day at any gym from UTC−11 to UTC+11,
      // which is the date the app files the session under.
      const endedAt = args.date && args.date !== today ? `${args.date}T12:00:00Z` : undefined;
      // The same request twice (an AI app retrying) is the same workout: the
      // app answers a repeated client_id with the first save. "mcp-" marks it
      // as logged from chat, which is what lets delete_workout undo it.
      const clientId = `mcp-${sha256url(JSON.stringify([args, today])).slice(0, 40)}`;
      const result = await call('POST', '/workouts/logs', {
        workout_name: args.workout_name,
        duration_seconds: Math.round((args.duration_minutes ?? 0) * 60),
        notes: args.notes,
        ended_at: endedAt,
        client_id: clientId,
        sets,
      });
      return {
        workout_id: result.log.id,
        log_date: result.log.log_date,
        already_logged: Boolean(result.duplicate),
        summary: result.summary,
        calories_burned: result.log.calories_burned,
        new_personal_records: result.prs,
        rank_changes: result.ranks ?? null,
      };
    },
  },
  {
    name: 'delete_workout',
    title: 'Delete workout',
    description: 'Deletes a workout that was logged from this chat with log_workout (e.g. it was logged twice or with a wrong weight), and takes back any personal record it set. Workouts tracked in the app cannot be deleted here.',
    inputSchema: { type: 'object', properties: { workout_id: { type: 'integer', minimum: 1 } }, required: ['workout_id'] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    _meta: status('Deleting workout…', 'Deleted workout'),
    run: (call, args) => call('DELETE', `/workouts/logs/${Number(args.workout_id)}`),
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
const SECURITY = [{ type: 'oauth2', scopes: [SCOPE] }];
const toolDescriptors = () =>
  TOOLS.map(({ run: _run, ...descriptor }) => ({ ...descriptor, securitySchemes: SECURITY, _meta: { ...descriptor._meta, securitySchemes: SECURITY } }));

class ToolError extends Error {}

/** A member-API caller bound to one ChatGPT token. */
function memberApi(req, token, grant) {
  const root = `${internalOrigin(req)}${tenantPrefix(grant.tenant)}/api/portal`;
  return async (method, path, body) => {
    const response = await fetch(`${root}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': CONNECTOR_USER_AGENT,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const details = data?.details && typeof data.details === 'object' ? ` ${JSON.stringify(data.details)}` : '';
      throw new ToolError(`${data?.error || `Request failed (${response.status})`}${details}`);
    }
    return data;
  };
}

/* ── MCP over Streamable HTTP (stateless, JSON responses) ────────────── */

const INSTRUCTIONS = `${BRAND} is the member app of the user's gym. These tools read the signed-in member's own workout log, personal records, diet plan, food log and nutrition, browse the gym's store and their store orders, and save routines straight into their ${BRAND} account. Weights are in kg; prices are in Indian rupees (₹). Before create_routine, use search_exercises to match exercise names to the gym's library. Only call create_routine or update_routine when the user asked to save or change a routine. Call get_body_profile for the member's age, height, weight and goal before personal advice; if it lists missing fields, ask the member and save their answers with update_body_profile (weight with log_weight). To change daily calorie or protein targets, suggest_targets works them out and set_nutrition_targets saves them — only once the member agrees. log_food, log_water, log_weight and log_workout write to the member's real log: only log what the member says they ate or did, ask about missing amounts, sets, reps or weights instead of guessing, and use search_foods / search_exercises first so entries match the app's library. The store tools cannot buy anything: point the user to the Store tab in the ${BRAND} app to order.`;

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handleMessage(req, msg, token, grant) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid request');
  const isNotification = msg.id === undefined || msg.id === null;
  if (isNotification) return null;

  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'gymvym', title: BRAND, version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(msg.id, {});
    case 'tools/list':
      return rpcResult(msg.id, { tools: toolDescriptors() });
    case 'resources/list':
      return rpcResult(msg.id, { resources: [] });
    case 'resources/templates/list':
      return rpcResult(msg.id, { resourceTemplates: [] });
    case 'prompts/list':
      return rpcResult(msg.id, { prompts: [] });
    case 'tools/call': {
      const tool = TOOL_BY_NAME.get(msg.params?.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      try {
        const data = lean(await tool.run(memberApi(req, token, grant), args));
        return rpcResult(msg.id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
      } catch (err) {
        const text = err instanceof ToolError ? err.message : 'GymVym could not complete that request. Please try again.';
        return rpcResult(msg.id, { content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

function challenge(req, res, description) {
  res.set(
    'WWW-Authenticate',
    `Bearer resource_metadata="${publicOrigin(req)}/.well-known/oauth-protected-resource", scope="${SCOPE}", error="invalid_token", error_description="${description}"`,
  );
  return res.status(401).json(rpcError(null, -32001, description));
}

mcpRoutes.post('/mcp', async (req, res, next) => {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const grant = readToken(token);
  if (grant?.scope !== 'mcp') return challenge(req, res, 'Sign in to GymVym to continue');
  if (!sessionAlive(grant)) return challenge(req, res, 'This connection was signed out from the app');

  try {
    const body = req.body;
    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((m) => handleMessage(req, m, token, grant)))).filter(Boolean);
      return replies.length ? res.json(replies) : res.status(202).end();
    }
    const reply = await handleMessage(req, body, token, grant);
    return reply ? res.json(reply) : res.status(202).end();
  } catch (err) {
    return next(err);
  }
});

// Stateless server: no server-initiated stream and no session to end.
mcpRoutes.all('/mcp', (_req, res) => res.set('Allow', 'POST').status(405).json(rpcError(null, -32000, 'Method not allowed')));
