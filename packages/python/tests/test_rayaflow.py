import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from rayaflow import Rayaflow  # noqa: E402


class Handler(BaseHTTPRequestHandler):
    flags = {"a": True, "b": False}
    fail = False
    calls = 0

    def do_GET(self):  # noqa: N802
        type(self).calls += 1
        if type(self).fail:
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b"boom")
            return
        body = json.dumps({"user": "u_1", "flags": type(self).flags}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class RayaflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        cls.host = "http://127.0.0.1:%d" % cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        Handler.flags = {"a": True, "b": False}
        Handler.fail = False
        Handler.calls = 0

    def test_live_reads_the_map(self):
        rf = Rayaflow(host=self.host, user="u_1")
        rf.ready()
        self.assertEqual(rf.status(), "live")
        self.assertTrue(rf.is_on("a"))
        self.assertFalse(rf.is_on("b"))
        self.assertEqual(rf.all(), {"a": True, "b": False})

    def test_unknown_flag_falls_back(self):
        rf = Rayaflow(host=self.host, user="u_1")
        rf.ready()
        self.assertFalse(rf.is_on("missing"))
        self.assertTrue(rf.is_on("missing", True))

    def test_server_down_and_nothing_cached(self):
        rf = Rayaflow(host="http://127.0.0.1:9", user="u_1", timeout=0.3)
        rf.ready()
        self.assertEqual(rf.status(), "offline-empty")
        self.assertFalse(rf.is_on("a"))
        self.assertEqual(rf.all(), {})

    def test_later_failure_keeps_last_map(self):
        rf = Rayaflow(host=self.host, user="u_1", cache_ttl=0)
        rf.ready()
        self.assertTrue(rf.is_on("a"))
        Handler.fail = True
        rf.reset()
        rf.ready()
        self.assertEqual(rf.status(), "offline")
        self.assertTrue(rf.is_on("a"))

    def test_cache_window_skips_the_second_call(self):
        rf = Rayaflow(host=self.host, user="u_1", cache_ttl=60)
        rf.ready()
        rf.reset()
        rf.ready()
        self.assertEqual(rf.status(), "cached")
        self.assertEqual(Handler.calls, 1)

    def test_missing_arguments_are_refused(self):
        with self.assertRaises(ValueError):
            Rayaflow(host="", user="u_1")
        with self.assertRaises(ValueError):
            Rayaflow(host="http://x", user="")


if __name__ == "__main__":
    unittest.main(verbosity=2)
