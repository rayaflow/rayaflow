/*!
 * Rayaflow sdk v1. MIT.
 * One line to wire in:
 *   <script src="https://your-host/sdk.js" data-user="USER_ID"></script>
 * Then: Rayaflow.isOn('new-checkout')
 *
 * Safe default: every flag is false until an answer arrives, and stays false
 * if the network fails and nothing was cached. A wrong answer here means a
 * feature stays off, never that it leaks on.
 */
(function (window, document) {
  'use strict';

  var script = document.currentScript;
  if (!script) {
    var all = document.getElementsByTagName('script');
    for (var i = all.length - 1; i >= 0; i--) {
      if (all[i].src && all[i].src.indexOf('sdk.js') !== -1) { script = all[i]; break; }
    }
  }
  var data = (script && script.dataset) || {};

  var origin = '';
  try { origin = new URL(script.src).origin; } catch (e) { origin = ''; }

  var endpoint = (data.endpoint || origin || '').replace(/\/$/, '');
  var userId = data.user || '';
  var country = (data.country || '').toUpperCase();
  var plan = data.plan || '';
  var version = data.version || '';
  var envName = data.env || 'production';
  // Refresh: by default the SDK re-reads when the tab comes back into view, at
  // most once a minute, so a flag changed while the page sat open does not stay
  // stale for the whole session. data-refresh="SECONDS" polls instead, and
  // data-refresh="0" turns both off.
  var refreshSeconds = Number(data.refresh) || 0;
  var refreshMode = data.refresh === undefined ? 'focus' : (refreshSeconds > 0 ? 'timer' : 'off');
  var lastLoad = 0;
  // A cold Worker start measured 1.6s, so 1.5s timed out on the first visit and
  // served nothing. 3s, plus one retry, keeps the first load honest.
  var timeout = Number(data.timeout || 3000);
  var cacheKey = 'rayaflow:cache:' + userId;

  var flags = {};
  var state = 'loading';
  var readyPromise = null;
  var listeners = [];

  // FNV-1a, 32 bit. Same rule as the server, so a user keeps their bucket.
  function hash32(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function compareVersion(a, b) {
    var left = String(a || '0').split('.'), right = String(b || '0').split('.');
    var len = Math.max(left.length, right.length);
    for (var i = 0; i < len; i++) {
      var l = parseInt(left[i], 10) || 0;
      var r = parseInt(right[i], 10) || 0;
      if (l !== r) return l < r ? -1 : 1;
    }
    return 0;
  }

  function listOf(value) {
    if (!value) return null;
    var list = Array.isArray(value) ? value : String(value).split(',');
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = String(list[i]).trim();
      if (item) out.push(item);
    }
    return out.length ? out : null;
  }

  // Same targeting rule as the server, for the snapshot path.
  function targetingMiss(flag) {
    var t = flag && flag.targeting;
    if (!t) return false;
    var countries = listOf(t.countries);
    if (countries) {
      var cOk = false;
      for (var i = 0; i < countries.length; i++) {
        if (countries[i].toUpperCase() === country) { cOk = true; break; }
      }
      if (!cOk) return true;
    }
    var plans = listOf(t.plans);
    if (plans) {
      var pOk = false;
      for (var j = 0; j < plans.length; j++) {
        if (plans[j] === plan) { pOk = true; break; }
      }
      if (!pOk) return true;
    }
    if (t.minVersion && compareVersion(version, t.minVersion) < 0) return true;
    if (t.maxVersion && compareVersion(version, t.maxVersion) > 0) return true;
    return false;
  }

  // Named-list membership ignores case. Percent bucketing stays case-sensitive.
  function inList(list, user) {
    var want = String(user || '').toLowerCase();
    if (!want) return false;
    var arr = list || [];
    for (var i = 0; i < arr.length; i++) {
      if (String(arr[i]).toLowerCase() === want) return true;
    }
    return false;
  }

  function evaluate(flag, user) {
    if (!flag) return false;
    if (targetingMiss(flag)) return false;
    if (flag.state === 'on') return true;
    if (flag.state === 'off') return false;
    if (!user) return false;
    if (flag.state === 'percent') return hash32(flag.key + ':' + user) % 100 < (flag.percent || 0);
    if (flag.state === 'list') return inList(flag.users, user);
    return false;
  }

  function fromSnapshot(list) {
    var out = {};
    for (var i = 0; i < list.length; i++) out[list[i].key] = evaluate(list[i], userId);
    return out;
  }

  function readCache() {
    try {
      var raw = window.localStorage.getItem(cacheKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.flags !== 'object') return null;
      if (Date.now() - parsed.at > 24 * 3600 * 1000) return null;
      return parsed.flags;
    } catch (e) {
      return null;
    }
  }

  function writeCache(map) {
    try {
      window.localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), flags: map }));
    } catch (e) {
      // private mode or storage full: memory only, still fine
    }
  }

  function settle(next, why) {
    flags = next || {};
    state = why;
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](flags); } catch (e) { /* listener errors stay local */ }
    }
  }

  function load(retry) {
    lastLoad = Date.now();
    if (!endpoint) return settle(readCache() || {}, 'no-endpoint');

    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      if (!retry) return load(true);
      settle(readCache() || {}, 'timeout');
    }, timeout);

    function finish(map, why) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle(map, why);
    }

    // One retry, then give up to the cache. A cold start or a flaky network
    // should not leave every flag off for the life of the page.
    function failed(why) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!retry) return load(true);
      settle(readCache() || {}, why);
    }

    try {
      var qs = '?user=' + encodeURIComponent(userId);
      if (country) qs += '&country=' + encodeURIComponent(country);
      if (plan) qs += '&plan=' + encodeURIComponent(plan);
      if (version) qs += '&version=' + encodeURIComponent(version);
      if (envName && envName !== 'production') qs += '&env=' + encodeURIComponent(envName);
      fetch(endpoint + '/api/flags' + qs, {
        headers: { Accept: 'application/json' },
        credentials: 'omit'
      }).then(function (res) {
        if (!res.ok) throw new Error('status ' + res.status);
        return res.json();
      }).then(function (body) {
        var map = (body && body.flags) || {};
        writeCache(map);
        finish(map, 'live');
      }).catch(function () {
        failed('offline');
      });
    } catch (e) {
      failed('offline');
    }
  }

  function refresh() {
    if (!endpoint) return;
    if (state === 'snapshot' || state === 'snapshot-error') return;
    load();
  }

  function startRefresh() {
    if (refreshMode === 'off') return;
    if (refreshMode === 'timer') {
      setInterval(function () {
        if (document.visibilityState === 'hidden') return;
        refresh();
      }, Math.max(30, refreshSeconds) * 1000);
      return;
    }
    if (!document.addEventListener) return;
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastLoad < 60000) return;
      refresh();
    });
  }

  var Rayaflow = {
    ready: function () {
      if (!readyPromise) {
        readyPromise = new Promise(function (resolve) {
          if (state !== 'loading') return resolve(flags);
          listeners.push(function () { resolve(flags); });
        });
      }
      return readyPromise;
    },
    isOn: function (key, fallback) {
      if (Object.prototype.hasOwnProperty.call(flags, key)) return !!flags[key];
      return fallback === undefined ? false : !!fallback;
    },
    all: function () { return Object.assign({}, flags); },
    // Ask the server again now. Same safe path as the automatic refresh.
    refresh: function () { refresh(); return Rayaflow; },
    user: userId,
    status: function () { return state; },
    // Zero-server path: paste the JSON the dashboard exports and evaluate here.
    snapshot: function (payload) {
      var list = Array.isArray(payload) ? payload : (payload && payload.flags) || [];
      settle(fromSnapshot(list), 'snapshot');
      return Rayaflow;
    }
  };

  window.Rayaflow = Rayaflow;

  if (data.snapshot) {
    try {
      var inline = JSON.parse(document.getElementById(data.snapshot).textContent);
      Rayaflow.snapshot(inline);
    } catch (e) {
      settle({}, 'snapshot-error');
    }
  } else {
    load();
    startRefresh();
  }
})(window, document);
