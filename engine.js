// Rayaflow engine — the whole evaluation rule, in about forty lines.
// Same code runs in the server, in the browser SDK and in the demo page,
// so a user lands in the same bucket wherever the answer is computed.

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

function evaluate(flag, userId) {
  if (!flag) return false;
  if (flag.state === 'on') return true;
  if (flag.state === 'off') return false;
  if (!userId) return false;
  if (flag.state === 'percent') return bucket(flag.key, userId) < (flag.percent || 0);
  if (flag.state === 'list') return (flag.users || []).indexOf(userId) !== -1;
  return false;
}

function evaluateAll(flags, userId) {
  const out = {};
  const list = Array.isArray(flags) ? flags : [];
  for (let i = 0; i < list.length; i++) {
    out[list[i].key] = evaluate(list[i], userId);
  }
  return out;
}

// Why the answer came out that way, for the dashboard.
function reason(flag, userId) {
  if (!flag) return 'unknown-flag';
  if (flag.state === 'on') return 'on-for-everyone';
  if (flag.state === 'off') return 'off-for-everyone';
  if (!userId) return 'no-user-id';
  if (flag.state === 'percent') {
    return bucket(flag.key, userId) < (flag.percent || 0) ? 'in-rollout' : 'outside-rollout';
  }
  if (flag.state === 'list') {
    return (flag.users || []).indexOf(userId) !== -1 ? 'named-user' : 'not-in-list';
  }
  return 'unknown-state';
}

module.exports = { hash32: hash32, bucket: bucket, evaluate: evaluate, evaluateAll: evaluateAll, reason: reason };
