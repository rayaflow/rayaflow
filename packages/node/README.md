# Rayaflow for Node

Feature flags from your own Rayaflow server. Zero dependencies, Node 18+.

```bash
npm install rayaflow
```

```js
const { init } = require('rayaflow');   // or: import { init } from 'rayaflow'

const rf = init({ host: 'https://your-host', user: 'u_1' });
await rf.ready();

if (rf.isOn('new-checkout')) {
  // the flag is on for u_1
}
```

## What it does

- One request per process: `GET /api/flags?user=ID`.
- `isOn(key, fallback)` returns the flag, or your fallback when the flag is unknown. With no fallback an unknown flag is `false`.
- Every flag is `false` until an answer arrives, so a cold start never opens a feature by accident.
- If the server cannot be reached, the last known map stays in memory and keeps answering. With nothing cached, everything is `false`.
- `reset()` drops the cached map, so the next `ready()` asks the server again.

## Status values

| status | meaning |
|---|---|
| `live` | the map came from the server in this call |
| `cached` | still inside `cacheTtlMs` (default 24h), no request made |
| `offline` | the request failed, answering from the last known map |
| `offline-empty` | the request failed and nothing was cached, every flag is `false` |

Options: `host`, `user`, `timeoutMs` (default 2000), `cacheTtlMs` (default 24h).

## Tests

```bash
cd packages/node && node --test
```
