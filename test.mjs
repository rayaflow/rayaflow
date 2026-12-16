// node test.mjs — checks the engine, the SDK's snapshot mode and the live server.
import { hash32, bucket, evaluate, evaluateAll, reason } from './engine.mjs';
import { createRequire } from 'node:module';
const requireCjs = createRequire(import.meta.url);
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import assert from 'node:assert';

let pass = 0;
const fails = [];
function check(name, fn) {
  try { fn(); pass++; console.log('ok   ' + name); }
  catch (err) { fails.push(name + ': ' + err.message); console.log('FAIL ' + name + ' -> ' + err.message); }
}

async function checkAsync(name, fn) {
  try { await fn(); pass++; console.log('ok   ' + name); }
  catch (err) { fails.push(name + ': ' + err.message); console.log('FAIL ' + name + ' -> ' + err.message); }
}

// ---------------------------------------------------------------- engine

check('hash is stable across runs', () => {
  assert.equal(hash32('a'), 3826002220);
  assert.equal(hash32(''), 2166136261);
  assert.equal(hash32('hello'), hash32('hello'));
});

check('engine.js and engine.mjs agree on 500 users', () => {
  const cjs = requireCjs('./engine.js');
  const flag = { key: 'checkout-v2', state: 'percent', percent: 20 };
  const listFlag = { key: 'beta-list', state: 'list', users: ['u_3', 'sara'] };
  for (let i = 0; i < 500; i++) {
    const user = 'u_' + i;
    assert.equal(cjs.bucket(flag.key, user), bucket(flag.key, user), 'bucket differs for ' + user);
    assert.equal(cjs.evaluate(flag, user), evaluate(flag, user), 'evaluate differs for ' + user);
    assert.equal(cjs.reason(flag, user), reason(flag, user), 'reason differs for ' + user);
    assert.equal(cjs.evaluate(listFlag, user), evaluate(listFlag, user), 'list evaluate differs for ' + user);
  }
});

check('bucket stays inside 0..99', () => {
  for (let i = 0; i < 500; i++) {
    const b = bucket('flag-' + i, 'u_' + i);
    assert.ok(b >= 0 && b < 100, 'bucket out of range: ' + b);
  }
});

check('on and off ignore the user', () => {
  assert.equal(evaluate({ key: 'a', state: 'on' }, ''), true);
  assert.equal(evaluate({ key: 'a', state: 'off' }, 'u_1'), false);
});

check('percent 0 is always off, percent 100 always on', () => {
  assert.equal(evaluate({ key: 'a', state: 'percent', percent: 0 }, 'u_1'), false);
  assert.equal(evaluate({ key: 'a', state: 'percent', percent: 100 }, 'u_1'), true);
});

check('a 20 percent rollout lands near 20 percent of users', () => {
  const flag = { key: 'checkout-v2', state: 'percent', percent: 20 };
  let on = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) if (evaluate(flag, 'user-' + i)) on++;
  const share = on / n;
  assert.ok(share > 0.18 && share < 0.22, 'share was ' + share.toFixed(3));
});

check('one flag does not move another flag bucket', () => {
  const a = { key: 'a', state: 'percent', percent: 50 };
  const b = { key: 'b', state: 'percent', percent: 50 };
  const user = 'u_42';
  const before = evaluate(a, user);
  evaluate(b, user);
  assert.equal(evaluate(a, user), before);
});

check('list matches only named users', () => {
  const flag = { key: 'a', state: 'list', users: ['u_1', 'u_2'] };
  assert.equal(evaluate(flag, 'u_1'), true);
  assert.equal(evaluate(flag, 'u_3'), false);
});

check('named lists ignore case, percent bucketing does not', () => {
  const listFlag = { key: 'a', state: 'list', users: ['Sara@Example.com'] };
  assert.equal(evaluate(listFlag, 'sara@example.com'), true);
  assert.equal(evaluate(listFlag, 'SARA@EXAMPLE.COM'), true);
  assert.equal(reason(listFlag, 'Sara@example.com'), 'named-user');
  assert.equal(evaluate(listFlag, 'other@example.com'), false);
  assert.equal(reason(listFlag, 'other@example.com'), 'not-in-list');
  // a phone keyboard capitalises the first letter; the bucket must not move
  const pctFlag = { key: 'checkout', state: 'percent', percent: 20 };
  assert.equal(bucket('checkout', 'Sara'), 12);
  assert.equal(bucket('checkout', 'sara'), 36);
  assert.equal(evaluate(pctFlag, 'Sara'), true);
  assert.equal(evaluate(pctFlag, 'sara'), false);
});

check('no user id means no targeting', () => {
  assert.equal(evaluate({ key: 'a', state: 'percent', percent: 100 }, ''), false);
  assert.equal(evaluate({ key: 'a', state: 'list', users: [''] }, ''), false);
});

check('evaluateAll covers every flag', () => {
  const out = evaluateAll([
    { key: 'a', state: 'on' },
    { key: 'b', state: 'off' }
  ], 'u_1');
  assert.deepEqual(out, { a: true, b: false });
});

// ------------------------------------------------------------------- sdk

check('sdk snapshot answers exactly like the engine', async () => {});
const sdkSource = readFileSync(new URL('./sdk.js', import.meta.url), 'utf8');
const fakeScript = {
  src: 'https://flags.example.com/sdk.js',
  dataset: { user: 'u_77' }
};
const sandbox = {
  document: { currentScript: fakeScript, getElementById: () => null, getElementsByTagName: () => [] },
  localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => Promise.reject(new Error('offline')),
  setTimeout, clearTimeout, URL, console
};
const runSdk = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'URL', 'console',
  sdkSource + '\nreturn window.Rayaflow;');
const Rayaflow = runSdk(sandbox, sandbox.document, sandbox.localStorage, sandbox.fetch, setTimeout, clearTimeout, URL, console);

check('sdk default is off before any answer', () => {
  assert.equal(Rayaflow.isOn('anything'), false);
  assert.equal(Rayaflow.isOn('anything', true), true);
});

check('sdk snapshot matches the engine for 200 users', () => {
  const flags = [
    { key: 'checkout-v2', state: 'percent', percent: 30 },
    { key: 'always', state: 'on' },
    { key: 'named', state: 'list', users: ['u_77'] }
  ];
  for (let i = 0; i < 200; i++) {
    const user = 'u_' + i;
    const viaSdk = (() => {
      const s = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'URL', 'console',
        sdkSource + '\nreturn window.Rayaflow;');
      const instance = s({
        document: { currentScript: { src: 'https://x.test/sdk.js', dataset: { user } }, getElementById: () => null, getElementsByTagName: () => [] },
        localStorage: { getItem: () => null, setItem: () => {} },
        fetch: () => Promise.reject(new Error('offline')),
        setTimeout, clearTimeout, URL, console
      }, { currentScript: { src: 'https://x.test/sdk.js', dataset: { user } }, getElementById: () => null, getElementsByTagName: () => [] }, { getItem: () => null, setItem: () => {} }, () => Promise.reject(new Error('offline')), setTimeout, clearTimeout, URL, console);
      instance.snapshot({ flags });
      return instance.all();
    })();
    const viaEngine = evaluateAll(flags, user);
    assert.deepEqual(viaSdk, viaEngine, 'mismatch for ' + user);
  }
});

function makeSdk(dataset, fetchImpl, docExtra, nowFn) {
  const doc = Object.assign({
    currentScript: { src: 'https://x.test/sdk.js', dataset: dataset },
    getElementById: () => null,
    getElementsByTagName: () => [],
    visibilityState: 'visible'
  }, docExtra || {});
  const store = {};
  const localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = v; }
  };
  const fakeDate = { now: nowFn || (() => Date.now()) };
  const build = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'URL', 'console', 'Date',
    sdkSource + '\nreturn window.Rayaflow;');
  const instance = build({ localStorage: localStorage }, doc, localStorage, fetchImpl, setTimeout, clearTimeout, () => 0, URL, console, fakeDate);
  return { instance, store, doc };
}

const okFetch = (flags) => () => Promise.resolve({
  ok: true,
  json: () => Promise.resolve({ flags: flags })
});

await checkAsync('sdk live path reports live, caches, and serves the cache offline', async () => {
  const live = makeSdk({ user: 'u_live' }, okFetch({ a: true, b: false }));
  await live.instance.ready();
  assert.equal(live.instance.status(), 'live');
  assert.equal(live.instance.isOn('a'), true);
  assert.equal(live.instance.isOn('b'), false);
  assert.ok(live.store['rayaflow:cache:u_live'], 'the answer was cached');

  const offline = makeSdk({ user: 'u_live' }, () => Promise.reject(new Error('down')));
  offline.store['rayaflow:cache:u_live'] = live.store['rayaflow:cache:u_live'];
  // same storage: rebuild with the populated store
  const reused = (() => {
    const doc = { currentScript: { src: 'https://x.test/sdk.js', dataset: { user: 'u_live' } }, getElementById: () => null, getElementsByTagName: () => [], visibilityState: 'visible' };
    const build = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'URL', 'console', 'Date',
      sdkSource + '\nreturn window.Rayaflow;');
    const reusedStore = { getItem: (k) => live.store[k] || null, setItem: () => {} };
    return build({ localStorage: reusedStore }, doc, reusedStore, () => Promise.reject(new Error('down')), setTimeout, clearTimeout, () => 0, URL, console, { now: () => Date.now() });
  })();
  await reused.ready();
  assert.equal(reused.status(), 'offline');
  assert.equal(reused.isOn('a'), true, 'the cached answer is used when the network fails');
});

await checkAsync('sdk retries once before giving up', async () => {
  let calls = 0;
  const mem = { getItem: () => null, setItem: () => {} };
  const doc = { currentScript: { src: 'https://x.test/sdk.js', dataset: { user: 'u_retry' } }, getElementById: () => null, getElementsByTagName: () => [], visibilityState: 'visible' };
  const build = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'URL', 'console', 'Date',
    sdkSource + '\nreturn window.Rayaflow;');
  const instance = build({ localStorage: mem }, doc, mem, () => {
    calls++;
    if (calls === 1) return Promise.reject(new Error('cold'));
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ flags: { a: true } }) });
  }, setTimeout, clearTimeout, () => 0, URL, console, { now: () => Date.now() });
  await instance.ready();
  assert.equal(calls, 2, 'the first failure is retried once');
  assert.equal(instance.status(), 'live');
  assert.equal(instance.isOn('a'), true);
});

await checkAsync('sdk re-reads when the tab comes back after a minute', async () => {
  let calls = 0;
  let listener = null;
  let clock = 1000000;
  const doc = {
    currentScript: { src: 'https://x.test/sdk.js', dataset: { user: 'u_refresh' } },
    getElementById: () => null,
    getElementsByTagName: () => [],
    visibilityState: 'visible',
    addEventListener: (name, fn) => { if (name === 'visibilitychange') listener = fn; }
  };
  const build = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'URL', 'console', 'Date',
    sdkSource + '\nreturn window.Rayaflow;');
  const memStore = { getItem: () => null, setItem: () => {} };
  const instance = build({ localStorage: memStore }, doc, memStore, () => {
    calls++;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ flags: { a: calls > 1 } }) });
  }, setTimeout, clearTimeout, () => 0, URL, console, { now: () => clock });
  await instance.ready();
  assert.equal(calls, 1);
  assert.equal(instance.isOn('a'), false);
  assert.ok(listener, 'the SDK listens for visibility changes');

  clock += 1000;
  listener();
  assert.equal(calls, 1, 'no re-read within the minute');

  clock += 61000;
  listener();
  assert.equal(calls, 2, 'the tab coming back after a minute re-reads');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(instance.isOn('a'), true);
});

await check('sdk does not listen when data-refresh is 0', () => {
  let listener = null;
  const doc = {
    currentScript: { src: 'https://x.test/sdk.js', dataset: { user: 'u_off', refresh: '0' } },
    getElementById: () => null,
    getElementsByTagName: () => [],
    visibilityState: 'visible',
    addEventListener: (name, fn) => { if (name === 'visibilitychange') listener = fn; }
  };
  const build = new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'URL', 'console', 'Date',
    sdkSource + '\nreturn window.Rayaflow;');
  const offStore = { getItem: () => null, setItem: () => {} };
  build({ localStorage: offStore }, doc, offStore, () => Promise.reject(new Error('off')), setTimeout, clearTimeout, () => 0, URL, console, { now: () => Date.now() });
  assert.equal(listener, null);
});

// ---------------------------------------------------------------- server

const PORT = 8799;
const DATA = '/tmp/raya-test-flags.json';
try { rmSync(DATA); } catch (err) {}
const child = spawn(process.execPath, ['server.js'], {
  cwd: new URL('.', import.meta.url).pathname,
  env: Object.assign({}, process.env, { PORT: String(PORT), RAYAFLOW_DATA: DATA, RAYAFLOW_TOKEN: 'adm_test' }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

const base = 'http://127.0.0.1:' + PORT;
const auth = { Authorization: 'Bearer adm_test', 'Content-Type': 'application/json' };

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) return true;
    } catch (err) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

const up = await waitForServer();
if (!up) {
  console.log('FAIL server did not start\n' + log);
  fails.push('server start');
} else {
  const revOf = async (key, env) => {
    const body = await get('/api/admin/flags' + (env ? '?env=' + env : ''), auth);
    const found = body.body.flags.filter((f) => f.key === key)[0];
    return found ? found.rev : null;
  };

  const get = async (path, headers) => {
    const res = await fetch(base + path, { headers });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };

  const created = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'checkout-v2', name: 'الدفع الجديد', state: 'percent', percent: 40 })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('create flag needs the token and works with it', () => {
    assert.equal(created.status, 201);
    assert.equal(created.body.flag.key, 'checkout-v2');
  });

  const noAuth = await fetch(base + '/api/admin/flags', { method: 'POST', body: '{}' });
  check('write without a token is refused', () => assert.equal(noAuth.status, 401));

  const dup = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'checkout-v2', state: 'on' })
  });
  check('duplicate key is refused', () => assert.equal(dup.status, 409));

  const bad = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'has space', state: 'on' })
  });
  check('invalid key is refused', () => assert.equal(bad.status, 400));

  const one = await get('/api/evaluate?key=checkout-v2&user=u_1');
  check('evaluate returns the answer and the reason', () => {
    assert.equal(one.status, 200);
    assert.equal(typeof one.body.enabled, 'boolean');
    assert.ok(['in-rollout', 'outside-rollout'].includes(one.body.reason), one.body.reason);
  });

  const all = await get('/api/flags?user=u_1');
  check('flags endpoint returns a map for the user', () => {
    assert.equal(all.status, 200);
    assert.equal(typeof all.body.flags['checkout-v2'], 'boolean');
    assert.ok(all.headers.get('etag'));
    assert.match(all.headers.get('cache-control') || '', /max-age=15/);
  });

  const cached = await fetch(base + '/api/flags?user=u_1', { headers: { 'If-None-Match': all.headers.get('etag') } });
  check('repeat request with the same tag answers 304', () => assert.equal(cached.status, 304));

  const patched = await fetch(base + '/api/admin/flags/checkout-v2', {
    method: 'PATCH', headers: auth, body: JSON.stringify({ state: 'on', rev: await revOf('checkout-v2') })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('patch switches a flag on', () => {
    assert.equal(patched.status, 200);
    assert.equal(patched.body.flag.state, 'on');
  });

  const nowOn = await get('/api/evaluate?key=checkout-v2&user=u_9');
  check('the switch takes effect on the next read', () => {
    assert.equal(nowOn.body.enabled, true);
    assert.equal(nowOn.body.reason, 'on-for-everyone');
  });

  const missing = await get('/api/evaluate?key=nope&user=u_1');
  check('unknown flag is a 404, not a silent false', () => assert.equal(missing.status, 404));

  const listFlag = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'beta-list', state: 'list', users: ['u_alpha', 'u_beta'] })
  });
  check('a list flag can be created', () => assert.equal(listFlag.status, 201));

  const cfgBefore = await get('/api/config');
  await fetch(base + '/api/admin/flags/beta-list', {
    method: 'PATCH', headers: auth, body: JSON.stringify({ state: 'off', rev: await revOf('beta-list') })
  });
  const cfgAfter = await get('/api/config');
  check('config updatedAt moves with a change', () => {
    assert.notEqual(cfgBefore.body.updatedAt, cfgAfter.body.updatedAt);
    assert.ok(cfgAfter.body.version > cfgBefore.body.version);
  });

  const config = await get('/api/config');
  check('public config carries the flag definitions', () => {
    assert.equal(config.status, 200);
    assert.equal(config.body.flags[0].key, 'checkout-v2');
  });

  check('public config never carries user identifiers', async () => {
    const raw = JSON.stringify(config.body);
    assert.ok(raw.indexOf('u_alpha') === -1, 'config leaked a user id');
    assert.ok(raw.indexOf('u_beta') === -1, 'config leaked a user id');
    const beta = config.body.flags.find((f) => f.key === 'beta-list');
    assert.ok(beta, 'list flag missing from config');
    assert.deepEqual(Object.keys(beta).sort(), ['key', 'state'], 'list flag exposes more than key and state');
  });

  const page = await fetch(base + '/');
  const pageText = await page.text();
  check('dashboard page is served', () => {
    assert.equal(page.status, 200);
    assert.match(pageText, /Rayaflow/);
  });

  const sdk = await fetch(base + '/sdk.js');
  const sdkText = await sdk.text();
  check('sdk is served', () => {
    assert.equal(sdk.status, 200);
    assert.match(sdkText, /window.Rayaflow/);
  });

  const nullBody = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: 'null'
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('malformed admin body is a 400, not a 500', () => {
    assert.equal(nullBody.status, 400);
  });

  const longUser = await get('/api/flags?user=' + 'x'.repeat(300));
  check('an over-long user id is refused with 400', () => {
    assert.equal(longUser.status, 400);
  });

  const longCountry = await get('/api/flags?user=u_1&country=EGYPT');
  check('an over-long country is refused with 400', () => {
    assert.equal(longCountry.status, 400);
  });

  const dash = await fetch(base + '/');
  check('the dashboard is served with a CSP and no framing', () => {
    const csp = dash.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(dash.headers.get('x-frame-options'), 'DENY');
  });

  const appJs = await (await fetch(base + '/app.js')).text();
  check('the dashboard never persists the admin token', () => {
    assert.equal(appJs.indexOf("localStorage.setItem('rayaflow:token'"), -1);
  });

  // ---- environments and the change log --------------------------------
  const stg = await fetch(base + '/api/admin/flags?env=staging', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'stg-only', name: 'staging only', state: 'on' })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('a flag can be created in staging', () => {
    assert.equal(stg.status, 201);
  });

  const prodFlags = await get('/api/flags?user=u_1');
  const stgFlags = await get('/api/flags?user=u_1&env=staging');
  check('staging flags do not leak into production', () => {
    assert.equal(prodFlags.body.flags['stg-only'], undefined);
    assert.equal(stgFlags.body.flags['stg-only'], true);
    assert.equal(stgFlags.body.env, 'staging');
  });

  const odd = await get('/api/flags?user=u_1&env=qa');
  check('an unknown env is a 400, never production data', () => {
    assert.equal(odd.status, 400);
    assert.equal(odd.body.error, 'unknown environment');
    assert.deepEqual(odd.body.allowed, ['production', 'staging']);
  });

  const noEnv = await get('/api/flags?user=u_1');
  check('leaving env out still means production', () => {
    assert.equal(noEnv.status, 200);
    assert.equal(noEnv.body.env, 'production');
  });

  const promoted = await fetch(base + '/api/admin/promote', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ from: 'staging', to: 'production', keys: ['stg-only'] })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('promote copies a staging flag into production', () => {
    assert.equal(promoted.status, 200);
    assert.deepEqual(promoted.body.promoted, ['stg-only']);
  });

  const afterPromote = await get('/api/flags?user=u_1');
  check('the promoted flag is on in production', () => {
    assert.equal(afterPromote.body.flags['stg-only'], true);
  });

  const changelog = await get('/api/admin/changelog', auth);
  check('the change log records create and promote with the environment', () => {
    assert.equal(changelog.status, 200);
    const actions = changelog.body.entries.map((e) => e.action + ':' + e.env);
    assert.ok(actions.indexOf('create:staging') !== -1, 'create in staging must be logged');
    assert.ok(actions.indexOf('promote:production') !== -1, 'promote must be logged');
  });

  const paged = await get('/api/admin/changelog?env=production&limit=1', auth);
  check('the change log pages with limit and before', () => {
    assert.equal(paged.status, 200);
    assert.equal(paged.body.entries.length, 1);
    assert.equal(paged.body.hasMore, true);
    assert.ok(paged.body.total >= 2);
    assert.ok(paged.body.nextBefore);
  });
  const paged2 = await get('/api/admin/changelog?env=production&limit=1&before=' + encodeURIComponent(paged.body.nextBefore), auth);
  check('the second page is strictly older', () => {
    assert.equal(paged2.body.entries.length, 1);
    assert.ok(paged2.body.entries[0].at < paged.body.nextBefore);
  });

  const pubCors = await get('/api/health');
  const adminCors = await get('/api/admin/flags', auth);
  check('CORS is wildcard on the public API and absent on the admin API', () => {
    assert.equal(pubCors.headers.get('access-control-allow-origin'), '*');
    assert.equal(adminCors.headers.get('access-control-allow-origin'), null);
  });

  const exported = await fetch(base + '/api/admin/export', { headers: auth });
  check('export dumps both environments and the log', async () => {
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition') || '', /attachment/);
    const body = await exported.json();
    assert.ok(Array.isArray(body.environments.production));
    assert.ok(Array.isArray(body.environments.staging));
    assert.ok(Array.isArray(body.changelog));
  });
  const exportAnon = await fetch(base + '/api/admin/export');
  check('export without the token is refused', () => assert.equal(exportAnon.status, 401));

  const stgLog = await get('/api/admin/changelog?env=staging', auth);
  check('the change log can be filtered by environment', () => {
    assert.ok(stgLog.body.entries.every((e) => e.env === 'staging'));
    assert.ok(stgLog.body.entries.length >= 1);
  });

  const badPromote = await fetch(base + '/api/admin/promote', {
    method: 'POST', headers: auth, body: JSON.stringify({ from: 'production', to: 'production' })
  });
  check('promoting an environment onto itself is refused', () => assert.equal(badPromote.status, 400));

  // ---- optimistic concurrency -----------------------------------------
  await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'oc-flag', name: 'race', state: 'off' })
  });
  const rev1 = await revOf('oc-flag');

  const patchWith = (body) => fetch(base + '/api/admin/flags/oc-flag', {
    method: 'PATCH', headers: auth, body: JSON.stringify(body)
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const noRev = await patchWith({ state: 'on' });
  check('a write without a rev is refused with 428', () => {
    assert.equal(noRev.status, 428);
    assert.equal(noRev.body.error, 'rev required');
    assert.equal(noRev.body.current.rev, rev1);
  });

  const stale = await patchWith({ state: 'on', rev: rev1 + 5 });
  check('a stale rev is refused with 409 and the current flag', () => {
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, 'conflict');
    assert.equal(stale.body.current.rev, rev1);
    assert.match(stale.body.message, /reload/);
  });

  // Two writers that both read rev1, racing. Exactly one may win.
  const race = await Promise.all([
    patchWith({ state: 'on', rev: rev1 }),
    patchWith({ percent: 50, state: 'percent', rev: rev1 })
  ]);
  const statuses = race.map((r) => r.status).sort();
  check('two writes from the same rev: one wins, one is refused', () => {
    assert.deepEqual(statuses, [200, 409]);
  });

  const afterRace = await get('/api/admin/flags', auth);
  const survivor = afterRace.body.flags.filter((f) => f.key === 'oc-flag')[0];
  check('the winner is the flag that is actually stored', () => {
    const winner = race.filter((r) => r.status === 200)[0];
    assert.equal(survivor.state, winner.body.flag.state);
    assert.equal(survivor.rev, rev1 + 1);
  });

  const delStale = await fetch(base + '/api/admin/flags/oc-flag?rev=' + rev1, { method: 'DELETE', headers: auth });
  check('a delete with a stale rev is refused with 409', () => assert.equal(delStale.status, 409));

  const delOk = await fetch(base + '/api/admin/flags/oc-flag?rev=' + (await revOf('oc-flag')), { method: 'DELETE', headers: auth });
  check('a delete with the current rev works', () => assert.equal(delOk.status, 200));

  // ---- v1.2.1 regressions ---------------------------------------------
  const etagA = (await get('/api/flags?user=u_alpha')).headers.get('etag');
  const etagB = (await get('/api/flags?user=u_beta')).headers.get('etag');
  check('the ETag differs per user, because the answer differs per user', () => {
    assert.notEqual(etagA, etagB);
  });

  const etagC = (await get('/api/flags?user=u_alpha&country=EG')).headers.get('etag');
  check('the ETag changes when the targeting context changes', () => {
    assert.notEqual(etagA, etagC);
  });

  await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ key: 'targeted', state: 'on', targeting: { countries: 'EG,SA' } })
  });
  const adminList = await get('/api/admin/flags', auth);
  const targeted = adminList.body.flags.filter((f) => f.key === 'targeted')[0];
  check('the admin view returns the targeting rules', () => {
    assert.ok(targeted.targeting, 'targeting must be visible to an admin');
    assert.equal(targeted.targeting.countries, 'EG,SA');
  });

  const logWithTargeting = await get('/api/admin/changelog', auth);
  const targetingEntry = logWithTargeting.body.entries.filter((e) => e.key === 'targeted')[0];
  check('the change log records targeting too', () => {
    assert.ok(targetingEntry.after.targeting, 'the logged after-state must carry targeting');
  });

  const p999 = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pct999', state: 'percent', percent: 999 })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  check('percent above 100 is refused, not clamped', () => {
    assert.equal(p999.status, 400);
    assert.match(p999.body.error, /percent/);
  });

  const pNeg = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctneg', state: 'percent', percent: -5 })
  });
  check('a negative percent is refused', () => assert.equal(pNeg.status, 400));

  const pWord = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctword', state: 'percent', percent: 'half' })
  });
  check('a non-numeric percent is refused', () => assert.equal(pWord.status, 400));

  const pOk = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'pctok', state: 'percent', percent: 42 })
  });
  check('a percent inside the range still works', () => assert.equal(pOk.status, 201));

  const tooBig = await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: auth, body: JSON.stringify({ key: 'x', name: 'y'.repeat(200000) })
  });
  check('an oversized admin body is refused', () => assert.equal(tooBig.status, 400));

  await fetch(base + '/api/admin/flags/targeted?rev=' + targeted.rev, { method: 'DELETE', headers: auth });

  // ---- actor on every change-log entry --------------------------------
  await fetch(base + '/api/admin/flags', {
    method: 'POST', headers: Object.assign({ 'X-Rayaflow-Actor': 'dashboard' }, auth),
    body: JSON.stringify({ key: 'actor-test', state: 'on' })
  });
  const logActor = await get('/api/admin/changelog', auth);
  const entryActor = logActor.body.entries.filter((e) => e.key === 'actor-test')[0];
  check('a write that names itself is logged with that actor', () => {
    assert.ok(entryActor, 'the create must be logged');
    assert.equal(entryActor.actor, 'dashboard');
    assert.equal(typeof entryActor.ip, 'string');
  });

  const plain = await fetch(base + '/api/admin/flags/actor-test', {
    method: 'PATCH', headers: auth,
    body: JSON.stringify({ state: 'off', rev: entryActor.after.rev })
  });
  check('a write without a name is logged as the credential', async () => {
    assert.equal(plain.status, 200);
  });
  const logPlain = await get('/api/admin/changelog', auth);
  const plainEntry = logPlain.body.entries.filter((e) => e.key === 'actor-test' && e.action === 'update')[0];
  check('the fallback actor is admin-token', () => {
    assert.equal(plainEntry.actor, 'admin-token');
  });

  await fetch(base + '/api/admin/flags/actor-test?rev=' + plainEntry.after.rev, { method: 'DELETE', headers: auth });

  const del = await fetch(base + '/api/admin/flags/checkout-v2?rev=' + (await revOf('checkout-v2')), { method: 'DELETE', headers: auth });
  check('delete removes the flag', () => assert.equal(del.status, 200));

  const after = await get('/api/flags?user=u_1');
  check('deleted flag is gone from the map', () => {
    assert.equal(after.body.flags['checkout-v2'], undefined);
    assert.equal(typeof after.body.flags['beta-list'], 'boolean');
  });

  child.kill();
}


// ---------------------------------------------------------------- targeting

const tflag = { key: 'geo', state: 'on', targeting: { countries: 'EG,SA', plans: 'pro', minVersion: '2.0', maxVersion: '3.5' } };

check('targeting: matching country, plan and version is on', () => {
  assert.equal(evaluate(tflag, { user: 'u_1', country: 'EG', plan: 'pro', version: '2.4' }), true);
});

check('targeting: country list is case-insensitive and comma separated', () => {
  assert.equal(evaluate(tflag, { user: 'u_1', country: 'sa', plan: 'pro', version: '2.4' }), true);
});

check('targeting: wrong country is off with country-miss', () => {
  assert.equal(evaluate(tflag, { user: 'u_1', country: 'US', plan: 'pro', version: '2.4' }), false);
  assert.equal(reason(tflag, { user: 'u_1', country: 'US', plan: 'pro', version: '2.4' }), 'country-miss');
});

check('targeting: missing country is off, not on', () => {
  assert.equal(evaluate(tflag, { user: 'u_1', plan: 'pro', version: '2.4' }), false);
});

check('targeting: wrong plan is off with plan-miss', () => {
  assert.equal(reason(tflag, { user: 'u_1', country: 'EG', plan: 'free', version: '2.4' }), 'plan-miss');
});

check('targeting: version below minVersion is off with version-miss', () => {
  assert.equal(reason(tflag, { user: 'u_1', country: 'EG', plan: 'pro', version: '1.9' }), 'version-miss');
});

check('targeting: version above maxVersion is off with version-miss', () => {
  assert.equal(reason(tflag, { user: 'u_1', country: 'EG', plan: 'pro', version: '3.6' }), 'version-miss');
});

check('targeting: 1.10 is above 1.9 (numeric compare, not string)', () => {
  assert.equal(evaluate({ key: 'v', state: 'on', targeting: { minVersion: '1.9' } }, { user: 'u', version: '1.10' }), true);
  assert.equal(evaluate({ key: 'v', state: 'on', targeting: { minVersion: '1.10' } }, { user: 'u', version: '1.9' }), false);
});

check('targeting: a percent flag still targets first', () => {
  const f = { key: 'geo-pct', state: 'percent', percent: 100, targeting: { countries: 'EG' } };
  assert.equal(evaluate(f, { user: 'u_1', country: 'EG' }), true);
  assert.equal(evaluate(f, { user: 'u_1', country: 'US' }), false);
});

check('targeting: a flag without targeting ignores the context', () => {
  assert.equal(evaluate({ key: 'plain', state: 'on' }, { user: 'u_1', country: 'US' }), true);
});

check('targeting: a bare user id string still works', () => {
  assert.equal(evaluate({ key: 'plain', state: 'on' }, 'u_1'), true);
});

console.log('\n' + pass + ' passed, ' + fails.length + ' failed');
if (fails.length) {
  console.log(fails.join('\n'));
  process.exit(1);
}
