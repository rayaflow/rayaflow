// Body of the Rayaflow Cloudflare Worker build. build-worker.mjs prepends the
// dashboard, SDK and stylesheet as string constants, then writes worker.js.

const STATES = ['on', 'off', 'percent', 'list'];
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONFIG_KEY = 'config';

// ---------------------------------------------------------------- engine

function hash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function bucket(key, userId) {
  return hash32(key + ':' + userId) % 100;
}

function contextOf(input) {
  if (input === null || input === undefined) return { user: '' };
  if (typeof input === 'string') return { user: input };
  return {
    user: input.user ? String(input.user) : '',
    country: input.country ? String(input.country).toUpperCase() : '',
    plan: input.plan ? String(input.plan) : '',
    version: input.version ? String(input.version) : ''
  };
}

function compareVersion(a, b) {
  const left = String(a || '0').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  const right = String(b || '0').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const l = left[i] || 0;
    const r = right[i] || 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

function listOf(value) {
  if (!value) return null;
  const list = Array.isArray(value) ? value : String(value).split(',');
  const out = list.map(function (item) { return String(item).trim(); }).filter(Boolean);
  return out.length ? out : null;
}

function targetingMiss(flag, ctx) {
  const t = flag && flag.targeting;
  if (!t) return null;
  const countries = listOf(t.countries);
  if (countries) {
    const hit = countries.some(function (c) { return c.toUpperCase() === (ctx.country || ''); });
    if (!hit) return 'country-miss';
  }
  const plans = listOf(t.plans);
  if (plans) {
    const hit = plans.some(function (p) { return p === (ctx.plan || ''); });
    if (!hit) return 'plan-miss';
  }
  if (t.minVersion && compareVersion(ctx.version, t.minVersion) < 0) return 'version-miss';
  if (t.maxVersion && compareVersion(ctx.version, t.maxVersion) > 0) return 'version-miss';
  return null;
}

// Named-list membership ignores case: an address that arrives capitalised from a
// phone keyboard still matches. Percent bucketing stays case-sensitive, so a
// user never moves bucket.
function inList(list, user) {
  const want = String(user || '').toLowerCase();
  if (!want) return false;
  const arr = Array.isArray(list) ? list : [];
  for (let i = 0; i < arr.length; i++) {
    if (String(arr[i]).toLowerCase() === want) return true;
  }
  return false;
}

function evaluate(flag, context) {
  if (!flag) return false;
  const ctx = contextOf(context);
  if (targetingMiss(flag, ctx)) return false;
  if (flag.state === 'on') return true;
  if (flag.state === 'off') return false;
  if (!ctx.user) return false;
  if (flag.state === 'percent') return bucket(flag.key, ctx.user) < (flag.percent || 0);
  if (flag.state === 'list') return inList(flag.users, ctx.user);
  return false;
}

function reason(flag, context) {
  if (!flag) return 'unknown-flag';
  const ctx = contextOf(context);
  const miss = targetingMiss(flag, ctx);
  if (miss) return miss;
  if (flag.state === 'on') return 'on-for-everyone';
  if (flag.state === 'off') return 'off-for-everyone';
  if (!ctx.user) return 'no-user-id';
  if (flag.state === 'percent') {
    return bucket(flag.key, ctx.user) < (flag.percent || 0) ? 'in-rollout' : 'outside-rollout';
  }
  if (flag.state === 'list') {
    return inList(flag.users, ctx.user) ? 'named-user' : 'not-in-list';
  }
  return 'unknown-state';
}

// ----------------------------------------------------------------- store


// ---- public API protection -------------------------------------------------
// Per-IP token bucket. A Worker isolate has its own memory, so this is a
// best-effort limit per isolate, not a global one. Put a real rate limit at the
// edge if you need a hard guarantee.
// The dashboard holds an admin token in memory, so keep script sources tight and
// refuse to be framed. frame-ancestors cannot be set from a meta tag, only here.
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

const RATE_LIMIT_DEFAULT = 120;
const RATE_WINDOW_MS = 60000;
const hits = new Map();

function rateLimit(ip, limit) {
  const now = Date.now();
  let entry = hits.get(ip);
  if (!entry || now - entry.start >= RATE_WINDOW_MS) {
    entry = { start: now, count: 0 };
    hits.set(ip, entry);
  }
  entry.count += 1;
  if (hits.size > 5000) hits.clear();
  if (entry.count <= limit) return { ok: true };
  const retryAfter = Math.ceil((entry.start + RATE_WINDOW_MS - now) / 1000);
  return { ok: false, retryAfter: retryAfter > 0 ? retryAfter : 1 };
}

const MAX_CONTEXT = { user: 256, country: 3, plan: 128, version: 32 };

function contextProblem(ctx) {
  for (const field of Object.keys(MAX_CONTEXT)) {
    const value = ctx[field] || '';
    if (value.length > MAX_CONTEXT[field]) {
      return field + ' must be at most ' + MAX_CONTEXT[field] + ' characters';
    }
  }
  return null;
}

// The revision a caller says it read: body.rev, ?rev= or If-Match.
function expectedRev(request, body, url) {
  if (body && body.rev !== undefined && body.rev !== null && body.rev !== '') {
    const fromBody = Number(body.rev);
    if (Number.isFinite(fromBody)) return fromBody;
  }
  const fromQuery = url.searchParams.get('rev');
  if (fromQuery !== null && fromQuery !== '') {
    const parsed = Number(fromQuery);
    if (Number.isFinite(parsed)) return parsed;
  }
  const header = request.headers.get('If-Match');
  if (header) {
    const parsed = Number(header.replace(/^W\//, '').replace(/"/g, '').trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

let writeChain = Promise.resolve();

// Serialises admin writes inside this isolate so the read-check-write in one
// request cannot interleave with another. Across isolates KV still has no
// compare-and-swap; that gap is what the README documents.
function acquireWriteLock() {
  let release;
  const held = new Promise(function (resolve) { release = resolve; });
  const previous = writeChain;
  writeChain = previous.then(function () { return held; });
  return previous.then(function () { return release; });
}

function conflictResponse(current) {
  return json({
    error: 'conflict',
    message: 'this flag changed since you read it (rev ' + (current && current.rev) + ' now); reload and try again',
    current: current ? publicFlag(current) : null
  }, 409, ADMIN_HEADERS);
}

// Same ceiling as the Node server. request.json() buffers whatever arrives, so
// check the declared size first and the actual text after, and refuse rather
// than parse an oversized body.
const MAX_BODY_BYTES = 100000;

async function readBodyJson(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return { error: 'body too large' };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: 'body too large' };
  if (!text) return { body: {} };
  try {
    return { body: JSON.parse(text) };
  } catch (err) {
    return { error: 'invalid JSON' };
  }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const ENVS = ['production', 'staging'];
const DEFAULT_ENV = 'production';
const CHANGELOG_MAX = 200;

function emptyEnvironments() {
  const out = {};
  for (const one of ENVS) out[one] = [];
  return out;
}

function blankConfig() {
  return { version: 0, updatedAt: new Date(0).toISOString(), environments: emptyEnvironments(), changelog: [] };
}

// null means the caller asked for an environment that does not exist.
function envFrom(url) {
  const asked = url.searchParams.get('env');
  if (asked === null || asked === '') return DEFAULT_ENV;
  const wanted = asked.toLowerCase();
  return ENVS.indexOf(wanted) === -1 ? null : wanted;
}

function unknownEnvResponse(headers) {
  return json({ error: 'unknown environment', allowed: ENVS }, 400, headers || CORS);
}

function flagsOf(config, name) {
  const list = config.environments && config.environments[name];
  return Array.isArray(list) ? list : [];
}

// Who wrote: the credential plus the caller's address, and whatever the client
// named itself with X-Rayaflow-Actor (a claim, not proof).
function actorOf(request) {
  const claimed = String(request.headers.get('X-Rayaflow-Actor') || '').trim().slice(0, 64);
  return claimed || 'admin-token';
}

function logWrite(config, action, name, key, before, after, actor, ip) {
  if (!Array.isArray(config.changelog)) config.changelog = [];
  config.changelog.push({
    at: new Date().toISOString(),
    env: name,
    action: action,
    key: key,
    actor: actor || 'admin-token',
    ip: ip || '',
    before: before === undefined ? null : before,
    after: after === undefined ? null : after
  });
  while (config.changelog.length > CHANGELOG_MAX) config.changelog.shift();
}

// A missing value means "first run". A value that exists but cannot be read is a
// storage failure: returning an empty configuration there would let the next
// write persist the empty one over the real data.
class ConfigCorruptError extends Error {
  constructor(detail) {
    super('stored configuration is unreadable: ' + detail);
    this.name = 'ConfigCorruptError';
  }
}

async function readConfig(env) {
  const raw = await env.FLAGS.get(CONFIG_KEY);
  if (!raw) return blankConfig();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ConfigCorruptError('not valid JSON');
  }
  const environments = emptyEnvironments();
  if (parsed && parsed.environments && typeof parsed.environments === 'object') {
    for (const one of ENVS) {
      if (Array.isArray(parsed.environments[one])) environments[one] = parsed.environments[one];
    }
  } else if (parsed && Array.isArray(parsed.flags)) {
    // v1 stored one flat array. Treat it as production.
    environments.production = parsed.flags;
  } else {
    throw new ConfigCorruptError('no environments and no flags array');
  }
  return {
    version: parsed.version || 0,
    updatedAt: parsed.updatedAt || '',
    environments: environments,
    changelog: Array.isArray(parsed.changelog) ? parsed.changelog : []
  };
}

// A change must always move updatedAt forward, even when two writes land in
// the same millisecond, so clients can trust it as a change marker.
function nextTimestamp(previous) {
  const now = Date.now();
  const last = Date.parse(previous || '');
  const stamp = Number.isFinite(last) && last >= now ? last + 1 : now;
  return new Date(stamp).toISOString();
}

async function writeConfig(env, config) {
  const next = {
    version: (config.version || 0) + 1,
    updatedAt: nextTimestamp(config.updatedAt),
    environments: config.environments,
    changelog: config.changelog || []
  };
  await env.FLAGS.put(CONFIG_KEY, JSON.stringify(next));
  return next;
}

// Public config: enough to evaluate, nothing about people.
function configFlag(flag) {
  const out = { key: flag.key, state: flag.state };
  if (flag.state === 'percent') out.percent = flag.percent;
  if (flag.targeting) out.targeting = flag.targeting;
  return out;
}

function publicFlag(flag) {
  return {
    key: flag.key,
    rev: Number(flag.rev) || 1,
    targeting: flag.targeting || null,
    name: flag.name,
    description: flag.description || '',
    state: flag.state,
    percent: flag.state === 'percent' ? flag.percent : undefined,
    users: flag.state === 'list' ? flag.users : undefined
  };
}


// Targeting is a gate: when the context does not match, the flag is off.
function cleanTargeting(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  const countries = Array.isArray(input.countries) ? input.countries : (input.countries ? String(input.countries).split(',') : null);
  if (countries) {
    const list = countries.map(function (c) { return String(c).trim().toUpperCase(); }).filter(Boolean).slice(0, 200);
    if (list.length) out.countries = list;
  }
  const plans = Array.isArray(input.plans) ? input.plans : (input.plans ? String(input.plans).split(',') : null);
  if (plans) {
    const list = plans.map(function (p) { return String(p).trim(); }).filter(Boolean).slice(0, 50);
    if (list.length) out.plans = list;
  }
  if (input.minVersion) out.minVersion = String(input.minVersion).trim().slice(0, 32);
  if (input.maxVersion) out.maxVersion = String(input.maxVersion).trim().slice(0, 32);
  return Object.keys(out).length ? out : null;
}

function clean(input, existing) {
  const flag = Object.assign({}, existing || {});
  if (typeof input.key === 'string') flag.key = input.key.trim();
  if (typeof input.name === 'string') flag.name = input.name.trim().slice(0, 120);
  if (typeof input.description === 'string') flag.description = input.description.trim().slice(0, 500);
  if (typeof input.state === 'string') flag.state = input.state;
  // Keep the number the caller sent. Clamping here would turn percent 999 into
  // 100 and hide the mistake; validate() refuses it instead.
  if (input.percent !== undefined) flag.percent = Number(input.percent);
  if (input.users !== undefined) {
    const list = Array.isArray(input.users) ? input.users : String(input.users).split(/[\s,]+/);
    flag.users = list.map((one) => String(one).trim()).filter(Boolean).slice(0, 5000);
  }
  if (input.targeting !== undefined) {
    const targeting = cleanTargeting(input.targeting);
    if (targeting) flag.targeting = targeting;
    else delete flag.targeting;
  }
  if (!Number.isFinite(Number(flag.rev)) || Number(flag.rev) < 1) flag.rev = 1;
  if (!flag.name) flag.name = flag.key;
  if (!flag.state) flag.state = 'off';
  if (flag.state === 'percent' && flag.percent === undefined) flag.percent = 0;
  if (flag.state === 'list' && !Array.isArray(flag.users)) flag.users = [];
  return flag;
}

function validate(flag) {
  if (!KEY_RE.test(flag.key || '')) return 'flag key must be 1 to 64 characters: letters, numbers, dot, dash or underscore';
  if (STATES.indexOf(flag.state) === -1) return 'state must be one of on, off, percent, list';
  if (flag.state === 'percent') {
    const pct = Number(flag.percent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return 'percent must be a number from 0 to 100';
  }
  if (flag.targeting) {
    const version = /^[0-9]+(\.[0-9]+)*$/;
    if (flag.targeting.minVersion && !version.test(flag.targeting.minVersion)) return 'minVersion must look like 1.2.3';
    if (flag.targeting.maxVersion && !version.test(flag.targeting.maxVersion)) return 'maxVersion must look like 1.2.3';
  }
  return null;
}

// ------------------------------------------------------------------ http

function json(body, code, headers) {
  return new Response(JSON.stringify(body), {
    status: code || 200,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }, headers || {})
  });
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
  'Access-Control-Max-Age': '86400'
};

// The admin API is same-origin only. A wildcard here would let any page drive it
// if it ever got hold of a token, so admin responses carry no CORS headers at
// all; the dashboard is served from the same origin and needs none.
const ADMIN_HEADERS = {};

// The log keeps CHANGELOG_MAX entries; this is how many one response returns.
function clampLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(Math.floor(n), CHANGELOG_MAX);
}

function text(body, type) {
  return new Response(body, {
    status: 200,
    headers: Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-cache' }, CORS)
  });
}

function etagOf(seed) {
  return '"' + hash32(String(seed)).toString(16) + '"';
}

async function authorized(req, env) {
  const expected = env.ADMIN_TOKEN || '';
  if (!expected) return false;
  const given = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === 'OPTIONS') {
    const adminPath = path.startsWith('/api/admin');
    return new Response(null, { status: 204, headers: adminPath ? ADMIN_HEADERS : CORS });
  }

  if (path === '/sdk.js') return text(SDK_JS, 'application/javascript; charset=utf-8');
  if (path === '/app.js') return text(APP_JS, 'application/javascript; charset=utf-8');
  if (path === '/style.css') return text(STYLE_CSS, 'text/css; charset=utf-8');
  if (path === '/' || path === '/index.html') {
    return new Response(DASHBOARD_HTML, {
      status: 200,
      headers: Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, SECURITY_HEADERS)
    });
  }

  if (path.startsWith('/api/') && !path.startsWith('/api/admin')) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limit = Number((env && env.RATE_LIMIT) || RATE_LIMIT_DEFAULT);
    const limited = rateLimit(ip, limit > 0 ? limit : RATE_LIMIT_DEFAULT);
    if (!limited.ok) {
      return json({ error: 'too many requests, slow down' }, 429, Object.assign({ 'Retry-After': String(limited.retryAfter) }, CORS));
    }
  }

  if (path === '/api/health') {
    const config = await readConfig(env);
    const counts = {};
    for (const one of ENVS) counts[one] = flagsOf(config, one).length;
    return json({ ok: true, flags: counts[DEFAULT_ENV], byEnv: counts, version: config.version, environments: ENVS, runtime: 'worker' }, 200, CORS);
  }

  if (path === '/api/flags' && request.method === 'GET') {
    const config = await readConfig(env);
    const user = url.searchParams.get('user') || '';
    const ctx = {
      user: user,
      country: url.searchParams.get('country') || '',
      plan: url.searchParams.get('plan') || '',
      version: url.searchParams.get('version') || ''
    };
    const badContext = contextProblem(ctx);
    if (badContext) return json({ error: badContext }, 400, CORS);
    const stage = envFrom(url);
    if (!stage) return unknownEnvResponse();
    const flagsInEnv = flagsOf(config, stage);
    const tag = etagOf(stage + ':' + [ctx.user, ctx.country, ctx.plan, ctx.version].join('|') + ':' + JSON.stringify(flagsInEnv));
    if (request.headers.get('If-None-Match') === tag) {
      return new Response(null, { status: 304, headers: Object.assign({ ETag: tag, 'Cache-Control': 'public, max-age=15' }, CORS) });
    }
    const flags = {};
    for (const flag of flagsInEnv) flags[flag.key] = evaluate(flag, ctx);
    return json({ user, env: stage, version: config.version, updatedAt: config.updatedAt, flags }, 200, Object.assign({
      ETag: tag,
      'Cache-Control': 'public, max-age=15, stale-while-revalidate=60'
    }, CORS));
  }

  if (path === '/api/evaluate' && request.method === 'GET') {
    const config = await readConfig(env);
    const key = url.searchParams.get('key') || '';
    const user = url.searchParams.get('user') || '';
    const ctx = {
      user: user,
      country: url.searchParams.get('country') || '',
      plan: url.searchParams.get('plan') || '',
      version: url.searchParams.get('version') || ''
    };
    const badContext = contextProblem(ctx);
    if (badContext) return json({ error: badContext }, 400, CORS);
    const stage = envFrom(url);
    if (!stage) return unknownEnvResponse();
    const flag = flagsOf(config, stage).find((one) => one.key === key);
    if (!flag) return json({ error: 'unknown flag', key }, 404, CORS);
    return json({
      key,
      user,
      enabled: evaluate(flag, ctx),
      reason: reason(flag, ctx),
      version: config.version
    }, 200, Object.assign({ 'Cache-Control': 'public, max-age=15' }, CORS));
  }

  if (path === '/api/config' && request.method === 'GET') {
    const config = await readConfig(env);
    const stage = envFrom(url);
    if (!stage) return unknownEnvResponse();
    return json({ env: stage, version: config.version, updatedAt: config.updatedAt, flags: flagsOf(config, stage).map(configFlag) }, 200, Object.assign({ 'Cache-Control': 'public, max-age=15' }, CORS));
  }

  if (path.startsWith('/api/admin')) {
    if (!(await authorized(request, env))) return json({ error: 'admin token required' }, 401, ADMIN_HEADERS);

    // Writes take the lock before reading, so the revision they check is the one
    // they will write against.
    let release = null;
    if (request.method !== 'GET') release = await acquireWriteLock();
    try {
    const config = await readConfig(env);
    const stage = envFrom(url);
    if (!stage) return unknownEnvResponse(ADMIN_HEADERS);
    const actor = actorOf(request);
    const sourceIp = request.headers.get('CF-Connecting-IP') || '';
    const parts = path.split('/').filter(Boolean);
    const key = parts.length === 4 ? decodeURIComponent(parts[3]) : '';

    if (path === '/api/admin/changelog' && request.method === 'GET') {
      const want = url.searchParams.get('env');
      const limit = clampLimit(url.searchParams.get('limit'));
      const before = url.searchParams.get('before');
      const mine = (config.changelog || []).filter((entry) => !want || entry.env === want).slice().reverse();
      const older = before ? mine.filter((entry) => String(entry.at) < String(before)) : mine;
      const entries = older.slice(0, limit);
      return json({
        env: want || null,
        entries: entries,
        total: mine.length,
        hasMore: older.length > entries.length,
        nextBefore: entries.length ? entries[entries.length - 1].at : null
      }, 200, ADMIN_HEADERS);
    }

    // A whole-config dump for backup: both environments and the log, so a
    // restore never depends on reading the dashboard back.
    if (path === '/api/admin/export' && request.method === 'GET') {
      return json({
        exportedAt: new Date().toISOString(),
        version: config.version,
        updatedAt: config.updatedAt,
        environments: {
          production: flagsOf(config, 'production'),
          staging: flagsOf(config, 'staging')
        },
        changelog: config.changelog || []
      }, 200, Object.assign({ 'Content-Disposition': 'attachment; filename="rayaflow-export.json"' }, ADMIN_HEADERS));
    }

    if (path === '/api/admin/promote' && request.method === 'POST') {
      const parsed = await readBodyJson(request);
      if (parsed.error) return json({ error: parsed.error }, 400, ADMIN_HEADERS);
      const body = parsed.body;
      if (!isPlainObject(body)) return json({ error: 'body must be a JSON object' }, 400, ADMIN_HEADERS);
      const from = String(body.from || 'staging').toLowerCase();
      const to = String(body.to || 'production').toLowerCase();
      if (ENVS.indexOf(from) === -1 || ENVS.indexOf(to) === -1) {
        return json({ error: 'from and to must be one of ' + ENVS.join(', ') }, 400, ADMIN_HEADERS);
      }
      if (from === to) return json({ error: 'from and to are the same environment' }, 400, ADMIN_HEADERS);
      const only = Array.isArray(body.keys) && body.keys.length ? body.keys.map(String) : null;
      const source = flagsOf(config, from).filter((one) => !only || only.indexOf(one.key) !== -1);
      if (!source.length) return json({ error: 'nothing to promote', from }, 404, ADMIN_HEADERS);
      const target = flagsOf(config, to).slice();
      const promoted = [];
      for (const flag of source) {
        const copy = clean(JSON.parse(JSON.stringify(flag)), { createdAt: flag.createdAt });
        copy.updatedAt = new Date().toISOString();
        const at = target.findIndex((one) => one.key === copy.key);
        copy.rev = at === -1 ? 1 : (Number(target[at].rev) || 1) + 1;
        const before = at === -1 ? null : publicFlag(target[at]);
        if (at === -1) target.push(copy); else target[at] = copy;
        logWrite(config, 'promote', to, copy.key, before, publicFlag(copy), actor, sourceIp);
        promoted.push(copy.key);
      }
      const environments = Object.assign({}, config.environments);
      environments[to] = target;
      const saved = await writeConfig(env, { environments, changelog: config.changelog, version: config.version, updatedAt: config.updatedAt });
      return json({ from, to, promoted, version: saved.version }, 200, ADMIN_HEADERS);
    }

    if (path === '/api/admin/flags' && request.method === 'GET') {
      return json({ env: stage, version: config.version, updatedAt: config.updatedAt, flags: flagsOf(config, stage).map(publicFlag) }, 200, ADMIN_HEADERS);
    }

    if (path === '/api/admin/flags' && request.method === 'POST') {
      const parsed = await readBodyJson(request);
      if (parsed.error) return json({ error: parsed.error }, 400, ADMIN_HEADERS);
      const body = parsed.body;
      if (!isPlainObject(body)) return json({ error: 'body must be a JSON object' }, 400, ADMIN_HEADERS);
      const flag = clean(body, { createdAt: new Date().toISOString() });
      const problem = validate(flag);
      if (problem) return json({ error: problem }, 400, ADMIN_HEADERS);
      if (flagsOf(config, stage).some((one) => one.key === flag.key)) return json({ error: 'a flag with that key already exists' }, 409, ADMIN_HEADERS);
      const environments = Object.assign({}, config.environments);
      environments[stage] = flagsOf(config, stage).concat([flag]);
      logWrite(config, 'create', stage, flag.key, null, publicFlag(flag), actor, sourceIp);
      const next = await writeConfig(env, { environments, changelog: config.changelog, version: config.version, updatedAt: config.updatedAt });
      return json({ flag: publicFlag(flag), version: next.version }, 201, ADMIN_HEADERS);
    }

    if (key && request.method === 'PATCH') {
      const existing = flagsOf(config, stage).find((one) => one.key === key);
      if (!existing) return json({ error: 'unknown flag', key }, 404, ADMIN_HEADERS);
      const parsed = await readBodyJson(request);
      if (parsed.error) return json({ error: parsed.error }, 400, ADMIN_HEADERS);
      const body = parsed.body;
      if (!isPlainObject(body)) return json({ error: 'body must be a JSON object' }, 400, ADMIN_HEADERS);
      const want = expectedRev(request, body, url);
      if (want === null) {
        return json({
          error: 'rev required',
          message: 'send the rev you read with the write (body.rev, ?rev= or If-Match) so a stale write cannot overwrite a newer one',
          current: publicFlag(existing)
        }, 428, ADMIN_HEADERS);
      }
      if (want !== (Number(existing.rev) || 1)) return conflictResponse(existing);
      const next = clean(Object.assign({}, body, { key: existing.key }), existing);
      const problem = validate(next);
      if (problem) return json({ error: problem }, 400, ADMIN_HEADERS);
      next.rev = (Number(existing.rev) || 1) + 1;
      next.updatedAt = new Date().toISOString();
      const environments = Object.assign({}, config.environments);
      environments[stage] = flagsOf(config, stage).map((one) => (one.key === key ? next : one));
      logWrite(config, 'update', stage, key, publicFlag(existing), publicFlag(next), actor, sourceIp);
      const saved = await writeConfig(env, { environments, changelog: config.changelog, version: config.version, updatedAt: config.updatedAt });
      return json({ flag: publicFlag(next), version: saved.version }, 200, ADMIN_HEADERS);
    }

    if (key && request.method === 'DELETE') {
      const doomed = flagsOf(config, stage).find((one) => one.key === key);
      if (!doomed) return json({ error: 'unknown flag', key }, 404, ADMIN_HEADERS);
      const wantDelete = expectedRev(request, null, url);
      if (wantDelete === null) {
        return json({ error: 'rev required', message: 'send the rev you read with the delete (?rev= or If-Match)', current: publicFlag(doomed) }, 428, ADMIN_HEADERS);
      }
      if (wantDelete !== (Number(doomed.rev) || 1)) return conflictResponse(doomed);
      const environments = Object.assign({}, config.environments);
      environments[stage] = flagsOf(config, stage).filter((one) => one.key !== key);
      logWrite(config, 'delete', stage, key, publicFlag(doomed), null, actor, sourceIp);
      const saved = await writeConfig(env, { environments, changelog: config.changelog, version: config.version, updatedAt: config.updatedAt });
      return json({ deleted: key, version: saved.version }, 200, ADMIN_HEADERS);
    }

    return json({ error: 'not found' }, 404, ADMIN_HEADERS);
    } finally {
      if (release) release();
    }
  }

  return json({ error: 'not found' }, 404, ADMIN_HEADERS);
}

export default {
  fetch(request, env) {
    return handle(request, env).catch((err) => {
      if (err && err.name === 'ConfigCorruptError') {
        return json({
          error: 'storage-unreadable',
          message: err.message + '. Nothing has been written. Restore the value in KV or delete it to start empty.'
        }, 500, CORS);
      }
      return json({ error: 'worker error', detail: String((err && err.message) || err) }, 500, CORS);
    });
  }
};
