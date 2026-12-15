'use strict';

// Rayaflow Node SDK. Zero dependencies, Node 18+ (global fetch).
//   const { init } = require('rayaflow');
//   const rf = init({ host: 'https://your-host', user: 'u_1' });
//   await rf.ready();
//   if (rf.isOn('new-checkout')) { ... }

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

class Rayaflow {
  constructor(options) {
    const opts = options || {};
    if (!opts.host) throw new Error('Rayaflow: host is required');
    if (!opts.user) throw new Error('Rayaflow: user is required');
    this.host = String(opts.host).replace(/\/+$/, '');
    this.user = String(opts.user);
    this.country = opts.country ? String(opts.country).toUpperCase() : '';
    this.plan = opts.plan ? String(opts.plan) : '';
    this.version = opts.version ? String(opts.version) : '';
    this.env = opts.env ? String(opts.env) : 'production';
    this.timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs = opts.cacheTtlMs === undefined ? DEFAULT_TTL_MS : opts.cacheTtlMs;
    this._flags = {};
    this._state = 'idle';
    this._at = 0;
    this._promise = null;
  }

  ready() {
    if (!this._promise) this._promise = this._load();
    return this._promise;
  }

  isOn(key, fallback) {
    if (Object.prototype.hasOwnProperty.call(this._flags, key)) return !!this._flags[key];
    return fallback === undefined ? false : !!fallback;
  }

  all() { return Object.assign({}, this._flags); }
  status() { return this._state; }
  get user_() { return this.user; }

  // Drop the in-memory map so the next ready() asks the server again.
  reset() {
    this._promise = null;
    this._state = 'idle';
    return this;
  }

  async _load() {
    const fresh = this._at && (Date.now() - this._at) < this.cacheTtlMs;
    if (fresh && Object.keys(this._flags).length) {
      this._state = 'cached';
      return this._flags;
    }
    let url = this.host + '/api/flags?user=' + encodeURIComponent(this.user);
    if (this.country) url += '&country=' + encodeURIComponent(this.country);
    if (this.plan) url += '&plan=' + encodeURIComponent(this.plan);
    if (this.version) url += '&version=' + encodeURIComponent(this.version);
    if (this.env && this.env !== 'production') url += '&env=' + encodeURIComponent(this.env);
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, this.timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!res.ok) throw new Error('status ' + res.status);
      const body = await res.json();
      this._flags = (body && body.flags) || {};
      this._at = Date.now();
      this._state = 'live';
    } catch (err) {
      // Keep whatever we had; an empty map means every flag is off.
      this._state = Object.keys(this._flags).length ? 'offline' : 'offline-empty';
    } finally {
      clearTimeout(timer);
    }
    return this._flags;
  }
}

function init(options) { return new Rayaflow(options); }

module.exports = { Rayaflow, init };
