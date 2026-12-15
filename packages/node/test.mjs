import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { init } from './index.js';

function server(handler) {
  return new Promise(function (resolve) {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', function () {
      resolve({ srv, host: 'http://127.0.0.1:' + srv.address().port });
    });
  });
}

test('live: reads the map for the user', async () => {
  const { srv, host } = await server(function (req, res) {
    assert.match(req.url, /^\/api\/flags\?user=u_1$/);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ user: 'u_1', flags: { a: true, b: false } }));
  });
  const rf = init({ host, user: 'u_1' });
  await rf.ready();
  assert.equal(rf.status(), 'live');
  assert.equal(rf.isOn('a'), true);
  assert.equal(rf.isOn('b'), false);
  assert.deepEqual(rf.all(), { a: true, b: false });
  srv.close();
});

test('unknown flag falls back to the default you pass', async () => {
  const { srv, host } = await server(function (req, res) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ flags: { a: true } }));
  });
  const rf = init({ host, user: 'u_1' });
  await rf.ready();
  assert.equal(rf.isOn('missing'), false);
  assert.equal(rf.isOn('missing', true), true);
  srv.close();
});

test('server down and nothing cached: every flag is false', async () => {
  const rf = init({ host: 'http://127.0.0.1:9', user: 'u_1', timeoutMs: 300 });
  await rf.ready();
  assert.equal(rf.status(), 'offline-empty');
  assert.equal(rf.isOn('a'), false);
  assert.deepEqual(rf.all(), {});
});

test('a later failure keeps the last known map', async () => {
  let down = false;
  const { srv, host } = await server(function (req, res) {
    if (down) { res.writeHead(500); return res.end('boom'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ flags: { a: true } }));
  });
  const rf = init({ host, user: 'u_1', cacheTtlMs: 0 });
  await rf.ready();
  assert.equal(rf.isOn('a'), true);
  down = true;
  rf.reset();
  await rf.ready();
  assert.equal(rf.status(), 'offline');
  assert.equal(rf.isOn('a'), true);
  srv.close();
});

test('within the cache window it does not call the server again', async () => {
  let calls = 0;
  const { srv, host } = await server(function (req, res) {
    calls++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ flags: { a: true } }));
  });
  const rf = init({ host, user: 'u_1', cacheTtlMs: 60000 });
  await rf.ready();
  rf.reset();
  await rf.ready();
  assert.equal(rf.status(), 'cached');
  assert.equal(calls, 1);
  srv.close();
});

test('a slow server hits the timeout instead of hanging', async () => {
  const { srv, host } = await server(function () { /* never answers */ });
  const rf = init({ host, user: 'u_1', timeoutMs: 150 });
  const started = Date.now();
  await rf.ready();
  assert.ok(Date.now() - started < 1500);
  assert.equal(rf.status(), 'offline-empty');
  srv.close();
});

test('missing host or user is refused loudly', () => {
  assert.throws(() => init({ user: 'u_1' }), /host is required/);
  assert.throws(() => init({ host: 'http://x' }), /user is required/);
});
