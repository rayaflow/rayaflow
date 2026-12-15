(function () {
  'use strict';

  var SDK = 'https://rayaflow.mokhaledd12.workers.dev/sdk.js';
  var API = 'https://rayaflow.mokhaledd12.workers.dev';

  var state = {
    user: 'u_1',
    flags: [
      { key: 'new-checkout', state: 'percent', percent: 30 },
      { key: 'dark-mode', state: 'on' },
      { key: 'beta-dashboard', state: 'list', users: ['sara', 'omar'] }
    ]
  };

  var $ = function (id) { return document.getElementById(id); };

  function hash32(str) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }
  function bucket(key, user) { return hash32(key + ':' + user) % 100; }

  function flag(key) {
    for (var i = 0; i < state.flags.length; i++) if (state.flags[i].key === key) return state.flags[i];
    return null;
  }

  function mountSdk() {
    $('demo-flags').textContent = JSON.stringify({ flags: state.flags });
    var old = document.getElementById('sdk-live');
    if (old) old.remove();
    var s = document.createElement('script');
    s.id = 'sdk-live';
    s.src = SDK;
    s.setAttribute('data-snapshot', 'demo-flags');
    s.setAttribute('data-user', state.user);
    s.onload = render;
    s.onerror = function () { $('sdkStatus').textContent = 'SDK فشل'; };
    document.body.appendChild(s);
  }

  function render() {
    var R = window.Rayaflow;
    if (!R) return;
    var on = R.isOn('new-checkout');
    $('isOnValue').textContent = on ? 'true' : 'false';
    $('sdkStatus').textContent = R.status();
    $('pay').hidden = !on;
    $('stage-off').hidden = on;
    $('flip').setAttribute('aria-checked', on ? 'true' : 'false');

    var host = $('resultList');
    host.textContent = '';
    $('resultUser').textContent = state.user;
    $('liveUser').textContent = state.user;

    state.flags.forEach(function (f) {
      var enabled = R.isOn(f.key);
      var b = bucket(f.key, state.user);
      var li = document.createElement('li');

      var left = document.createElement('span');
      var k = document.createElement('code');
      k.textContent = f.key;
      left.appendChild(k);

      var right = document.createElement('span');
      right.style.display = 'flex';
      right.style.alignItems = 'center';
      right.style.gap = '8px';

      var why = document.createElement('span');
      why.className = 'hint';
      why.style.margin = '0';
      why.textContent = f.state === 'percent' ? ('رقم التوزيع ' + b + ' من 100') : '';

      var chip = document.createElement('span');
      chip.className = 'chip';
      chip.setAttribute('data-on', enabled ? 'yes' : 'no');
      chip.textContent = enabled ? 'مفتوحة' : 'مقفولة';

      right.appendChild(why);
      right.appendChild(chip);
      li.appendChild(left);
      li.appendChild(right);
      host.appendChild(li);

      var out = document.querySelector('.flag-editor[data-key="' + f.key + '"] .fe-out');
      if (out) {
        out.textContent = enabled ? 'مفتوحة' : 'مقفولة';
        out.setAttribute('data-on', enabled ? 'yes' : 'no');
      }
    });
  }

  $('flip').addEventListener('click', function () {
    var f = flag('new-checkout');
    f.state = f.state === 'off' ? 'on' : 'off';
    syncEditor(f);
    mountSdk();
  });

  function syncEditor(f) {
    var ed = document.querySelector('.flag-editor[data-key="' + f.key + '"]');
    if (!ed) return;
    Array.prototype.forEach.call(ed.querySelectorAll('.seg button'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-state') === f.state);
    });
    var pct = ed.querySelector('.pct');
    var names = ed.querySelector('.names');
    if (pct) pct.hidden = f.state !== 'percent';
    if (names) names.hidden = f.state !== 'list';
    if (pct && f.state === 'percent') {
      pct.querySelector('input').value = f.percent;
      pct.querySelector('b').textContent = f.percent + '%';
    }
    if (names && f.state === 'list') names.value = (f.users || []).join(', ');
  }

  Array.prototype.forEach.call(document.querySelectorAll('.flag-editor'), function (ed) {
    var key = ed.getAttribute('data-key');
    Array.prototype.forEach.call(ed.querySelectorAll('.seg button'), function (b) {
      b.addEventListener('click', function () {
        var f = flag(key);
        f.state = b.getAttribute('data-state');
        if (f.state === 'percent' && typeof f.percent !== 'number') f.percent = 50;
        if (f.state === 'list' && !f.users) f.users = [];
        syncEditor(f);
        mountSdk();
      });
    });
    var range = ed.querySelector('input[type=range]');
    if (range) range.addEventListener('input', function () {
      var f = flag(key);
      f.percent = Number(range.value);
      ed.querySelector('.pct b').textContent = f.percent + '%';
      mountSdk();
    });
    var names = ed.querySelector('.names');
    if (names) names.addEventListener('change', function () {
      var f = flag(key);
      f.users = names.value.split(/[\s,]+/).filter(Boolean);
      mountSdk();
    });
  });

  $('user').addEventListener('input', function () {
    state.user = ($('user').value || '').trim() || 'u_1';
    mountSdk();
    loadLive();
  });

  function loadLive() {
    var t0 = performance.now();
    fetch(API + '/api/flags?user=' + encodeURIComponent(state.user), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, b: b }; }); })
      .then(function (res) {
        $('liveJson').textContent = JSON.stringify(res.b, null, 2);
        $('lat').textContent = Math.round(performance.now() - t0) + ' ms · HTTP ' + (res.ok ? 200 : 'خطأ');
      })
      .catch(function (e) {
        $('liveJson').textContent = 'تعذّر الوصول للـAPI: ' + e.message;
        $('lat').textContent = '';
      });
  }
  $('refresh').addEventListener('click', loadLive);

  $('copy').addEventListener('click', function () {
    var text = $('snippet').textContent;
    navigator.clipboard.writeText(text).then(function () {
      $('copy').textContent = 'اتنسخ';
      setTimeout(function () { $('copy').textContent = 'انسخ'; }, 1500);
    }).catch(function () { $('copy').textContent = 'انسخه بإيدك'; });
  });

  state.flags.forEach(syncEditor);
  mountSdk();
  loadLive();
})();
