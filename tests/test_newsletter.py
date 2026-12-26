import json
import tempfile
import threading
import unittest
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request, urlopen

import mailing
import server


class NewsletterTests(unittest.TestCase):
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

    def post(self, route, data):
        request = Request(self.base + "/api/platform?route=" + route,
                          data=json.dumps(data).encode(), headers={"Content-Type": "application/json"})
        with urlopen(request) as response:
            return json.load(response)

    def test_waitlist_newsletter_and_launch(self):
        self.post("join", {"name": "Sample Creative", "email": "sample@example.com", "discipline": "Design",
                           "phone": "+12345678901", "reason": "Share work", "journey": "Learn",
                           "consent": "on", "commitment": "on"})
        self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"})
        self.post("newsletter/subscribe", {"email": "reader@example.com", "consent": "on"})
        self.assertEqual(self.send.call_count, 2)
        with server.platform_app.database() as connection:
            token = connection.execute("SELECT unsubscribe_token FROM dr_subscribers WHERE email=?",
                                       ("reader@example.com",)).fetchone()[0]
        self.post("newsletter/unsubscribe", {"token": token})
        with patch.object(mailing, "mail_ready", return_value=True):
            with server.platform_app.database() as connection:
                first = mailing.launch_batch(connection, self.base, "Launch", "We are live")
                second = mailing.launch_batch(connection, self.base, "Launch", "We are live")
        self.assertEqual(first, {"sent": 1, "failed": 0, "remaining": 0})
        self.assertEqual(second, {"sent": 0, "failed": 0, "remaining": 0})


if __name__ == "__main__":
    unittest.main()
