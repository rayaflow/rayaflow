# Rayaflow for Python

Feature flags from your own Rayaflow server. Standard library only, Python 3.8+.

```bash
pip install rayaflow
```

```python
from rayaflow import Rayaflow

rf = Rayaflow(host="https://your-host", user="u_1")
rf.ready()

if rf.is_on("new-checkout"):
    ...
```

## What it does

- One request per client: `GET /api/flags?user=ID`.
- `is_on(key, fallback=None)` returns the flag, or your fallback when the flag is unknown. With no fallback an unknown flag is `False`.
- Every flag is `False` until an answer arrives, so a cold start never opens a feature by accident.
- If the server cannot be reached, the last known map stays and keeps answering. With nothing cached, everything is `False`.
- `reset()` drops the cached map, so the next `ready()` asks the server again.

## Status values

| status | meaning |
|---|---|
| `live` | the map came from the server in this call |
| `cached` | still inside `cache_ttl` (default 24h), no request made |
| `offline` | the request failed, answering from the last known map |
| `offline-empty` | the request failed and nothing was cached, every flag is `False` |

Options: `host`, `user`, `timeout` (default 2s), `cache_ttl` (default 24h).

The client sends `User-Agent: rayaflow-python/<version>`; Cloudflare answers `403` to the default Python agent, so do not strip it.

## Tests

```bash
cd packages/python && python3 -m unittest discover -s tests -v
```
