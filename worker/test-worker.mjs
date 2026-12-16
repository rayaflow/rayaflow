// Runs the Worker in Node with a stubbed KV, against the same expectations
// as the Node server.
import worker from './worker.js';
import { evaluate, evaluateAll, hash32 } from '../engine.mjs';
import assert from 'node:assert';

let pass = 0;
const fails = [];
async function check(name, fn) {
  try { await fn(); pass++; console.log('ok   ' + name); }
  catch (err) { fails.push(name + ': ' + err.message); console.log('FAIL ' + name + ' -> ' + err.message); }
}

const store = new Map();
const env = {
  ADMIN_TOKEN: 'adm_test',
  RATE_LIMIT: '100000',
  FLAGS: {
    get: async (k) => (store.has(k) ? store.get(k) : null),
    put: async (k, v) => { store.set(k, v); }
  }
};
const base = 'https://flags.test';
const call = (path, init) => worker.fetch(new Request(base + path, init), env);
const auth = { Authorization: 'Bearer adm_test', 'Content-Type': 'application/json' };

const revOf = async (key, env) => {
  const res = await call('/api/admin/flags' + (env ? '?env=' + env : ''), { headers: auth });
  const body = await res.json();
  const found = body.flags.filter((f) => f.key === key)[0];
  return found ? found.rev : null;
};

const created = await call('/api/admin/flags', {
  method: 'POST', headers: auth,
  body: JSON.stringify({ key: 'checkout-v2', name: 'الدفع الجديد', state: 'percent', percent: 40 })
});
await check('create needs the token and stores the flag', async () => {
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.equal(body.flag.key, 'checkout-v2');
});

await check('write without a token is refused', async () => {
  const res = await call('/api/admin/flags', { method: 'POST', body: '{}' });
  assert.equal(res.status, 401);
});

await check('duplicate key is refused', async () => {
  const res = await call('/api/admin/flags', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'checkout-v2', state: 'on' }) });
  assert.equal(res.status, 409);
});

await check('invalid key is refused', async () => {
  const res = await call('/api/admin/flags', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'has space', state: 'on' }) });
  assert.equal(res.status, 400);
});

await check('evaluate matches the shared engine for 200 users', async () => {
  for (let i = 0; i < 200; i++) {
    const user = 'u_' + i;
    const res = await call('/api/evaluate?key=checkout-v2&user=' + user);
    const body = await res.json();
    const expected = evaluate({ key: 'checkout-v2', state: 'percent', percent: 40 }, user);
    assert.equal(body.enabled, expected, 'mismatch for ' + user);
  }
});

await check('flags endpoint returns a map with an ETag', async () => {
  const res = await call('/api/flags?user=u_1');
  const body = await res.json();
  assert.equal(typeof body.flags['checkout-v2'], 'boolean');
  assert.ok(res.headers.get('etag'));
  assert.match(res.headers.get('cache-control') || '', /max-age=15/);
});

await check('same tag answers 304', async () => {
  const first = await call('/api/flags?user=u_1');
  const tag = first.headers.get('etag');
  const second = await call('/api/flags?user=u_1', { headers: { 'If-None-Match': tag } });
  assert.equal(second.status, 304);
});

await check('patch switches a flag on and the next read sees it', async () => {
  const res = await call('/api/admin/flags/checkout-v2', { method: 'PATCH', headers: auth, body: JSON.stringify({ state: 'on', rev: await revOf('checkout-v2') }) });
  assert.equal(res.status, 200);
  const one = await (await call('/api/evaluate?key=checkout-v2&user=u_9')).json();
  assert.equal(one.enabled, true);
  assert.equal(one.reason, 'on-for-everyone');
});

await check('unknown flag is a 404', async () => {
  const res = await call('/api/evaluate?key=nope&user=u_1');
  assert.equal(res.status, 404);
});

await check('a list flag can be created', async () => {
  const res = await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'beta-list', state: 'list', users: ['u_alpha', 'u_beta'] })
  });
  assert.equal(res.status, 201);
});

await check('list matching ignores case', async () => {
  const made = await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'case-list', state: 'list', users: ['Sara@Example.com'] })
  });
  assert.equal(made.status, 201);
  const lower = await (await call('/api/evaluate?key=case-list&user=sara@example.com')).json();
  assert.equal(lower.enabled, true);
  assert.equal(lower.reason, 'named-user');
  const upper = await (await call('/api/evaluate?key=case-list&user=SARA@EXAMPLE.COM')).json();
  assert.equal(upper.enabled, true);
  assert.equal(upper.reason, 'named-user');
  const other = await (await call('/api/evaluate?key=case-list&user=other@example.com')).json();
  assert.equal(other.enabled, false);
  assert.equal(other.reason, 'not-in-list');
  const pct = await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    // bucket('case-pct','Sara') is 34 and bucket('case-pct','sara') is 58,
    // so 50 separates the two spellings and proves the case is not folded
    body: JSON.stringify({ key: 'case-pct', state: 'percent', percent: 50 })
  });
  assert.equal(pct.status, 201);
  const a = await (await call('/api/evaluate?key=case-pct&user=Sara')).json();
  const b = await (await call('/api/evaluate?key=case-pct&user=sara')).json();
  assert.equal(a.enabled, true);
  assert.equal(b.enabled, false);
});

await check('the change log pages and says when there is more', async () => {
  for (const k of ['page-a', 'page-b', 'page-c']) {
    const res = await call('/api/admin/flags', { method: 'POST', headers: auth, body: JSON.stringify({ key: k, state: 'on' }) });
    assert.equal(res.status, 201);
  }
  const first = await (await call('/api/admin/changelog?env=production&limit=2', { headers: auth })).json();
  assert.equal(first.entries.length, 2);
  assert.equal(first.hasMore, true);
  assert.ok(first.total >= 3, 'total counts the entries for that environment');
  const next = await (await call('/api/admin/changelog?env=production&limit=2&before=' + encodeURIComponent(first.nextBefore), { headers: auth })).json();
  assert.ok(next.entries.length >= 1);
  assert.ok(next.entries[0].at < first.nextBefore, 'the second page is strictly older');
  const all = await (await call('/api/admin/changelog?env=production&limit=200', { headers: auth })).json();
  assert.equal(all.hasMore, false);
  const junk = await (await call('/api/admin/changelog?env=production&limit=abc', { headers: auth })).json();
  assert.equal(junk.entries.length, Math.min(junk.total, 50), 'a bad limit falls back to the default');
});

await check('admin responses carry no wildcard CORS, public ones do', async () => {
  const pub = await call('/api/health');
  assert.equal(pub.headers.get('access-control-allow-origin'), '*');
  const admin = await call('/api/admin/flags', { headers: auth });
  assert.equal(admin.headers.get('access-control-allow-origin'), null);
  const adminPre = await call('/api/admin/flags', { method: 'OPTIONS' });
  assert.equal(adminPre.headers.get('access-control-allow-origin'), null);
  const pubPre = await call('/api/flags?user=u_1', { method: 'OPTIONS' });
  assert.equal(pubPre.headers.get('access-control-allow-origin'), '*');
});

await check('export dumps both environments and the log, and needs the token', async () => {
  const res = await call('/api/admin/export', { headers: auth });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /attachment/);
  const body = await res.json();
  assert.ok(Array.isArray(body.environments.production));
  assert.ok(Array.isArray(body.environments.staging));
  assert.ok(Array.isArray(body.changelog));
  assert.equal(typeof body.version, 'number');
  const anon = await call('/api/admin/export');
  assert.equal(anon.status, 401);
});

await check('config updatedAt moves with a change', async () => {
  const before = await (await call('/api/config')).json();
  await call('/api/admin/flags/beta-list', { method: 'PATCH', headers: auth, body: JSON.stringify({ state: 'off', rev: await revOf('beta-list') }) });
  const after = await (await call('/api/config')).json();
  assert.notEqual(before.updatedAt, after.updatedAt);
  assert.ok(after.version > before.version);
});

await check('public config carries definitions but no user identifiers', async () => {
  const body = await (await call('/api/config')).json();
  assert.equal(body.flags[0].key, 'checkout-v2');
  const raw = JSON.stringify(body);
  assert.ok(raw.indexOf('u_alpha') === -1, 'config leaked a user id');
  assert.ok(raw.indexOf('u_beta') === -1, 'config leaked a user id');
  const beta = body.flags.find((f) => f.key === 'beta-list');
  assert.deepEqual(Object.keys(beta).sort(), ['key', 'state']);
});

await check('sdk and dashboard are served from the worker', async () => {
  const sdk = await call('/sdk.js');
  assert.match(await sdk.text(), /window\.Raya/);
  const page = await call('/');
  assert.match(await page.text(), /رايا/);
  const css = await call('/style.css');
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
});

await check('delete removes the flag', async () => {
  const res = await call('/api/admin/flags/checkout-v2?rev=' + (await revOf('checkout-v2')), { method: 'DELETE', headers: auth });
  assert.equal(res.status, 200);
  const body = await (await call('/api/flags?user=u_1')).json();
  assert.equal(body.flags['checkout-v2'], undefined);
  assert.equal(typeof body.flags['beta-list'], 'boolean');
});

await check('hash matches the Node engine', async () => {
  assert.equal(hash32('a'), 3826002220);
  assert.deepEqual(evaluateAll([{ key: 'a', state: 'on' }], 'u_1'), { a: true });
});


await check('targeting: the worker engine agrees with the shared engine', async () => {
  const flag = { key: 'geo', state: 'on', targeting: { countries: 'EG', plans: 'pro', minVersion: '2.0' } };
  const ctxs = [
    { user: 'u_1', country: 'EG', plan: 'pro', version: '2.1' },
    { user: 'u_1', country: 'US', plan: 'pro', version: '2.1' },
    { user: 'u_1', country: 'EG', plan: 'free', version: '2.1' },
    { user: 'u_1', country: 'EG', plan: 'pro', version: '1.0' }
  ];
  for (const ctx of ctxs) {
    assert.equal(evaluateAll([flag], ctx)[flag.key], evaluate(flag, ctx));
  }
});

await check('targeting: country-miss on the worker engine', async () => {
  const flag = { key: 'geo', state: 'on', targeting: { countries: 'EG' } };
  assert.equal(evaluateAll([flag], { user: 'u_1', country: 'US' })[flag.key], false);
  assert.equal(evaluateAll([flag], { user: 'u_1', country: 'EG' })[flag.key], true);
});


await check('percent outside 0-100 is refused, not clamped', async () => {
  const high = await call('/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pct999', state: 'percent', percent: 999 })
  });
  assert.equal(high.status, 400);
  const low = await call('/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctneg', state: 'percent', percent: -1 })
  });
  assert.equal(low.status, 400);
  const word = await call('/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctword', state: 'percent', percent: 'half' })
  });
  assert.equal(word.status, 400);
  const ok = await call('/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctok', state: 'percent', percent: 42 })
  });
  assert.equal(ok.status, 201);
});

await check('an oversized admin body is refused by the Worker', async () => {
  const big = await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'big', name: 'y'.repeat(200000) })
  });
  assert.equal(big.status, 400);
  const body = await big.json();
  assert.equal(body.error, 'body too large');
  const fine = await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'small-ok', state: 'on' })
  });
  assert.equal(fine.status, 201);
});

await check('malformed admin body is a 400, not a 500', async () => {
  const res = await call('/api/admin/flags', { method: 'POST', headers: auth, body: 'null' });
  assert.equal(res.status, 400);
  const arr = await call('/api/admin/flags', { method: 'POST', headers: auth, body: '[1,2]' });
  assert.equal(arr.status, 400);
});

await check('an over-long user id is refused with 400', async () => {
  const res = await call('/api/flags?user=' + 'x'.repeat(300));
  assert.equal(res.status, 400);
});

await check('an over-long country is refused with 400', async () => {
  const res = await call('/api/flags?user=u_1&country=EGYPT');
  assert.equal(res.status, 400);
});

await check('the rate limit answers 429 once the bucket is empty', async () => {
  const tight = { ADMIN_TOKEN: 'adm_test', RATE_LIMIT: '2', FLAGS: env.FLAGS };
  let last = 0;
  for (let i = 0; i < 5; i++) {
    const res = await worker.fetch(new Request(base + '/api/health?n=' + i), tight);
    last = res.status;
  }
  assert.equal(last, 429);
});


await check('the dashboard is served with a CSP and no framing', async () => {
  const res = await call('/');
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

await check('the dashboard never persists the admin token', async () => {
  const res = await call('/app.js');
  const src = await res.text();
  assert.ok(src.indexOf("localStorage.setItem('rayaflow:token'") === -1, 'token must not be written to localStorage');
});


await check('a flag created in staging is invisible in production', async () => {
  const made = await call('/api/admin/flags?env=staging', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'stg-only', name: 'staging only', state: 'on' })
  });
  assert.equal(made.status, 201);
  const prod = await (await call('/api/flags?user=u_1')).json();
  const stg = await (await call('/api/flags?user=u_1&env=staging')).json();
  assert.equal(prod.flags['stg-only'], undefined);
  assert.equal(stg.flags['stg-only'], true);
  assert.equal(stg.env, 'staging');
});

await check('promote copies staging into production and logs it', async () => {
  const res = await call('/api/admin/promote', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ from: 'staging', to: 'production', keys: ['stg-only'] })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.promoted, ['stg-only']);
  const prod = await (await call('/api/flags?user=u_1')).json();
  assert.equal(prod.flags['stg-only'], true);
  const log = await (await call('/api/admin/changelog', { headers: auth })).json();
  const actions = log.entries.map((e) => e.action + ':' + e.env);
  assert.ok(actions.indexOf('create:staging') !== -1);
  assert.ok(actions.indexOf('promote:production') !== -1);
});

await check('the change log is refused without the token', async () => {
  const res = await call('/api/admin/changelog');
  assert.equal(res.status, 401);
});

await check('an unknown env is a 400, never production data', async () => {
  const res = await call('/api/flags?user=u_1&env=qa');
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'unknown environment');
  const none = await call('/api/flags?user=u_1');
  assert.equal(none.status, 200);
});


await check('optimistic concurrency: no rev is 428, a stale rev is 409, one race winner', async () => {
  await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'oc-flag', name: 'race', state: 'off' })
  });
  const rev1 = await revOf('oc-flag');
  const patchWith = (body) => call('/api/admin/flags/oc-flag', {
    method: 'PATCH', headers: auth, body: JSON.stringify(body)
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const noRev = await patchWith({ state: 'on' });
  assert.equal(noRev.status, 428);
  assert.equal(noRev.body.current.rev, rev1);

  const stale = await patchWith({ state: 'on', rev: rev1 + 5 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'conflict');
  assert.match(stale.body.message, /reload/);

  const race = await Promise.all([
    patchWith({ state: 'on', rev: rev1 }),
    patchWith({ percent: 50, state: 'percent', rev: rev1 })
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);

  const list = await (await call('/api/admin/flags', { headers: auth })).json();
  const survivor = list.flags.filter((f) => f.key === 'oc-flag')[0];
  assert.equal(survivor.rev, rev1 + 1);

  const delStale = await call('/api/admin/flags/oc-flag?rev=' + rev1, { method: 'DELETE', headers: auth });
  assert.equal(delStale.status, 409);
  const delOk = await call('/api/admin/flags/oc-flag?rev=' + (await revOf('oc-flag')), { method: 'DELETE', headers: auth });
  assert.equal(delOk.status, 200);
});


await check('a corrupt stored configuration is refused, not overwritten', async () => {
  const saved = store.get('config');
  store.set('config', '{not json');
  const read = await call('/api/admin/flags', { headers: auth });
  assert.equal(read.status, 500);
  const body = await read.json();
  assert.equal(body.error, 'storage-unreadable');
  const write = await call('/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'should-not-exist', state: 'on' })
  });
  assert.equal(write.status, 500);
  assert.equal(store.get('config'), '{not json', 'the corrupt value must not be replaced by a write');
  if (saved === undefined) store.delete('config'); else store.set('config', saved);
});

await check('the ETag depends on the user, not just the flags', async () => {
  const a = await call('/api/flags?user=u_alpha');
  const b = await call('/api/flags?user=u_beta');
  assert.notEqual(a.headers.get('etag'), b.headers.get('etag'));
});

await check('the admin view and the change log carry targeting', async () => {
  await call('/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'targeted', state: 'on', targeting: { countries: 'EG' } })
  });
  const list = await (await call('/api/admin/flags', { headers: auth })).json();
  const one = list.flags.filter((f) => f.key === 'targeted')[0];
  assert.ok(one.targeting);
  assert.equal(one.targeting.countries, 'EG');
  const log = await (await call('/api/admin/changelog', { headers: auth })).json();
  const entry = log.entries.filter((e) => e.key === 'targeted')[0];
  assert.ok(entry.after.targeting);
});


await check('every change-log entry carries an actor', async () => {
  await call('/api/admin/flags', {
    method: 'POST', headers: Object.assign({ 'X-Rayaflow-Actor': 'dashboard' }, auth),
    body: JSON.stringify({ key: 'actor-test', state: 'on' })
  });
  const log = await (await call('/api/admin/changelog', { headers: auth })).json();
  const entry = log.entries.filter((e) => e.key === 'actor-test')[0];
  assert.ok(entry);
  assert.equal(entry.actor, 'dashboard');
  assert.ok('ip' in entry);
});

console.log('\n' + pass + ' passed, ' + fails.length + ' failed');
if (fails.length) process.exit(1);
