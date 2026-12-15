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
  var timeout = Number(data.timeout || 1500);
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

  function evaluate(flag, user) {
    if (!flag) return false;
    if (flag.state === 'on') return true;
    if (flag.state === 'off') return false;
    if (!user) return false;
    if (flag.state === 'percent') return hash32(flag.key + ':' + user) % 100 < (flag.percent || 0);
    if (flag.state === 'list') return (flag.users || []).indexOf(user) !== -1;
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

  function load() {
    if (!endpoint) return settle(readCache() || {}, 'no-endpoint');

    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; settle(readCache() || {}, 'timeout'); }
    }, timeout);

    function finish(map, why) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle(map, why);
    }

    try {
      fetch(endpoint + '/api/flags?user=' + encodeURIComponent(userId), {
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
        finish(readCache() || {}, 'offline');
      });
    } catch (e) {
      finish(readCache() || {}, 'offline');
    }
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
  }
})(window, document);
