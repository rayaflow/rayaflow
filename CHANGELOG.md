# Changelog

## v1.3.3 — 16 December 2026

Site copy, after the six-hourly review read the live page as a developer seeing it
for the first time.

- **The FAQ no longer says the SDK reads once at load.** That was true until v1.3.1
  and false after it: the browser SDK re-reads when the tab comes back into view.
  Corrected in the visible FAQ and in the FAQPage JSON-LD, so the structured data
  does not keep publishing the old claim to search engines.
- **The install section documents what the SDK actually does**: refresh on tab
  return, `data-refresh="SECONDS"` / `data-refresh="0"` / `Rayaflow.refresh()`, the
  3-second timeout with one retry and `data-timeout`, and what `Rayaflow.status()`
  values mean.
- **The limits list names the backup and the paging**: `GET /api/admin/export`, and
  `limit` / `before` / `hasMore` / `nextBefore` on the change log. Both shipped in
  v1.3.0 and neither was on the page, so "can I back this up?" had no answer there.
- **The admin API's same-origin rule is stated.** v1.3.0 dropped wildcard CORS; the
  page did not say so, and a developer planning a separate admin UI would have found
  out the hard way.

No worker behaviour changed: the only worker diff is the version string.

## v1.3.2 — 16 December 2026

A defect that the v1.3.1 verification found on the live Worker.

- **The SDK no longer gives up on a cold start.** Its default timeout was 1500 ms and
  a cold Worker start measured 1606 ms on the live worker, so the first visit of the
  day could time out and show every flag off. That is the safe direction, but it is
  wrong: a page that should have shown a feature did not. The default is now 3000 ms,
  and a failed or timed-out read is retried once before the SDK falls back to the
  cache. `data-timeout` still overrides the timeout.

## v1.3.1 — 16 December 2026

One P2 finding from the audit: the SDK went stale in an open tab.

- **The browser SDK refreshes.** It read once at load and never again, so a flag
  changed while a tab sat open stayed stale for the whole session: a page left open
  overnight kept yesterday's answer. It now re-reads when the tab comes back into
  view, at most once a minute. `data-refresh="SECONDS"` polls instead (minimum 30),
  `data-refresh="0"` turns both off, and `Rayaflow.refresh()` asks right now. The
  fail-safe rules are unchanged: a failed refresh falls back to the cached answer, and
  nothing turns a flag on that the server did not say was on.
- **The SDK's network paths are tested**, not just the snapshot path: the live answer,
  the cache being written, the cache being served when the network fails, the minute
  gate on refresh, and `data-refresh="0"` leaving no listener behind.

## v1.3.0 — 16 December 2026

Three of the audit's P1 and P2 findings, in both runtimes. No breaking changes.

- **The change log pages.** `GET /api/admin/changelog` now takes `limit` (1-200,
  default 50) and `before` (the `at` of the oldest entry you already have) and
  answers `{entries, total, hasMore, nextBefore}`. It used to return the last 100 of
  a 200-entry log with no way to reach the rest, so anything older than 100 entries
  was invisible. The dashboard shows "اعرض الأقدم" while there is more.
- **Backups exist.** `GET /api/admin/export` returns both environments and the
  change log as one JSON file with `Content-Disposition: attachment`, and the
  dashboard has a "نزّل نسخة" button. This closes the audit's "no backup of the KV
  value" finding on the read side; restore is still a manual write, and the README
  says so.
- **The admin API is same-origin only.** Both runtimes answered admin requests with
  `Access-Control-Allow-Origin: *`, so any page could drive the admin API if it ever
  got hold of a token. Admin responses and their preflights now carry no CORS
  headers at all; the public endpoints keep `*`.
- **Tests for all three**, in the Node server suite and the Worker suite.

## v1.2.4 — 16 December 2026

A copy fix on the site, plus the version bump so the tag, the worker and the site
agree. No behaviour change.

- **The site no longer claims two features are missing.** Both language blocks said
  "no audit log and no separate staging and production environments", a leftover from
  before v1.1.0, on a page that describes both three paragraphs earlier. Replaced with
  the limits that are true today: the change log keeps the last 200 entries, there is
  one admin token with no roles and no separate projects, and on the Cloudflare build
  every write goes through one KV key, so one write per second and a thousand a day.
- **The public API is described accurately.** The English block called `/api/flags` and
  `/api/config` "two endpoints"; `/api/evaluate` and `/api/health` are public too and
  are now named.

## v1.2.3 — 16 December 2026

Four fixes from a phone-width review. No new features.

- **Named-list membership is case-insensitive.** `SARA@EXAMPLE.COM` read
  `not-in-list` against a list holding `sara@example.com`, so a user whose
  address arrived capitalised from a phone keyboard was locked out of a feature
  they were named for. Membership now compares lowercased on both sides, in the
  shared engine, the Worker and the SDK. Percent bucketing is untouched and
  stays case-sensitive, so nobody moves bucket.
- **The dashboard no longer overflows on a phone.** `main` is a grid with one
  implicit `auto` track, so the widest card's min-content set the page width: at
  375 px every card rendered 743 px and the page scrolled sideways, cutting the
  start of every card. `grid-template-columns: minmax(0, 1fr)` pins the track to
  the viewport.
- **The header and the change log fit narrow screens.** The environment selector
  was clipped to 63 px at 375 px (it showed `ction`), so the bar wraps and the
  select keeps a 120 px minimum. Log rows wrap instead of breaking flag keys
  mid-word.
- **The promote result clears.** `اتنشر: …` stayed on screen after the promoted
  flag was deleted and after switching environments. It is cleared on both.

## v1.2.2 — 16 December 2026

Four fixes from the product audit. No new features.

- **An unknown environment is now a 400.** `?env=qa` (or `?env=../../etc`) used
  to fall back to production, so a typo in a client's configuration silently
  served production flags. The response names the valid environments. Leaving
  `env` out still means production.
- **A percent outside 0-100 is refused.** `clean()` clamped 999 to 100, so the
  typo was stored as a valid rollout and `validate()` never saw the original
  number. The raw number is kept and anything that is not a finite 0-100 is a
  400, in both runtimes.
- **The Worker refuses an oversized admin body.** `request.json()` buffered
  whatever arrived; a 200 KB POST was accepted while the Node server refused the
  same request at 100 KB. The Worker now checks the declared length and the text
  with the same 100 KB ceiling and answers 400 `body too large`.
- **Every change-log entry carries an actor and an address.** The client may name
  itself with `X-Rayaflow-Actor` (the dashboard sends `dashboard`); otherwise the
  entry records the credential, `admin-token`. The address comes from the socket
  on Node and from `CF-Connecting-IP` on the Worker. A claimed name is a claim,
  not proof: real per-user identity needs accounts, which is the D1 migration.

Tests: 74 in `test.mjs`, 34 in `worker/test-worker.mjs`, 7 in the Node package,
6 in the Python package.

## v1.2.1 — 16 December 2026

Fixes from a fresh external review of v1.2.0. No new features.

- **Data loss:** a stored configuration that exists but cannot be parsed is now a
  storage failure, not an empty configuration. The Worker answers
  `500 storage-unreadable` and refuses writes, instead of letting the next write
  persist an empty config over the real one. The Node server already failed
  loudly; both now behave the same way.
- **Data loss:** the Node server persists the next state to disk before making it
  the live state. A failed write can no longer leave the process serving data
  that was never stored.
- **Lost updates:** the Node PATCH handler reads the request body before looking
  up the flag, so two concurrent writes can no longer both hold the flag as it
  was before either of them ran.
- **Caching:** the public ETag now covers the evaluation context (user, country,
  plan, version) as well as the configuration. Two different users can no longer
  share a 304 for different answers.
- **Admin API:** the admin flag view and the change log now include a flag's
  `targeting`, so an administrator can see and audit targeting rules.
- **Request size:** the Node body reader stops accumulating once a request is over
  100 KB instead of reading the rest into memory.

Known limitation, documented rather than changed: a snapshot exported from
`GET /api/config` cannot evaluate `list` flags, because that endpoint
deliberately never includes user ids. Use the admin export or a hand-written
snapshot for named-user flags.

Tests: 66 in `test.mjs`, 31 in `worker/test-worker.mjs`, 7 in the Node package,
6 in the Python package.

## v1.2.0 — 16 December 2026

Optimistic concurrency on the admin API: two people editing the same flag at the
same moment can no longer lose an update silently.

- **Every flag carries `rev`**, starting at 1 and incremented on every write that
  touches it (update, promote onto it, and its own creation). `rev` is returned by
  the admin flag list, so a client always has the value it read.
- **A write must carry the revision it read**: `body.rev` on `PATCH`, `?rev=` on
  `DELETE`, or an `If-Match` header on either. No revision is `428 rev required`
  with the current flag in the body.
- **A stale revision is `409 conflict`** with a message the dashboard shows and
  the current flag, so the client can reload instead of overwriting.
- **The dashboard** sends the revision with every save and delete. On 409 it says
  someone else changed the flag, reloads the list and does not retry, so the
  newer value survives.
- **The Worker** now serialises admin writes inside an isolate with a promise
  chain, so the read-check-write of one request cannot interleave with another.
  Workers KV still has no compare-and-swap across isolates: the revision check
  closes the lost update between two requests that hit the same isolate, and the
  README says plainly that a cross-isolate race is still possible.
- **The Node server** is single-process and serialises its own writes, so the
  revision check makes lost updates impossible there.

Tests: 61 in `test.mjs`, 28 in `worker/test-worker.mjs`, 7 in the Node package,
6 in the Python package. The lost-update test fires two writes from the same
revision concurrently and asserts that exactly one wins in both runtimes.

## v1.1.0 — 16 December 2026

Environments and a change log.

- **Environments.** A configuration now holds `production` and `staging`
  separately. Every endpoint takes `?env=staging` (default `production`):
  `GET /api/flags`, `GET /api/config`, `GET /api/evaluate`, and the admin
  endpoints. A flag created in staging does not exist in production until you
  promote it. An unknown `env` falls back to production rather than guessing.
- **Promote.** `POST /api/admin/promote` with `{"from":"staging","to":"production"}`
  copies every flag (or just `{"keys":["a","b"]}`) from one environment to the
  other, overwriting by key. Same environment on both sides is refused with 400.
- **Change log.** Every create, update, delete and promote appends an entry
  (`at`, `env`, `action`, `key`, `before`, `after`) to an append-only list capped
  at 200 entries. Read it at `GET /api/admin/changelog` (optionally `?env=`),
  newest first, or in the dashboard panel.
- **SDKs.** `env` is a first-class option: `data-env` on the script tag,
  `env` in the Node and Python clients. It is only sent when it is not
  production, so existing integrations keep their request shape.
- **Dashboard.** Environment picker in the header, a promote button while you are
  in staging, and a change-log panel.
- **Migration.** A v1.0.x store with a flat `flags` array is read as the
  production environment and rewritten in the new shape on the next save.

Tests: 55 in `test.mjs`, 27 in `worker/test-worker.mjs`, 7 in the Node package,
6 in the Python package.

## v1.0.1 — 16 December 2026

Fixes from an external code and dashboard review. No new features.

- **Security:** the dashboard no longer keeps the admin token in localStorage. It
  lives in memory for the page session, so a reload asks for it again. Anything in
  localStorage is readable by any script that ever runs on that origin.
- **Security:** the dashboard is now served with a Content-Security-Policy
  (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`),
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: no-referrer`.
- **Security:** the Node server no longer prints the admin token on startup. It
  says where the token came from instead.
- **Data safety:** a corrupt or unreadable flags file no longer resets to an empty
  configuration. The server exits with a message and writes nothing, so a corrupt
  file cannot be overwritten with an empty one.
- **Public API:** a per-IP rate limit of 120 requests a minute, answering 429 with
  `Retry-After`. On the Worker it is per isolate and overridable with a
  `RATE_LIMIT` variable.
- **Public API:** explicit maximums on the evaluation context, refused with 400
  instead of truncated: user 256 characters, country 3, plan 128, version 32.
- **Admin API:** a body that is not a JSON object (`null`, an array, a string) is
  a 400 instead of a 500.
- Documented the read-modify-write limitation of admin writes in the README, with
  what a self-hoster should do about it.

Tests: 47 in `test.mjs`, 23 in `worker/test-worker.mjs`, 7 in the Node package,
6 in the Python package.

## v1.0.0 — 16 December 2026

First release. Small on purpose: one config, one storage location, three SDKs.

**What it does**

- Flags in four shapes: on for everyone, off for everyone, a percentage rollout,
  and a named list of users. Percentage bucketing is
  `hash32(key + ':' + user) % 100 < percent`, computed the same way in the server,
  the Worker and the browser SDK, so a user keeps their bucket everywhere.
- Property targeting: `countries` (ISO codes), `plans`, and `minVersion` /
  `maxVersion` with numeric comparison (`1.10` is above `1.9`). Targeting is
  checked before the flag state, so a percentage rollout only reaches the users
  the targeting admits. `reason()` explains a miss as `country-miss`, `plan-miss`
  or `version-miss`.
- Two ways to run the same code: a Cloudflare Worker backed by Workers KV, or one
  Node process reading and writing a JSON file.
- Public read API: `GET /api/flags?user=ID&country=EG&plan=pro&version=2.4`
  returns resolved booleans, `GET /api/config` returns the raw configuration,
  `GET /api/health` returns a liveness answer. No account needed to read.
- Admin API behind `Authorization: Bearer <ADMIN_TOKEN>` for create, update and
  delete, plus a static dashboard served from the same origin.
- SDKs: browser (`sdk.js`, one script tag, snapshot mode for offline demos),
  Node (`packages/node`) and Python (`packages/python`, standard library only).
  All three fail safe: a flag reads `false` until an answer arrives, keeps the
  last good answer for 24 hours, then falls back to `false`.
- Tests: 42 in `test.mjs` (engine, SDK snapshot, live server over HTTP),
  17 in `worker/test-worker.mjs` (Worker against a stubbed KV, engine parity),
  7 in the Node package, 6 in the Python package.

**What it deliberately does not do**

- No audit log, no approvals, no separate staging and production environments
  inside the service. Run two deployments if you need two environments.
- No experiment analytics, no metrics, no dashboards beyond the flag list.
- No targeting by arbitrary attributes, no segment builder, no user database.
- No rate limiting of its own: put it behind your edge or a proxy if you need it.
- No uptime guarantee, no support contract, no multi-region write.
- `GET /api/config` is public on purpose. Do not put secrets in the configuration,
  and know that named-user lists are readable by anyone who asks.
- A cached `on` answer can survive a network outage for up to 24 hours, so this is
  not an instant emergency kill switch when the client cannot reach the API.

**Known limits**

- Workers KV propagation means a flag change can take 45 to 60 seconds to appear
  on the hosted Worker. The Node mode is immediate.
- The hosted API is a demo deployment, not a service with a support promise.
- Admin writes are read-modify-write. On the Worker that means two people editing at the
  same moment can lose one of the two updates (KV has no compare-and-swap). Edit from one
  tab, or run the Node mode if you need concurrent writes.
- The flag list, including named users and targeting rules, is readable by anyone who asks
  for `GET /api/config`. None of it is an access control.
