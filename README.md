# Rayaflow

رايات ميزات (feature flags) تفتح وتقفل ميزة لمستخدم معين من غير ما تنشر كود جديد.
سيرفر واحد، ملف واحد، صفر مكتبات، صفر تكلفة. مفتوح المصدر (MIT) وبيشتغل على سيرفرك.

Feature flags you run yourself: one file, no dependencies, no account, no bill.

---

> **حالة النشر:** الـ`main` فيه إصلاح `updatedAt` (كوميتات `dbdcace`..`e0770a9`)، لكن نسخة العرض على https://rayaflow.mokhaledd12.workers.dev لسه شغالة على البيلد القديم، ومحتاجة `wrangler deploy` عشان تاخد الإصلاح.
>
> **Deploy status:** `main` contains the monotonic `updatedAt` fix (commits `dbdcace`..`e0770a9`). The demo worker at https://rayaflow.mokhaledd12.workers.dev still runs the pre-fix build; run `wrangler deploy` to pick it up.

## عربي

### تشغيل في ٣٠ ثانية

```bash
node server.js
```

بيطبع على الشاشة:

```
raya on http://localhost:8787
admin token: adm_xxxxxxxx
```

افتح `http://localhost:8787`، الصق المفتاح، وأضف راية. الرايات بتتخزن في `flags.json`
جنب السيرفر. المفتاح بيتحفظ في `.rayaflow-token` (أول تشغيل بس).

متغيرات اختيارية: `PORT` للبورت، `RAYAFLOW_DATA` لمسار ملف البيانات، `RAYAFLOW_TOKEN` لمفتاح تحدده إنت.

### حالة الراية

| الحالة | المعنى |
| --- | --- |
| `on` | مفتوحة للكل |
| `off` | مقفولة للكل |
| `percent` | مفتوحة لنسبة من المستخدمين (٠ إلى ١٠٠) |
| `list` | مفتوحة لأسماء محددة |

النسبة بتتحسب بـ hash من `(مفتاح الراية + معرّف المستخدم)`، فالمستخدم بيفضل في نفس
الخانة كل مرة، وإضافة راية جديدة مش بتحرّك خانة راية تانية.

قايمة الأسماء بتتقارن من غير حساسية لحالة الحروف: `Sara@Example.com` بتطابق
`sara@example.com`، لأن كيبورد الموبايل بيكبّر أول حرف. النسبة لأ: التوزيع حساس
لحالة الحروف عشان المستخدم ما يتنقلش من خانته لما الحروف تتغير.

### السطر اللي بيلزقه المطوّر

```html
<script src="https://your-host/sdk.js" data-user="USER_ID"></script>
```

بعدها:

```js
Rayaflow.isOn('new-checkout')        // false لحد ما يوصل الرد
Rayaflow.isOn('new-checkout', true)  // القيمة الافتراضية لو الراية مش موجودة
await Rayaflow.ready()               // لو عايز تستنى الرد الأول
```

لو الشبكة فشلت، الـSDK بيرجع لآخر رد محفوظ في المتصفح (٢٤ ساعة)، ولو مفيش، كل حاجة
`false`. يعني الفشل بيقفل الميزة، مش بيفتحها.

### الـAPI

| الطلب | بيرجع |
| --- | --- |
| `GET /api/flags?user=ID` | كل الرايات لده المستخدم، مع `ETag` و`Cache-Control: max-age=15` |
| `GET /api/evaluate?key=K&user=ID` | `{enabled, reason}` لراية واحدة |
| `GET /api/config` | تعريف الرايات زي ما هي (للتقييم على العميل) |
| `GET /api/health` | حالة السيرفر |
| `GET /api/admin/flags` | كل الرايات (محتاج `Authorization: Bearer <token>`) |
| `POST /api/admin/flags` | إنشاء راية |
| `PATCH /api/admin/flags/:key` | تغيير الحالة أو النسبة أو الأسماء |
| `DELETE /api/admin/flags/:key` | حذف راية |

مثال:

```bash
curl -X POST http://localhost:8787/api/admin/flags \
  -H "Authorization: Bearer $RAYAFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"key":"new-checkout","state":"percent","percent":30}'

curl "http://localhost:8787/api/flags?user=u_1"
```

### من غير سيرفر خالص

الـSDK بيقبل لقطة JSON بدل الشبكة:

```html
<script id="raya-flags" type="application/json">{"flags":[{"key":"new-checkout","state":"on"}]}</script>
<script src="/sdk.js" data-snapshot="raya-flags" data-user="USER_ID"></script>
```

التقييم بيحصل في المتصفح بنفس قاعدة الـhash، فالمستخدم بياخد نفس الخانة. مناسب لو
محتاج تشغّل ميزة لعدد صغير من الناس بسرعة، أو صفحة ثابتة على استضافة مجانية.

### على Cloudflare Workers

فيه نسخة Worker جاهزة في `worker/` بتقدّم نفس الـAPI واللوحة والـSDK من عنوان واحد،
بتخزين في Workers KV. الخطوات في `worker/DEPLOY.md`، والفحص `node worker/test-worker.mjs`.

### الاختبارات

```bash
node test.mjs                # 31 فحص للسيرفر
node worker/test-worker.mjs  # 15 فحص للـWorker
```

التقييم، توزيع النسبة، تطابق الـSDK مع السيرفر، والـAPI كامل.

### اللي مش بنوعد بيه

- **الاستمرارية**: ملف JSON واحد. سيرفر واحد. لو وقع، الرايات بتوقف (والـSDK بيرجع
  للكاش، يعني الميزة بتفضل على آخر حالة معروفة).
- **الحجم**: مناسب لعشرات الآلاف من الطلبات في اليوم على سيرفر صغير. مش لشركة كبيرة.
- **اللغات**: SDK واحد، JavaScript. مفيش Python ولا Go ولا Swift.
- **سجل تغييرات**: مفيش. أي حد معاه مفتاح الإدارة بيغيّر أي راية، ومفيش أثر لمين عمل إيه.
- **بيئات وموافقات**: مجموعة رايات واحدة لكل سيرفر. مفيش فصل بين تجريبي وإنتاج، ومفيش موافقة قبل النشر.
- **تحليلات**: مفيش قياس أثر ولا نتائج A/B.
- **الدعم**: مفيش فريق وراه. الكود قصير ومقروء عشان تقدر تصلحه بنفسك.

---

## English

Feature flags in one file. Open a feature for one user, a percentage, or a named list,
without shipping code. MIT, self-hosted, no account.

### Run it

```bash
node server.js
```

It prints the port and an admin token. Open `http://localhost:8787`, paste the token,
create a flag. Flags live in `flags.json` next to the server.

Optional: `PORT`, `RAYAFLOW_DATA` (path of the flags file), `RAYAFLOW_TOKEN` (your own admin token).

### The one line

```html
<script src="https://your-host/sdk.js" data-user="USER_ID"></script>
```

```js
Rayaflow.isOn('new-checkout')        // false until an answer arrives
Rayaflow.isOn('new-checkout', true)  // fallback when the flag is unknown
await Rayaflow.ready()
```

Network failure falls back to the last answer cached in the browser (24 hours), then to
`false`. Failure closes a feature, it never opens one.

The SDK reads once at load, then re-reads when the tab comes back into view, at most
once a minute, so a flag changed while a page sat open does not stay stale for the whole
session. `data-refresh="300"` polls every 300 seconds instead (minimum 30), and
`data-refresh="0"` turns both off. `Rayaflow.refresh()` asks right now.

### API

| Request | Returns |
| --- | --- |
| `GET /api/flags?user=ID` | every flag for that user, with `ETag` and `max-age=15` |
| `GET /api/evaluate?key=K&user=ID` | `{enabled, reason}` for one flag |
| `GET /api/config` | the flag definitions, for client-side evaluation |
| `GET /api/health` | server state |
| `GET /api/admin/flags` | all flags (`Authorization: Bearer <token>`) |
| `POST /api/admin/flags` | create |
| `PATCH /api/admin/flags/:key` | change state, percentage or list |
| `DELETE /api/admin/flags/:key` | delete |
| `POST /api/admin/promote` | copy staging into production (`{"from":"staging","to":"production","keys":["a"]}`) |
| `GET /api/admin/changelog?env=production&limit=50&before=ISO` | `{entries,total,hasMore,nextBefore}`, newest first |
| `GET /api/admin/export` | both environments and the log as one JSON file |

Admin responses carry no CORS headers at all, so only a page served from the same
origin can drive them. The public endpoints keep `Access-Control-Allow-Origin: *`.

### No server at all

```html
<script id="raya-flags" type="application/json">{"flags":[{"key":"new-checkout","state":"on"}]}</script>
<script src="/sdk.js" data-snapshot="raya-flags" data-user="USER_ID"></script>
```

Same hash rule, evaluated in the browser, so a user keeps their bucket.

### What it does not promise

One JSON file, one server. No audit log, no separate environments or approvals, no
experiment analytics, no uptime guarantee, no multi-region, one language SDK, no support
team. The code is short enough to read and fix yourself, which is the point.

## Live site and demo

The landing page and the live demo at <https://rayaflow-demo.pages.dev> are in [`site/`](site/):
static HTML, CSS, JS and brand assets, deployed to Cloudflare Pages with
`npx wrangler pages deploy . --project-name rayaflow-demo --branch main` from inside `site/`.
No build step. See [`site/README.md`](site/README.md).

## Environments and the change log

A configuration holds two environments, `production` and `staging`. Every read
and write takes `?env=staging`; without it you are on production.

```bash
curl 'https://your-host/api/flags?user=u_1&env=staging'
curl -X POST https://your-host/api/admin/flags?env=staging \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"key":"new-checkout","state":"on"}'
curl -X POST https://your-host/api/admin/promote \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"from":"staging","to":"production"}'
curl https://your-host/api/admin/changelog -H "Authorization: Bearer $ADMIN_TOKEN"
```

Promote copies by key and overwrites what is already there; pass
`{"keys":["a","b"]}` to promote only some flags. Every create, update, delete and
promote is appended to the change log (last 200 entries), which the dashboard
shows under the flag list.


### Snapshots and named-user flags

`GET /api/config` never returns user ids, so a snapshot taken from it cannot
evaluate `list` flags offline: every named user reads as off. That is deliberate
(the endpoint is public). For a snapshot that includes named users, export from
the admin API instead, or write the snapshot by hand.


## Backups

`GET /api/admin/export` (or the "نزّل نسخة" button on the dashboard) returns the
whole configuration — both environments and the change log — as one JSON file. Keep
it somewhere other than the Worker's KV: if the key is lost or corrupted, that file
is the only record. Restoring is a manual write, there is no import endpoint yet.

## Concurrent admin writes

Every flag carries a `rev`. A write must send the revision it read, and a write
against an old revision is refused with `409 conflict` instead of overwriting
someone else's change:

```bash
# read it
curl https://your-host/api/admin/flags -H "Authorization: Bearer $ADMIN_TOKEN"
# write it back, with the rev you just read
curl -X PATCH https://your-host/api/admin/flags/new-checkout \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"state":"on","rev":3}'
# 409 {"error":"conflict","message":"...reload and try again","current":{...,"rev":4}}
```

`If-Match` works too (`If-Match: "3"`), and `DELETE` takes `?rev=3`.

What that guarantees, honestly:

- **Node mode:** one process serialises its writes, so a lost update is
  impossible. This is the mode to use when several people manage flags.
- **Worker mode:** admin writes inside one isolate are serialised, so two
  requests landing in the same isolate cannot lose each other's change. Two
  isolates in different locations can still race, because Workers KV has no
  compare-and-swap: both read rev 3, both pass the check, the later write wins.
  The window is small but it is real. If you need a hard guarantee on Cloudflare,
  put a Durable Object or a database with conditional writes behind the admin
  endpoints; the evaluation path does not need to change.
- Either way, edit from one tab, and keep a copy of the configuration in git if
  the flags matter. `GET /api/config` returns it in one request.

## License

MIT. See `LICENSE`.

## Support and versions

Rayaflow is maintained on a best-effort basis. There is no uptime guarantee and no promised support response time. Only the latest `main` branch is supported; see `SECURITY.md` for the supported-versions policy and how to report a security problem. Contributions are welcome under the terms in `CONTRIBUTING.md`.
