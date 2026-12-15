(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  // Kept in memory only. Anything in localStorage is readable by any script
  // that ever runs on this origin, and this token is full admin access.
  var token = '';
  var flags = [];

  function status(text, kind) {
    var el = $('status');
    el.textContent = text;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token
    }, options.headers || {});
    return fetch(path, options).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
        return body;
      });
    });
  }

  // ------------------------------------------------------------- rendering

  function stateButtons(flag) {
    var labels = { on: 'مفتوحة للكل', off: 'مقفولة', percent: 'نسبة', list: 'قائمة' };
    var wrap = document.createElement('div');
    wrap.className = 'states';
    Object.keys(labels).forEach(function (state) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = labels[state];
      b.setAttribute('aria-pressed', flag.state === state ? 'true' : 'false');
      b.addEventListener('click', function () { patch(flag.key, { state: state }); });
      wrap.appendChild(b);
    });
    return wrap;
  }

  function extras(flag) {
    var wrap = document.createElement('div');
    wrap.className = 'extra';

    if (flag.state === 'percent') {
      var range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.value = String(flag.percent || 0);
      var out = document.createElement('span');
      out.className = 'pct';
      out.textContent = (flag.percent || 0) + '%';
      range.addEventListener('input', function () { out.textContent = range.value + '%'; });
      range.addEventListener('change', function () { patch(flag.key, { percent: Number(range.value) }); });
      wrap.appendChild(range);
      wrap.appendChild(out);
    }

    if (flag.state === 'list') {
      var area = document.createElement('textarea');
      area.placeholder = 'u_1, u_2, u_3';
      area.value = (flag.users || []).join(', ');
      var saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'ghost';
      saveBtn.textContent = 'احفظ الأسماء';
      saveBtn.addEventListener('click', function () {
        var users = area.value.split(/[\s,]+/).filter(Boolean);
        patch(flag.key, { users: users });
      });
      wrap.appendChild(area);
      wrap.appendChild(saveBtn);
    }

    return wrap;
  }

  function render() {
    var host = $('flags');
    host.textContent = '';
    $('count').textContent = flags.length ? flags.length + ' راية' : '';

    if (!flags.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'مفيش رايات لسه. أضف واحدة من الفورم اللي فوق.';
      host.appendChild(empty);
      return;
    }

    flags.forEach(function (flag) {
      var card = document.createElement('div');
      card.className = 'flag';

      var head = document.createElement('div');
      head.className = 'flag-head';
      var key = document.createElement('span');
      key.className = 'flag-key';
      key.textContent = flag.key;
      var name = document.createElement('span');
      name.className = 'flag-name';
      name.textContent = flag.name || '';
      head.appendChild(key);
      if (flag.name) head.appendChild(name);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger';
      del.textContent = 'احذف';
      del.style.marginInlineStart = 'auto';
      del.addEventListener('click', function () {
        if (!confirm('تحذف ' + flag.key + '؟')) return;
        api('/api/admin/flags/' + encodeURIComponent(flag.key), { method: 'DELETE' })
          .then(load)
          .catch(function (err) { status('فشل الحذف: ' + err.message, 'bad'); });
      });
      head.appendChild(del);

      card.appendChild(head);
      card.appendChild(stateButtons(flag));
      if (flag.state === 'percent' || flag.state === 'list') card.appendChild(extras(flag));
      host.appendChild(card);
    });
  }

  // ------------------------------------------------------------------- api

  function load() {
    if (!token) {
      status('محتاج مفتاح الإدارة', 'bad');
      return Promise.resolve();
    }
    return api('/api/admin/flags').then(function (body) {
      flags = body.flags || [];
      status('متصل · ' + flags.length + ' راية', 'ok');
      render();
    }).catch(function (err) {
      status('الاتصال فشل: ' + err.message, 'bad');
    });
  }

  function patch(key, changes) {
    api('/api/admin/flags/' + encodeURIComponent(key), {
      method: 'PATCH',
      body: JSON.stringify(changes)
    }).then(load).catch(function (err) {
      status('الحفظ فشل: ' + err.message, 'bad');
    });
  }

  // ------------------------------------------------------------------ wiring

  $('auth-form').addEventListener('submit', function (event) {
    event.preventDefault();
    token = $('token').value.trim();
    // deliberately not persisted: re-entering it after a reload is the cost
    load();
  });

  $('new-form').addEventListener('submit', function (event) {
    event.preventDefault();
    $('new-error').textContent = '';
    var body = {
      key: $('new-key').value.trim(),
      name: $('new-name').value.trim(),
      state: $('new-state').value
    };
    api('/api/admin/flags', { method: 'POST', body: JSON.stringify(body) })
      .then(function () {
        $('new-key').value = '';
        $('new-name').value = '';
        return load();
      })
      .catch(function (err) { $('new-error').textContent = err.message; });
  });

  var REASONS = {
    'on-for-everyone': 'مفتوحة للكل',
    'off-for-everyone': 'مقفولة للكل',
    'no-user-id': 'محتاج معرّف مستخدم',
    'in-rollout': 'جوه النسبة',
    'outside-rollout': 'بره النسبة',
    'named-user': 'اسمه في القائمة',
    'not-in-list': 'اسمه مش في القائمة'
  };

  function renderTest(user, rows) {
    var host = $('test-out');
    host.textContent = '';
    if (!rows.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'مفيش رايات تختبرها.';
      host.appendChild(empty);
      return;
    }
    rows.forEach(function (row) {
      var line = document.createElement('div');
      line.className = 'test-row';

      var key = document.createElement('code');
      key.textContent = row.key;

      var chip = document.createElement('span');
      chip.className = 'test-chip';
      chip.setAttribute('data-on', row.enabled ? 'yes' : 'no');
      chip.textContent = row.enabled ? 'مفتوحة' : 'مقفولة';

      var why = document.createElement('span');
      why.className = 'test-why';
      why.textContent = (REASONS[row.reason] || row.reason) + (row.user ? ' · ' + row.user : '');

      line.appendChild(chip);
      line.appendChild(key);
      line.appendChild(why);
      host.appendChild(line);
    });
  }

  $('test-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var user = $('test-user').value.trim();
    var host = $('test-out');
    host.textContent = 'بيسأل السيرفر…';
    Promise.all(flags.map(function (flag) {
      return fetch('/api/evaluate?key=' + encodeURIComponent(flag.key) + '&user=' + encodeURIComponent(user))
        .then(function (res) { return res.json(); })
        .then(function (body) {
          return { key: flag.key, enabled: !!body.enabled, reason: body.reason || body.error || '?', user: user };
        })
        .catch(function () {
          return { key: flag.key, enabled: false, reason: 'network', user: user };
        });
    })).then(function (rows) { renderTest(user, rows); });
  });

  var sdkLine = '<script src="' + location.origin + '/sdk.js" data-user="USER_ID"><\/script>';
  $('sdk-line').textContent = sdkLine;
  $('copy-sdk').addEventListener('click', function () {
    navigator.clipboard.writeText(sdkLine).then(function () {
      $('copy-sdk').textContent = 'اتنسخ';
    }).catch(function () {
      $('copy-sdk').textContent = 'انسخه بإيدك';
    });
  });

  $('token').value = token;
  load();
})();
