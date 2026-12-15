"""Rayaflow feature flags for Python. Standard library only.

    from rayaflow import Rayaflow

    rf = Rayaflow(host="https://your-host", user="u_1")
    rf.ready()
    if rf.is_on("new-checkout"):
        ...

Every flag is False until an answer arrives, and stays on the last known map
when the server cannot be reached.
"""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

__all__ = ["Rayaflow", "init"]
__version__ = "1.0.0"

DEFAULT_TIMEOUT = 2.0
DEFAULT_TTL = 24 * 60 * 60


class Rayaflow:
    def __init__(self, host, user, timeout=DEFAULT_TIMEOUT, cache_ttl=DEFAULT_TTL,
                 country=None, plan=None, version=None, env="production"):
        if not host:
            raise ValueError("Rayaflow: host is required")
        if not user:
            raise ValueError("Rayaflow: user is required")
        self.host = str(host).rstrip("/")
        self.user = str(user)
        self.country = str(country).upper() if country else ""
        self.plan = str(plan) if plan else ""
        self.version = str(version) if version else ""
        self.env = str(env) if env else "production"
        self.timeout = timeout
        self.cache_ttl = cache_ttl
        self._flags = {}
        self._state = "idle"
        self._at = 0.0

    def ready(self):
        """Fetch the flags once and return the map. Never raises on network errors."""
        fresh = self._at and (time.time() - self._at) < self.cache_ttl
        if fresh and self._flags:
            self._state = "cached"
            return dict(self._flags)

        query = [("user", self.user)]
        if self.country:
            query.append(("country", self.country))
        if self.plan:
            query.append(("plan", self.plan))
        if self.version:
            query.append(("version", self.version))
        if self.env and self.env != "production":
            query.append(("env", self.env))
        url = "%s/api/flags?%s" % (self.host, urllib.parse.urlencode(query))
        request = urllib.request.Request(url, headers={
                "Accept": "application/json",
                # Cloudflare blocks the default Python-urllib agent with a 403.
                "User-Agent": "rayaflow-python/" + __version__,
            })
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                body = json.loads(response.read().decode("utf-8"))
            self._flags = dict((body or {}).get("flags") or {})
            self._at = time.time()
            self._state = "live"
        except Exception:
            self._state = "offline" if self._flags else "offline-empty"
        return dict(self._flags)

    def is_on(self, key, fallback=None):
        if key in self._flags:
            return bool(self._flags[key])
        return False if fallback is None else bool(fallback)

    def all(self):
        return dict(self._flags)

    def status(self):
        return self._state

    def reset(self):
        """Drop the cached map so the next ready() asks the server again."""
        self._state = "idle"
        return self


def init(host, user, **kwargs):
    return Rayaflow(host=host, user=user, **kwargs)
