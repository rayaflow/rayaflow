(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  // Kept in memory only. Anything in localStorage is readable by any script
  // that ever runs on this origin, and this token is full admin access.
  var token = '';
  var flags = [];
  var envName = 'production';

  function withEnv(path) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + 'env=' + encodeURIComponent(envName);
  }

  function status(text, kind) {
    var el = $('status');
    el.textContent = text;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      // so the change log can tell a dashboard write from an API write
      'X-Rayaflow-Actor': 'dashboard'
    }, options.headers || {});
    return fetch(path, options).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) {
          var err = new Error(body.message || body.error || ('HTTP ' + res.status));
          err.status = res.status;
          err.body = body;
          throw err;
        }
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
        if (!confirm('تحذف ' + flag.key + '؟ مفيش رجوع.')) return;
        api(withEnv('/api/admin/flags/' + encodeURIComponent(flag.key)) + '&rev=' + encodeURIComponent(flag.rev), { method: 'DELETE' })
          .then(function () {
            $('promote-error').textContent = '';
            return load();
          })
          .catch(function (err) { onWriteError(err, 'فشل الحذف'); });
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
    return api(withEnv('/api/admin/flags')).then(function (body) {
      flags = body.flags || [];
      status('متصل · ' + flags.length + ' راية في ' + envName, 'ok');
      $('env-note').textContent = envName === 'staging'
        ? 'أنت بتعدّل staging. production ما اتغيّرش لحد ما تنشر.'
        : 'أنت بتعدّل production مباشرة.';
      $('promote-row').hidden = envName !== 'staging';
      render();
      return loadLog();
    }).catch(function (err) {
      status('الاتصال فشل: ' + err.message, 'bad');
    });
  }

  function onWriteError(err, what) {
    if (err.status === 409) {
      status('حد تاني عدّل الراية دي قبلك، فمش هكتب فوق شغله. حدّثت القائمة، راجعها وجرّب تاني.', 'bad');
      load();
      return;
    }
    if (err.status === 428) {
      status('محتاج تحديث الصفحة قبل الحفظ (النسخة مش معروفة). حدّثت القائمة، جرّب تاني.', 'bad');
      load();
      return;
    }
    status(what + ': ' + err.message, 'bad');
  }

  function revOf(key) {
    for (var i = 0; i < flags.length; i++) if (flags[i].key === key) return flags[i].rev;
    return null;
  }

  function patch(key, changes) {
    var payload = Object.assign({}, changes);
    var rev = revOf(key);
    if (rev !== null) payload.rev = rev;
    api(withEnv('/api/admin/flags/' + encodeURIComponent(key)), {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }).then(load).catch(function (err) {
      onWriteError(err, 'الحفظ فشل');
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
    api(withEnv('/api/admin/flags'), { method: 'POST', body: JSON.stringify(body) })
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
      return fetch('/api/evaluate?key=' + encodeURIComponent(flag.key) + '&user=' + encodeURIComponent(user) + '&env=' + encodeURIComponent(envName))
        .then(function (res) { return res.json(); })
        .then(function (body) {
          return { key: flag.key, enabled: !!body.enabled, reason: body.reason || body.error || '?', user: user };
        })
        .catch(function () {
          return { key: flag.key, enabled: false, reason: 'network', user: user };
        });
    })).then(function (rows) { renderTest(user, rows); });
  });

  var logShown = 0;
  var logBefore = null;
  var logHasMore = false;
  var logTotal = 0;

  function logRow(entry) {
    var li = document.createElement('li');
    var when = document.createElement('span');
    when.className = 'log-at';
    when.textContent = (entry.at || '').replace('T', ' ').slice(0, 19);
    var what = document.createElement('span');
    what.className = 'log-what';
    what.textContent = entry.action + ' · ' + entry.env + ' · ' + entry.key;
    var delta = document.createElement('span');
    delta.className = 'log-delta';
    var before = entry.before ? entry.before.state : '—';
    var after = entry.after ? entry.after.state : '—';
    delta.textContent = before + ' → ' + after;
    li.appendChild(when);
    li.appendChild(what);
    li.appendChild(delta);
    return li;
  }

  function renderLog(entries, reset) {
    var host = $('log');
    if (reset) {
      host.textContent = '';
      logShown = 0;
    }
    if (!entries.length && !logShown) {
      var empty = document.createElement('li');
      empty.className = 'log-empty';
      empty.textContent = 'مفيش تغييرات مسجّلة في ' + envName + ' لسه.';
      host.appendChild(empty);
    }
    entries.forEach(function (entry) { host.appendChild(logRow(entry)); });
    logShown += entries.length;
    $('log-count').textContent = logShown ? logShown + ' من ' + logTotal : 'فاضي';
    $('log-more').hidden = !logHasMore;
  }

  function loadLog(reset) {
    if (reset === undefined) reset = true;
    var url = '/api/admin/changelog?env=' + encodeURIComponent(envName) + '&limit=50';
    if (!reset && logBefore) url += '&before=' + encodeURIComponent(logBefore);
    return api(url).then(function (body) {
      logHasMore = !!body.hasMore;
      logBefore = body.nextBefore || null;
      logTotal = body.total || 0;
      renderLog(body.entries || [], reset);
    }).catch(function (err) {
      status('سجل التغييرات فشل: ' + err.message, 'bad');
    });
  }

  $('env').addEventListener('change', function () {
    envName = $('env').value;
    // the promote result belongs to the environment it was run in
    $('promote-error').textContent = '';
    load();
  });

  $('promote').addEventListener('click', function () {
    $('promote-error').textContent = '';
    if (!confirm('تنشر كل رايات staging على production؟')) return;
    api('/api/admin/promote', {
      method: 'POST',
      body: JSON.stringify({ from: 'staging', to: 'production' })
    }).then(function (body) {
      $('promote-error').textContent = 'اتنشر: ' + (body.promoted || []).join(', ');
      load();
    }).catch(function (err) {
      $('promote-error').textContent = 'النشر فشل: ' + err.message;
    });
  });

  $('log-more').addEventListener('click', function () {
    loadLog(false);
  });

  $('export').addEventListener('click', function () {
    if (!token) {
      status('محتاج مفتاح الإدارة', 'bad');
      return;
    }
    fetch('/api/admin/export', { headers: { Authorization: 'Bearer ' + token } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then(function (blob) {
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'rayaflow-export.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 2000);
        status('النسخة اتنزلت', 'ok');
      })
      .catch(function (err) { status('تنزيل النسخة فشل: ' + err.message, 'bad'); });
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
