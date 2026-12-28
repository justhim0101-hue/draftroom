import json
import re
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


class FeatureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_data, self.old_db = server.DATA, server.DB
        server.DATA = Path(self.temp.name)
        server.DB = server.DATA / "features.sqlite3"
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
                return response.status, json.loads(raw) if raw else {}, response.headers
        except HTTPError as error:
            raw = error.read()
            parsed = json.loads(raw) if raw else {}
            error.close()
            return error.code, parsed, error.headers

    def post(self, route, data, headers=None):
        merged = {"Content-Type": "application/json"}
        merged.update(headers or {})
        return self.request("/api/platform?route=" + route, data, merged)

    def get(self, route, cookie=None):
        headers = {"Cookie": cookie} if cookie else {}
        return self.request("/api/platform?route=" + route, headers=headers)

    def add_account(self, name, email, password, role="member"):
        with server.platform_app.database() as connection:
            connection.execute("INSERT INTO accounts (email,name,password,role,discipline) VALUES (?,?,?,?,?)",
                               (email,name,server.platform_app.password_hash(password),role,"Design"))

    def login_cookie(self, email, password):
        status, _, headers = self.post("login", {"email": email, "password": password})
        self.assertEqual(status, 200)
        return headers.get("Set-Cookie").split(";", 1)[0]

    def test_application_without_email_consent_does_not_subscribe(self):
        payload = {"name":"Applicant One","email":"applicant@example.com","discipline":"Design",
                   "phone":"","portfolio":"","reason":"Grow my practice","journey":"Early career"}
        with patch.object(mailing, "mail_ready", return_value=True):
            status, result, _ = self.post("join", payload)
        self.assertEqual(status, 200)
        self.assertIn("administrator will review", result["message"])
        self.assertEqual(self.send.call_count, 0)
        with server.platform_app.database() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM dr_subscribers").fetchone()[0], 0)

    def test_password_reset_is_single_use_and_revokes_sessions(self):
        email, password = "member@example.com", "old-password-123"
        self.add_account("Member One", email, password)
        cookie = self.login_cookie(email, password)
        with patch.object(mailing, "mail_ready", return_value=True):
            status, result, _ = self.post("password-reset/request", {"email": email})
        self.assertEqual(status, 200)
        self.assertIn("If an account matches", result["message"])
        email_body = self.send.call_args.args[2]
        token = re.search(r"#reset=([A-Za-z0-9_-]+)", email_body).group(1)
        status, result, _ = self.post("password-reset/complete", {"token": token, "password":"new-password-456"})
        self.assertEqual(status, 200)
        self.assertEqual(self.get("member", cookie)[0], 401)
        status, _, _ = self.post("password-reset/complete", {"token": token, "password":"another-password-789"})
        self.assertEqual(status, 400)
        self.assertEqual(self.login_cookie(email, "new-password-456").split("=", 1)[0], "draftroom_session")

    def test_mentor_assignment_and_delegated_attendance(self):
        self.add_account("Admin One", "admin@example.com", "admin-password-123", "admin")
        self.add_account("Checker One", "checker@example.com", "checker-password-123")
        admin_cookie = self.login_cookie("admin@example.com", "admin-password-123")
        headers = {"Cookie": admin_cookie}
        _, mentor_one, _ = self.post("admin/mentor", {"name":"Mentor One","email":"mentor1@example.com","focus":"Design"}, headers)
        _, mentor_two, _ = self.post("admin/mentor", {"name":"Mentor Two","email":"mentor2@example.com","focus":"Film"}, headers)
        with server.platform_app.database() as connection:
            mentor_ids = [row[0] for row in connection.execute("SELECT id FROM mentors ORDER BY id")]
        status, _, _ = self.post("admin/session", {"title":"Portfolio review","starts_at":"2026-12-30T15:00",
            "mode":"online","meeting_url":"https://meet.example/session","location":""}, headers)
        self.assertEqual(status, 200)
        with server.platform_app.database() as connection:
            session_id = connection.execute("SELECT id FROM event_sessions WHERE title='Portfolio review'").fetchone()[0]
        status, _, _ = self.post("admin/session/mentors", {"session_id":session_id,"mentor_ids":mentor_ids}, headers)
        self.assertEqual(status, 200)
        with server.platform_app.database() as connection:
            first_attendance = connection.execute("SELECT id FROM mentor_event_attendance WHERE mentor_id=?", (mentor_ids[0],)).fetchone()[0]
        self.assertEqual(self.post("attendance/mark", {"attendance_id":first_attendance,"status":"present"}, headers)[0], 200)
        self.assertEqual(self.post("admin/attendance-access", {"account_id":2,"enabled":True}, headers)[0], 200)
        checker_cookie = self.login_cookie("checker@example.com", "checker-password-123")
        status, data, _ = self.get("attendance", checker_cookie)
        self.assertEqual(status, 200)
        self.assertEqual(len(data["attendance"]), 2)
        self.assertEqual(self.get("admin", checker_cookie)[0], 403)
        self.assertEqual(self.post("admin/session/mentors", {"session_id":session_id,"mentor_ids":mentor_ids}, headers)[0], 200)
        with server.platform_app.database() as connection:
            self.assertEqual(connection.execute("SELECT status FROM mentor_event_attendance WHERE id=?", (first_attendance,)).fetchone()[0], "present")
        second = next(row["id"] for row in data["attendance"] if row["mentor_email"] == "mentor2@example.com")
        status, _, _ = self.post("attendance/mark", {"attendance_id":second,"status":"absent"}, {"Cookie":checker_cookie})
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()
