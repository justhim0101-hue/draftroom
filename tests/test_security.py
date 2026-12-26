import json
import tempfile
import threading
import unittest
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import mailing
import server


class SecurityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_data, self.old_db = server.DATA, server.DB
        server.DATA = Path(self.temp.name)
        server.DB = server.DATA / "test.sqlite3"
        server.initialize()
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), partial(server.Handler, directory=str(server.STATIC)))
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.http.server_address[1]}"
        self.mail = patch.object(mailing, "send_mail", return_value=True)
        self.send = self.mail.start()

    def tearDown(self):
        self.mail.stop()
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        server.DATA, server.DB = self.old_data, self.old_db
        server.platform_app.DB = self.old_db
        self.temp.cleanup()

    def request(self, path, data=None, headers=None):
        body = None if data is None else json.dumps(data).encode()
        request = Request(self.base + path, data=body, headers=headers or {})
        try:
            with urlopen(request) as response:
                raw = response.read()
                parsed = (json.loads(raw) if raw and response.headers.get_content_type() == "application/json" else raw)
                return response.status, parsed, response.headers
        except HTTPError as error:
            raw = error.read()
            is_json = error.headers and error.headers.get_content_type() == "application/json"
            parsed = json.loads(raw) if raw and is_json else raw
            error.close()
            return error.code, parsed, error.headers

    def post(self, route, data, headers=None):
        merged = {"Content-Type": "application/json"}
        merged.update(headers or {})
        return self.request("/api/platform?route=" + route, data, merged)

    def test_security_headers_on_pages_and_api(self):
        status, _, headers = self.request("/")
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        status, _, headers = self.request("/api/platform?route=bootstrap")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Security-Policy"], "default-src 'none'; frame-ancestors 'none'")

    def test_post_requires_json_and_same_origin(self):
        form = Request(self.base + "/api/platform?route=newsletter/subscribe",
                       data=b"email=reader%40example.com&consent=on",
                       headers={"Content-Type": "application/x-www-form-urlencoded"})
        try:
            urlopen(form)
            self.fail("form content type was accepted")
        except HTTPError as error:
            error.close()
            self.assertEqual(error.code, 415)
        status, _, _ = self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"},
                                 {"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        status, _, _ = self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"},
                                 {"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)
        status, _, _ = self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"},
                                 {"Origin": self.base})
        self.assertEqual(status, 200)

    def test_unsubscribe_is_rate_limited(self):
        for _ in range(20):
            status, _, _ = self.post("newsletter/unsubscribe", {"token": "not-a-real-token"})
            self.assertEqual(status, 200)
        status, body, headers = self.post("newsletter/unsubscribe", {"token": "not-a-real-token"})
        self.assertEqual(status, 429)
        self.assertIn("too many", body["message"].lower())
        self.assertGreater(int(headers["Retry-After"]), 0)

    def test_duplicate_responses_do_not_reveal_registration(self):
        application = {"name": "Sample Creative", "email": "sample@example.com", "discipline": "Design",
                       "phone": "+12345678901", "reason": "Share work", "journey": "Learn",
                       "consent": "on", "commitment": "on"}
        with patch.object(mailing, "mail_ready", return_value=True):
            first = self.post("join", application)
            second = self.post("join", application)
            self.assertEqual(first[0], 200)
            self.assertEqual(first[1]["message"], second[1]["message"])
            self.assertEqual(self.send.call_count, 1)
            first = self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"})
            second = self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"})
            self.assertEqual(first[1]["message"], second[1]["message"])
            self.assertEqual(self.send.call_count, 2)


if __name__ == "__main__":
    unittest.main()
