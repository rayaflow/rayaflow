// Rayaflow engine — the whole evaluation rule.
// Same code runs in the server and in the browser SDK, so a user lands in the
// same bucket wherever the answer is computed.

// FNV-1a, 32 bit.
function hash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// A user's bucket for one flag, 0 to 99. Adding a flag never moves
// anyone else's bucket for a different flag.
function bucket(key, userId) {
  return hash32(key + ':' + userId) % 100;
}

// Accepts a bare user id (older callers) or a context object.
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

// "1.2" < "1.10" < "2", missing parts count as zero.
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

// null when the context satisfies the flag's targeting, otherwise why not.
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

function evaluateAll(flags, context) {
  const out = {};
  const list = Array.isArray(flags) ? flags : [];
  for (let i = 0; i < list.length; i++) {
    out[list[i].key] = evaluate(list[i], context);
  }
  return out;
}

// Why the answer came out that way, for the dashboard.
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

module.exports = {
  hash32: hash32,
  bucket: bucket,
  compareVersion: compareVersion,
  contextOf: contextOf,
  inList: inList,
  targetingMiss: targetingMiss,
  evaluate: evaluate,
  evaluateAll: evaluateAll,
  reason: reason
};
