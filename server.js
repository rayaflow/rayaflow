#!/usr/bin/env node
'use strict';

// Rayaflow. Feature flags you run yourself. MIT.
// No dependencies. Node 18 or newer.
//
//   node server.js          ->  http://localhost:8787
//
// Environment:
//   PORT             port to listen on (default 8787)
//   RAYAFLOW_TOKEN   admin token for writes (otherwise generated into .rayaflow-token)
//   RAYAFLOW_DATA    path of the flags file (default ./flags.json)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const engine = require('./engine.js');

// Every targeting dimension a request can carry.
function contextFrom(url, userId) {
  return {
    user: userId || '',
    country: url.searchParams.get('country') || '',
    plan: url.searchParams.get('plan') || '',
    version: url.searchParams.get('version') || ''
  };
}

const PORT = Number(process.env.PORT || 8787);
const ROOT = __dirname;
const DATA_FILE = process.env.RAYAFLOW_DATA || process.env.RAYA_DATA || path.join(ROOT, 'flags.json');
const TOKEN_FILE = path.join(ROOT, '.rayaflow-token');
const STATES = ['on', 'off', 'percent', 'list'];
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// ------------------------------------------------------------------ storage

const ENVS = ['production', 'staging'];
const DEFAULT_ENV = 'production';
const CHANGELOG_MAX = 200;

function emptyEnvironments() {
  const out = {};
  for (const env of ENVS) out[env] = [];
  return out;
}

let db = { environments: emptyEnvironments(), changelog: [], version: 1, updatedAt: new Date().toISOString() };

// null means the caller asked for an environment that does not exist. A typo
// must never be answered with production flags.
function envFrom(url) {
  const asked = url.searchParams.get('env');
  if (asked === null || asked === '') return DEFAULT_ENV;
  const wanted = asked.toLowerCase();
  return ENVS.indexOf(wanted) === -1 ? null : wanted;
}

function unknownEnv(res) {
  send(res, 400, { error: 'unknown environment', allowed: ENVS });
}

function flagsOf(env) {
  const list = db.environments[env];
  return Array.isArray(list) ? list : [];
}

// Append-only. Capped so the file cannot grow without bound; the oldest entries
// fall off the front.
// Who wrote. Today there is one credential, so the honest answer is the
// credential plus where it came from; the client may name itself with
// X-Rayaflow-Actor, which is a claim, not proof. Per-user identity arrives with
// accounts in the D1 migration.
function actorOf(req) {
  const claimed = String(req.headers['x-rayaflow-actor'] || '').trim().slice(0, 64);
  return claimed || 'admin-token';
}

function logWrite(action, env, key, before, after, actor, ip) {
  if (!Array.isArray(db.changelog)) db.changelog = [];
  db.changelog.push({
    at: new Date().toISOString(),
    env: env,
    action: action,
    key: key,
    actor: actor || 'admin-token',
    ip: ip || '',
    before: before === undefined ? null : before,
    after: after === undefined ? null : after
  });
  while (db.changelog.length > CHANGELOG_MAX) db.changelog.shift();
}


// ---- public API protection -------------------------------------------------
// Per-IP token bucket, in memory. Enough to stop a script hammering the public
// endpoints from one address; not a distributed limiter.
const RATE_LIMIT = 120;          // requests
const RATE_WINDOW_MS = 60000;    // per minute
const hits = new Map();

function rateLimit(ip) {
  const now = Date.now();
  let entry = hits.get(ip);
  if (!entry || now - entry.start >= RATE_WINDOW_MS) {
    entry = { start: now, count: 0 };
    hits.set(ip, entry);
  }
  entry.count += 1;
  if (hits.size > 5000) hits.clear();  // keep the map from growing forever
  if (entry.count <= RATE_LIMIT) return { ok: true };
  const retryAfter = Math.ceil((entry.start + RATE_WINDOW_MS - now) / 1000);
  return { ok: false, retryAfter: retryAfter > 0 ? retryAfter : 1 };
}

function clientIp(req) {
  const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

// Explicit maximums. Anything longer is refused instead of being truncated.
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

// The revision a caller says it read. Body field, query parameter, or an
// If-Match header ("3", "\"3\"", "W/\"3\""). null means the caller did not say.
function expectedRev(req, body, url) {
  if (body && body.rev !== undefined && body.rev !== null && body.rev !== '') {
    const fromBody = Number(body.rev);
    if (Number.isFinite(fromBody)) return fromBody;
  }
  const fromQuery = url && url.searchParams.get('rev');
  if (fromQuery !== null && fromQuery !== '') {
    const parsed = Number(fromQuery);
    if (Number.isFinite(parsed)) return parsed;
  }
  const header = req.headers['if-match'];
  if (typeof header === 'string' && header) {
    const digits = header.replace(/^W\//, '').replace(/"/g, '').trim();
    const parsed = Number(digits);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function conflict(res, current) {
  send(res, 409, {
    error: 'conflict',
    message: 'this flag changed since you read it (rev ' + (current && current.rev) + ' now); reload and try again',
    current: current ? publicFlag(current) : null
  });
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function load() {
  let raw;
  try {
    raw = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Permissions, a directory where a file should be, a broken mount: do not
      // pretend this is a first run and overwrite the store with an empty one.
      console.error('Rayaflow: cannot read ' + DATA_FILE + ': ' + err.message);
      process.exit(1);
    }
    db = { environments: emptyEnvironments(), changelog: [], version: 1, updatedAt: new Date().toISOString() };
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    // A corrupt store used to reset silently, and the next write then persisted
    // the empty configuration over the real one. Fail loudly instead.
    console.error('Rayaflow: ' + DATA_FILE + ' is not valid JSON: ' + err.message);
    console.error('Fix or move the file, then start again. Nothing has been written.');
    process.exit(1);
  }
  if (!parsed || typeof parsed !== 'object') {
    console.error('Rayaflow: ' + DATA_FILE + ' is not an object. Refusing to start.');
    process.exit(1);
  }
  // v1 stores one flat flags array. Read it as the production environment so an
  // existing file keeps working, and write the new shape on the next save.
  const environments = emptyEnvironments();
  if (parsed.environments && typeof parsed.environments === 'object') {
    for (const env of ENVS) {
      if (Array.isArray(parsed.environments[env])) environments[env] = parsed.environments[env];
    }
  } else if (Array.isArray(parsed.flags)) {
    environments.production = parsed.flags;
  } else {
    console.error('Rayaflow: ' + DATA_FILE + ' has neither environments nor a flags array. Refusing to start.');
    process.exit(1);
  }
  db = {
    environments: environments,
    changelog: Array.isArray(parsed.changelog) ? parsed.changelog : [],
    version: Number(parsed.version) || 1,
    updatedAt: parsed.updatedAt || new Date().toISOString()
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

// Build the next state, write it, and only then make it the live state. A failed
// write must not leave the process serving data that was never stored.
function save() {
  const candidate = {
    environments: db.environments,
    changelog: db.changelog,
    version: (db.version || 0) + 1,
    updatedAt: nextTimestamp(db.updatedAt)
  };
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(candidate, null, 2) + '\n');
  fs.renameSync(tmp, DATA_FILE);
  db = candidate;
}

function adminToken() {
  if (process.env.RAYAFLOW_TOKEN) return process.env.RAYAFLOW_TOKEN;
  if (process.env.RAYA_TOKEN) return process.env.RAYA_TOKEN;
  try {
    const saved = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (saved) return saved;
  } catch (err) {
    // first run
  }
  const fresh = 'adm_' + crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(TOKEN_FILE, fresh + '\n', { mode: 0o600 });
  return fresh;
}

const TOKEN = adminToken();

// ------------------------------------------------------------------- helpers

function send(res, code, body, headers) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {}));
  res.end(text);
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function authorized(req) {
  const header = req.headers.authorization || '';
  const given = header.replace(/^Bearer\s+/i, '').trim();
  if (!given || given.length !== TOKEN.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(TOKEN));
  } catch (err) {
    return false;
  }
}

const MAX_BODY_BYTES = 100000;

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let raw = '';
    let bytes = 0;
    let tooBig = false;
    req.on('data', function (chunk) {
      if (tooBig) return;  // stop keeping it, but let the socket drain
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        tooBig = true;
        raw = '';
        reject(new Error('body too large'));
        return;
      }
      raw += chunk;
    });
    req.on('end', function () {
      if (tooBig || !raw) return tooBig ? undefined : resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('invalid JSON'));
      }
    });
    req.on('error', reject);
  });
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
    flag.users = list.map(function (u) { return String(u).trim(); }).filter(Boolean).slice(0, 5000);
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

function findFlag(env, key) {
  const list = flagsOf(env);
  for (let i = 0; i < list.length; i++) {
    if (list[i].key === key) return list[i];
  }
  return null;
}

// What the public config may carry: enough to evaluate, nothing about people.
// A list flag's user ids never leave the admin endpoint.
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

function flagsPayload(env) {
  return {
    env: env,
    version: db.version,
    updatedAt: db.updatedAt,
    flags: flagsOf(env).map(publicFlag)
  };
}

function etagFor(env, ctx) {
  const context = ctx ? [ctx.user, ctx.country, ctx.plan, ctx.version].join('|') : '';
  return '"' + crypto.createHash('sha1')
    .update(env + ':' + context + ':' + JSON.stringify(flagsOf(env)))
    .digest('hex')
    .slice(0, 20) + '"';
}

// -------------------------------------------------------------------- static

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

// The dashboard holds an admin token in memory, so keep script sources tight and
// refuse to be framed. frame-ancestors cannot be set from a meta tag, only here.
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function serveFile(res, filePath) {
  fs.readFile(filePath, function (err, data) {
    if (err) {
      send(res, 404, { error: 'not found' });
      return;
    }
    const isHtml = (MIME[path.extname(filePath)] || '').indexOf('text/html') === 0;
    res.writeHead(200, Object.assign({
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache'
    }, isHtml ? SECURITY_HEADERS : {}));
    res.end(data);
  });
}

function staticPath(urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  if (rel === '/sdk.js') return path.join(ROOT, 'sdk.js');
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(ROOT, 'public', safe);
  if (!full.startsWith(path.join(ROOT, 'public'))) return null;
  return full;
}

// -------------------------------------------------------------------- routes

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);

  // The admin API is same-origin only: no wildcard CORS, so a page on another
  // origin cannot drive it even if it ever got hold of a token. The Worker does
  // the same.
  if (!url.pathname.startsWith('/api/admin')) cors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/admin')) {
    const limited = rateLimit(clientIp(req));
    if (!limited.ok) {
      send(res, 429, { error: 'too many requests, slow down' }, { 'Retry-After': String(limited.retryAfter) });
      return;
    }
  }

  // public: every flag for one user, cacheable
  if (url.pathname === '/api/flags' && req.method === 'GET') {
    const userId = url.searchParams.get('user') || '';
    const ctx = contextFrom(url, userId);
    const badContext = contextProblem(ctx);
    if (badContext) {
      send(res, 400, { error: badContext });
      return;
    }
    const env = envFrom(url);
    if (!env) { unknownEnv(res); return; }
    const etag = etagFor(env, ctx);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=15, must-revalidate' });
      res.end();
      return;
    }
    send(res, 200, {
      user: userId,
      env: env,
      version: db.version,
      updatedAt: db.updatedAt,
      flags: engine.evaluateAll(flagsOf(env), ctx)
    }, {
      ETag: etag,
      'Cache-Control': 'public, max-age=15, stale-while-revalidate=60'
    });
    return;
  }

  // public: one flag, with the reason
  if (url.pathname === '/api/evaluate' && req.method === 'GET') {
    const key = url.searchParams.get('key') || '';
    const userId = url.searchParams.get('user') || '';
    const ctx = contextFrom(url, userId);
    const env = envFrom(url);
    if (!env) { unknownEnv(res); return; }
    const flag = findFlag(env, key);
    if (!flag) {
      send(res, 404, { error: 'unknown flag', key: key, env: env });
      return;
    }
    send(res, 200, {
      key: key,
      env: env,
      user: userId,
      enabled: engine.evaluate(flag, ctx),
      reason: engine.reason(flag, ctx),
      version: db.version
    }, { 'Cache-Control': 'public, max-age=15, stale-while-revalidate=60' });
    return;
  }

  // public: the snapshot the SDK can evaluate offline
  if (url.pathname === '/api/config' && req.method === 'GET') {
    const env = envFrom(url);
    if (!env) { unknownEnv(res); return; }
    send(res, 200, {
      env: env,
      version: db.version,
      updatedAt: db.updatedAt,
      flags: flagsOf(env).map(configFlag)
    }, { 'Cache-Control': 'public, max-age=15' });
    return;
  }

  if (url.pathname === '/api/health') {
    const counts = {};
    for (const env of ENVS) counts[env] = flagsOf(env).length;
    send(res, 200, { ok: true, flags: counts[DEFAULT_ENV], byEnv: counts, version: db.version, environments: ENVS });
    return;
  }

  // admin
  if (url.pathname.startsWith('/api/admin')) {
    if (!authorized(req)) {
      send(res, 401, { error: 'admin token required' });
      return;
    }

    const env = envFrom(url);
    if (!env) { unknownEnv(res); return; }
    const actor = actorOf(req);
    const sourceIp = clientIp(req);

    // append-only write history, newest first
    if (url.pathname === '/api/admin/changelog' && req.method === 'GET') {
      const want = url.searchParams.get('env');
      const limitRaw = Number(url.searchParams.get('limit'));
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), CHANGELOG_MAX) : 50;
      const before = url.searchParams.get('before');
      const mine = (db.changelog || []).filter(function (entry) {
        return !want || entry.env === want;
      }).slice().reverse();
      const older = before ? mine.filter(function (entry) { return String(entry.at) < String(before); }) : mine;
      const entries = older.slice(0, limit);
      send(res, 200, {
        env: want || null,
        entries: entries,
        total: mine.length,
        hasMore: older.length > entries.length,
        nextBefore: entries.length ? entries[entries.length - 1].at : null
      });
      return;
    }

    // A whole-config dump for backup: both environments plus the log.
    if (url.pathname === '/api/admin/export' && req.method === 'GET') {
      send(res, 200, {
        exportedAt: new Date().toISOString(),
        version: db.version,
        updatedAt: db.updatedAt,
        environments: {
          production: flagsOf(db, 'production'),
          staging: flagsOf(db, 'staging')
        },
        changelog: db.changelog || []
      }, { 'Content-Disposition': 'attachment; filename="rayaflow-export.json"' });
      return;
    }

    // copy flags from one environment to another
    if (url.pathname === '/api/admin/promote' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        send(res, 400, { error: err.message });
        return;
      }
      if (!isPlainObject(body)) {
        send(res, 400, { error: 'body must be a JSON object' });
        return;
      }
      const from = String(body.from || 'staging').toLowerCase();
      const to = String(body.to || 'production').toLowerCase();
      if (ENVS.indexOf(from) === -1 || ENVS.indexOf(to) === -1) {
        send(res, 400, { error: 'from and to must be one of ' + ENVS.join(', ') });
        return;
      }
      if (from === to) {
        send(res, 400, { error: 'from and to are the same environment' });
        return;
      }
      const only = Array.isArray(body.keys) && body.keys.length ? body.keys.map(String) : null;
      const source = flagsOf(from).filter(function (f) { return !only || only.indexOf(f.key) !== -1; });
      if (!source.length) {
        send(res, 404, { error: 'nothing to promote', from: from });
        return;
      }
      const target = flagsOf(to).slice();
      const promoted = [];
      for (const flag of source) {
        const copy = clean(JSON.parse(JSON.stringify(flag)), { createdAt: flag.createdAt });
        copy.updatedAt = new Date().toISOString();
        const at = target.findIndex(function (f) { return f.key === copy.key; });
        copy.rev = at === -1 ? 1 : (Number(target[at].rev) || 1) + 1;
        const before = at === -1 ? null : publicFlag(target[at]);
        if (at === -1) target.push(copy); else target[at] = copy;
        logWrite('promote', to, copy.key, before, publicFlag(copy), actor, sourceIp);
        promoted.push(copy.key);
      }
      db.environments[to] = target;
      save();
      send(res, 200, { from: from, to: to, promoted: promoted, version: db.version });
      return;
    }

    if (url.pathname === '/api/admin/flags' && req.method === 'GET') {
      send(res, 200, flagsPayload(env));
      return;
    }

    if (url.pathname === '/api/admin/flags' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        send(res, 400, { error: err.message });
        return;
      }
      if (!isPlainObject(body)) {
        send(res, 400, { error: 'body must be a JSON object' });
        return;
      }
      const flag = clean(body, { createdAt: new Date().toISOString() });
      const problem = validate(flag);
      if (problem) {
        send(res, 400, { error: problem });
        return;
      }
      if (findFlag(env, flag.key)) {
        send(res, 409, { error: 'a flag with that key already exists' });
        return;
      }
      flagsOf(env).push(flag);
      logWrite('create', env, flag.key, null, publicFlag(flag), actor, sourceIp);
      save();
      send(res, 201, { flag: publicFlag(flag), version: db.version });
      return;
    }

    if (parts.length === 4 && parts[3] && req.method === 'PATCH') {
      const key = decodeURIComponent(parts[3]);
      // Read the body BEFORE looking at the flag: the flag has to be the one that
      // exists at the moment of the check, not one captured before the await.
      let body;
      try {
        body = await readBody(req);
      } catch (err) {
        send(res, 400, { error: err.message });
        return;
      }
      const existing = findFlag(env, key);
      if (!existing) {
        send(res, 404, { error: 'unknown flag', key: key });
        return;
      }
      if (!isPlainObject(body)) {
        send(res, 400, { error: 'body must be a JSON object' });
        return;
      }
      const want = expectedRev(req, body, url);
      if (want === null) {
        send(res, 428, {
          error: 'rev required',
          message: 'send the rev you read with the write (body.rev, ?rev= or If-Match) so a stale write cannot overwrite a newer one',
          current: publicFlag(existing)
        });
        return;
      }
      if (want !== (Number(existing.rev) || 1)) {
        conflict(res, existing);
        return;
      }
      const next = clean(Object.assign({}, body, { key: existing.key }), existing);
      const problem = validate(next);
      if (problem) {
        send(res, 400, { error: problem });
        return;
      }
      next.rev = (Number(existing.rev) || 1) + 1;
      next.updatedAt = new Date().toISOString();
      const before = publicFlag(existing);
      db.environments[env] = flagsOf(env).map(function (f) { return f.key === key ? next : f; });
      logWrite('update', env, key, before, publicFlag(next), actor, sourceIp);
      save();
      send(res, 200, { flag: publicFlag(next), version: db.version });
      return;
    }

    if (parts.length === 4 && parts[3] && req.method === 'DELETE') {
      const key = decodeURIComponent(parts[3]);
      const doomed = findFlag(env, key);
      if (!doomed) {
        send(res, 404, { error: 'unknown flag', key: key });
        return;
      }
      const wantDelete = expectedRev(req, null, url);
      if (wantDelete === null) {
        send(res, 428, {
          error: 'rev required',
          message: 'send the rev you read with the delete (?rev= or If-Match)',
          current: publicFlag(doomed)
        });
        return;
      }
      if (wantDelete !== (Number(doomed.rev) || 1)) {
        conflict(res, doomed);
        return;
      }
      const before = publicFlag(findFlag(env, key));
      db.environments[env] = flagsOf(env).filter(function (f) { return f.key !== key; });
      logWrite('delete', env, key, before, null, actor, sourceIp);
      save();
      send(res, 200, { deleted: key, version: db.version });
      return;
    }

    send(res, 404, { error: 'not found' });
    return;
  }

  if (req.method !== 'GET') {
    send(res, 405, { error: 'method not allowed' });
    return;
  }

  const file = staticPath(url.pathname);
  if (!file) {
    send(res, 404, { error: 'not found' });
    return;
  }
  serveFile(res, file);
}

load();

http.createServer(function (req, res) {
  handle(req, res).catch(function (err) {
    send(res, 500, { error: 'server error', detail: String(err && err.message || err) });
  });
}).listen(PORT, function () {
  console.log('Rayaflow on http://localhost:' + PORT);
  // Never print the token itself. When it came from the environment it is a
  // real secret and this log is often shipped somewhere; when it was generated
  // we say where to find it instead of putting it in the log.
  if (process.env.ADMIN_TOKEN) {
    console.log('admin token: from ADMIN_TOKEN (not printed)');
  } else {
    console.log('admin token: generated, see .rayaflow-token next to the flags file');
  }
  console.log('flags file: ' + DATA_FILE);
});
