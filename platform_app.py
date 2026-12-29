"""DraftRoom's local membership application and content workflows."""
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import sqlite3
import mailing
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from http.cookies import SimpleCookie
from urllib.parse import urlsplit, parse_qs

DB = None
DUMMY_PASSWORD_HASH = None
KINDS = {"discussion", "announcement", "promotion"}
CONTENT_TYPES = {"homepage", "learning", "events", "collaboration", "agency"}
EVENT_SEEDS = [
    ("Creative Webinar 1.0", "Creative Webinar 1.0 explored “The Future of Creativity: Adapting, Innovation and Thriving in a New Era.” Hosted on Google Meet, the session featured Oluwaferanmi Famawode and Ayodele Balogun, powered by the Global Impact Hub and Design With Vector.", "2025-10-18", "/assets/events/creative-webinar-1.jpeg"),
    ("Creatives Webinar 2.0", "Creatives Webinar 2.0, themed “From Ideas to Impact,” took place on Google Meet. Balogun Ayodele, Oluwaferanmi Famawode, Ojindamola Tosan Okubajo and Ayodeji Emmanuel Abejide shared practical insights on turning creative ideas into lasting impact.", "2026-02-28", "/assets/events/creatives-webinar-2.jpeg"),
    ("Creating Without Limits", "Creating Without Limits brought the DraftRoom community together. Convener Balogun Ayodele joined Osunmakinde Oluwanimilo and Oluwaferanmi Famawode for a session on pushing past creative boundaries and building work without limits.", "2026-05-30", "/assets/events/creating-without-limits.jpeg")
]


def now():
    return datetime.now(timezone.utc)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(password):
    salt = secrets.token_hex(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 600000).hex()
    return salt + ":" + key


def password_matches(password, stored):
    try:
        salt, expected = stored.split(":")
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 600000).hex()
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


@contextmanager
def database():
    with closing(sqlite3.connect(DB, timeout=15)) as connection:
        connection.row_factory = sqlite3.Row
        with connection:
            yield connection


def configure(path):
    global DB
    DB = path
    with database() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS accounts (
          id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
          password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', discipline TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS invites (
          token TEXT PRIMARY KEY, application_id INTEGER NOT NULL, expires TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS posts (
          id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL, kind TEXT NOT NULL,
          title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS portfolios (
          account_id INTEGER PRIMARY KEY, bio TEXT NOT NULL, skills TEXT NOT NULL,
          link TEXT NOT NULL, avatar_url TEXT NOT NULL DEFAULT '', projects TEXT NOT NULL, recommended INTEGER NOT NULL DEFAULT 0,
          updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS content (
          id INTEGER PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL,
          body TEXT NOT NULL, link TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0,
          event_date TEXT, image_url TEXT NOT NULL DEFAULT '',
          updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS password_resets (
          token TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mentors (
          id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
          focus TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS event_sessions (
          id INTEGER PRIMARY KEY, title TEXT NOT NULL, event_id INTEGER,
          starts_at TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('online','in-person')),
          meeting_url TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS mentor_event_attendance (
          id INTEGER PRIMARY KEY, mentor_id INTEGER NOT NULL REFERENCES mentors(id) ON DELETE CASCADE,
          session_id INTEGER NOT NULL REFERENCES event_sessions(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','present','absent')),
          confirmed_by INTEGER REFERENCES accounts(id) ON DELETE SET NULL, confirmed_at TEXT,
          UNIQUE(mentor_id,session_id)
        );
        CREATE TABLE IF NOT EXISTS dr_subscribers (
          email TEXT PRIMARY KEY, unsubscribe_token TEXT UNIQUE NOT NULL, source TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1, subscribed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          launch_state TEXT NOT NULL DEFAULT 'pending'
        );
        CREATE TABLE IF NOT EXISTS dr_rate_limits (
          bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, reset_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dr_post_attachments (
          id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('photo','video','link')),
          url TEXT NOT NULL, alt_text TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dr_post_comments (
          id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL,
          author_id INTEGER NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dr_post_likes (
          id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL,
          author_id INTEGER NOT NULL, created TEXT NOT NULL,
          UNIQUE(post_id, author_id)
        );
        CREATE TABLE IF NOT EXISTS dr_post_shares (
          id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL,
          author_id INTEGER NOT NULL, created TEXT NOT NULL
        );
        """)
        portfolio_columns = {row["name"] for row in c.execute("PRAGMA table_info(portfolios)")}
        if "avatar_url" not in portfolio_columns:
            c.execute("ALTER TABLE portfolios ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''")
        content_columns = {row["name"] for row in c.execute("PRAGMA table_info(content)")}
        if "event_date" not in content_columns:
            c.execute("ALTER TABLE content ADD COLUMN event_date TEXT")
        if "image_url" not in content_columns:
            c.execute("ALTER TABLE content ADD COLUMN image_url TEXT NOT NULL DEFAULT ''")
        if not c.execute("SELECT 1 FROM content WHERE category='events' LIMIT 1").fetchone():
            c.executemany("INSERT INTO content (category,title,body,link,published,event_date,image_url,updated) VALUES ('events',?,?, '',1,?,?,?)",
                          [(title, body, event_date, image_url, now().isoformat()) for title, body, event_date, image_url in EVENT_SEEDS])
        columns = {row["name"] for row in c.execute("PRAGMA table_info(signups)")}
        for name, definition in [
            ("status", "TEXT NOT NULL DEFAULT 'pending'"),
            ("experience", "TEXT DEFAULT ''"), ("interests", "TEXT DEFAULT ''")
        ]:
            if name not in columns:
                c.execute(f"ALTER TABLE signups ADD COLUMN {name} {definition}")


def create_admin(email, name, password):
    email = email.strip().lower()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) or len(password) < 12:
        raise ValueError("Use a valid email and a password of at least 12 characters.")
    with database() as c:
        c.execute("INSERT INTO accounts (email,name,password,role) VALUES (?,?,?,'admin')",
                  (email, name, password_hash(password)))


def safe_link(value):
    if not value:
        return True
    try:
        u = urlsplit(value)
        return len(value) <= 2048 and u.scheme in ("https", "http") and bool(u.hostname)
    except ValueError:
        return False


def send_invite(email, name, link):
    host = os.getenv("SMTP_HOST")
    sender = os.getenv("SMTP_FROM")
    if not host or not sender:
        return False
    message = EmailMessage()
    message["Subject"] = "Your DraftRoom membership invitation"
    message["From"] = sender
    message["To"] = email
    message.set_content(f"Hello {name},\n\nYour DraftRoom application has been approved. "
                        f"Create your account using this link within 7 days:\n{link}\n\nThe DraftRoom")
    try:
        with smtplib.SMTP(host, int(os.getenv("SMTP_PORT", "587")), timeout=15) as smtp:
            smtp.starttls()
            if os.getenv("SMTP_USER"):
                smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
            smtp.send_message(message)
        return True
    except (OSError, smtplib.SMTPException, KeyError, ValueError):
        return False


class PlatformMixin:
    def site_url(self):
        return os.getenv("APP_BASE_URL", f"http://127.0.0.1:{self.server.server_address[1]}").rstrip("/")

    def send_response(self, code, message=None):
        self._security_headers_written = False
        super().send_response(code, message)

    def end_headers(self):
        if not getattr(self, "_security_headers_written", False):
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
            if self.path.startswith("/api/"):
                self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
            else:
                self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; "
                                 "img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; "
                                 "base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
            self._security_headers_written = True
        super().end_headers()

    def same_origin(self):
        if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site":
            return False
        origin = self.headers.get("Origin")
        if not origin:
            return True
        host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "").split(",")[0].strip()
        try:
            return bool(host) and urlsplit(origin).netloc == host
        except ValueError:
            return False

    def client_ip(self):
        raw = (self.headers.get("X-Vercel-Forwarded-For") or self.headers.get("X-Real-IP")
               or self.headers.get("X-Forwarded-For")
               or (self.client_address[0] if self.client_address else "unknown"))
        return str(raw).split(",")[0].strip() or "unknown"

    def rate_limited(self, c, name, limit, window, key=None):
        bucket = digest(f"{key or self.client_ip()}|{name}")
        current = now()
        row = c.execute("SELECT hits, reset_at FROM dr_rate_limits WHERE bucket=?", (bucket,)).fetchone()
        if row:
            try:
                reset_at = datetime.fromisoformat(row["reset_at"])
            except ValueError:
                reset_at = current
            if reset_at <= current:
                hits, reset_at = 1, current + timedelta(seconds=window)
            else:
                hits = row["hits"] + 1
        else:
            hits, reset_at = 1, current + timedelta(seconds=window)
        if secrets.randbelow(100) == 0:
            c.execute("DELETE FROM dr_rate_limits WHERE reset_at < ?", ((current - timedelta(days=1)).isoformat(),))
        if hits > limit:
            return max(1, int((reset_at - current).total_seconds()))
        c.execute("""INSERT INTO dr_rate_limits (bucket,hits,reset_at) VALUES (?,?,?)
          ON CONFLICT(bucket) DO UPDATE SET hits=excluded.hits, reset_at=excluded.reset_at""",
                  (bucket, hits, reset_at.isoformat()))
        return 0

    def rate_reply(self, retry):
        return self.json_reply(429, {"message": "Too many attempts. Please try again shortly."},
                               headers={"Retry-After": str(retry)})

    def json_reply(self, status, data, cookie=None, headers=None):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        if cookie:
            secure = "; Secure" if os.getenv("APP_BASE_URL", "").startswith("https://") else ""
            self.send_header("Set-Cookie", f"draftroom_session={cookie}; Path=/; HttpOnly; SameSite=Lax{secure}"
                             + ("; Max-Age=0" if cookie == "expired" else "; Max-Age=604800"))
        self.end_headers()
        self.wfile.write(body)

    def current_user(self, c):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            token = cookie["draftroom_session"].value
        except (KeyError, ValueError):
            return None
        return c.execute("""SELECT a.id,a.name,a.email,a.role,a.discipline FROM accounts a
          JOIN sessions s ON s.account_id=a.id WHERE s.token=? AND s.expires>?""",
                         (digest(token), now().isoformat())).fetchone()

    def new_session(self, c, account_id):
        token = secrets.token_urlsafe(32)
        c.execute("INSERT INTO sessions VALUES (?,?,?)",
                  (digest(token), account_id, (now() + timedelta(days=7)).isoformat()))
        return token

    def do_GET(self):
        self.map_platform_route()
        if not self.path.startswith("/api/"):
            return super().do_GET()
        path = urlsplit(self.path).path
        with database() as c:
            user = self.current_user(c)
            if path == "/api/bootstrap":
                public_content = [dict(r) for r in c.execute("SELECT * FROM content WHERE published=1 ORDER BY id DESC")]
                public_portfolios = self.portfolio_list(c, public=True)
                return self.json_reply(200, {"user": dict(user) if user else None,
                                             "content": public_content, "portfolios": public_portfolios})
            if not user:
                return self.json_reply(401, {"message": "Please log in first."})
            if path == "/api/member":
                return self.json_reply(200, {"posts": self.post_list(c, user["id"]),
                                             "portfolios": self.portfolio_list(c),
                                             "mine": self.portfolio_list(c, account_id=user["id"])})
            if path == "/api/attendance":
                if user["role"] not in ("admin", "attendance_manager"):
                    return self.json_reply(403, {"message": "Attendance access is required."})
                return self.json_reply(200, self.attendance_data(c))
            if path == "/api/admin":
                if user["role"] != "admin":
                    return self.json_reply(403, {"message": "Administrator access required."})
                applications = [dict(r) for r in c.execute("SELECT * FROM signups ORDER BY id DESC")]
                posts = self.post_list(c, user["id"], all_posts=True)
                content = [dict(r) for r in c.execute("SELECT * FROM content ORDER BY id DESC")]
                mentors = [dict(r) for r in c.execute("SELECT * FROM mentors ORDER BY name")]
                accounts = [dict(r) for r in c.execute("SELECT id,name,email,role FROM accounts WHERE role IN ('member','attendance_manager') ORDER BY name")]
                sessions = [dict(r) for r in c.execute("SELECT s.*,c.title AS event_title FROM event_sessions s LEFT JOIN content c ON c.id=s.event_id ORDER BY s.starts_at DESC")]
                attendance = self.attendance_rows(c)
                return self.json_reply(200, {"applications": applications, "posts": posts,
                                             "portfolios": self.portfolio_list(c), "content": content,
                                             "mentors": mentors, "accounts": accounts, "sessions": sessions, "attendance": attendance,
                                             "stats": {"registrations": len(applications),
                                                       "members": c.execute("SELECT COUNT(*) FROM accounts WHERE role IN ('member','attendance_manager')").fetchone()[0],
                                                       "subscribers": c.execute("SELECT COUNT(*) FROM dr_subscribers WHERE active=1").fetchone()[0]},
                                             "mailReady": mailing.mail_ready()})
        return self.json_reply(404, {"message": "Page not found."})

    @staticmethod
    def attendance_rows(c):
        return [dict(r) for r in c.execute("""SELECT a.*,m.name AS mentor_name,m.email AS mentor_email,
          s.title AS session_title,s.starts_at,s.mode,ac.name AS confirmer_name
          FROM mentor_event_attendance a JOIN mentors m ON m.id=a.mentor_id
          JOIN event_sessions s ON s.id=a.session_id LEFT JOIN accounts ac ON ac.id=a.confirmed_by
          ORDER BY s.starts_at DESC,m.name""")]

    def attendance_data(self, c):
        sessions = [dict(r) for r in c.execute("SELECT s.*,c.title AS event_title FROM event_sessions s LEFT JOIN content c ON c.id=s.event_id ORDER BY s.starts_at DESC")]
        return {"sessions": sessions, "attendance": self.attendance_rows(c)}

    @staticmethod
    def post_list(c, uid, all_posts=False):
        posts = [dict(r) for r in c.execute("""SELECT p.*,a.name AS author,
          (SELECT COUNT(*) FROM dr_post_comments WHERE post_id=p.id) AS comment_count,
          (SELECT COUNT(*) FROM dr_post_likes WHERE post_id=p.id) AS like_count,
          (SELECT COUNT(*) FROM dr_post_shares WHERE post_id=p.id) AS share_count,
          (SELECT COUNT(*) FROM dr_post_likes WHERE post_id=p.id AND author_id=?) AS user_liked
          FROM posts p JOIN accounts a ON a.id=p.author_id
          """ + ("" if all_posts else "WHERE p.status='published' ") + "ORDER BY p.id DESC", (uid,))]
        attachments = {}
        for row in c.execute("SELECT post_id,type,url,alt_text FROM dr_post_attachments ORDER BY id"):
            attachments.setdefault(row[0], []).append({"type": row[1], "url": row[2], "alt_text": row[3]})
        comments = {}
        for row in c.execute("""SELECT cm.post_id,cm.author_id,cm.body,cm.created,a.name AS author_name
          FROM dr_post_comments cm JOIN accounts a ON a.id=cm.author_id ORDER BY cm.id"""):
            comments.setdefault(row[0], []).append({"author_id": row[1], "author_name": row[4],
                                                    "body": row[2], "created": row[3]})
        for p in posts:
            p["attachments"] = attachments.get(p["id"], [])
            p["comments"] = comments.get(p["id"], [])
            p["user_liked"] = bool(p["user_liked"])
        return posts

    @staticmethod
    def portfolio_list(c, public=False, account_id=None):
        query = """SELECT p.*,a.name,a.discipline FROM portfolios p JOIN accounts a ON a.id=p.account_id"""
        args = ()
        if public:
            query += " WHERE p.recommended=1"
        elif account_id is not None:
            query += " WHERE p.account_id=?"
            args = (account_id,)
        rows = []
        for row in c.execute(query + " ORDER BY p.updated DESC", args):
            item = dict(row)
            item["projects"] = json.loads(item["projects"])
            rows.append(item)
        return rows

    def do_POST(self):
        self.map_platform_route()
        path = urlsplit(self.path).path
        if not path.startswith("/api/"):
            return self.json_reply(404, {"message": "Page not found."})
        if not self.same_origin():
            return self.json_reply(403, {"message": "Request origin is not allowed."})
        if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            return self.json_reply(415, {"message": "Unsupported content type."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 750000:
                raise ValueError()
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, UnicodeError):
            return self.json_reply(400, {"message": "Please check your details."})
        with database() as c:
            user = self.current_user(c)
            if path == "/api/join":
                retry = self.rate_limited(c, "join", 10, 600)
                if retry:
                    return self.rate_reply(retry)
                return self.apply(c, data)
            if path == "/api/newsletter/subscribe":
                retry = self.rate_limited(c, "newsletter-subscribe", 10, 600)
                if retry:
                    return self.rate_reply(retry)
                email = str(data.get("email", "")).strip().lower()
                if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) or data.get("consent") not in (True, "on"):
                    return self.json_reply(400, {"message": "Enter a valid email and confirm your subscription."})
                token = mailing.subscribe(c, email, "newsletter")
                if token:
                    mailing.send_mail(email, "Welcome to DraftRoom updates",
                        "You are subscribed to DraftRoom newsletter and launch updates." + mailing.unsubscribe_line(self.site_url(), token))
                receipt = ("Thanks. If this address is new, check your email for confirmation."
                           if mailing.mail_ready() else "Your subscription is recorded.")
                return self.json_reply(200, {"message": receipt})
            if path == "/api/newsletter/unsubscribe":
                retry = self.rate_limited(c, "newsletter-unsubscribe", 20, 600)
                if retry:
                    return self.rate_reply(retry)
                token = str(data.get("token", ""))
                if not token:
                    return self.json_reply(400, {"message": "This unsubscribe link is invalid."})
                c.execute("UPDATE dr_subscribers SET active=0 WHERE unsubscribe_token=?", (token,))
                return self.json_reply(200, {"message": "You have been unsubscribed from DraftRoom updates."})
            if path == "/api/password-reset/request":
                email = str(data.get("email", "")).strip().lower()
                retry = self.rate_limited(c, "password-reset", 5, 900, email or self.client_ip())
                if retry:
                    return self.rate_reply(retry)
                if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
                    return self.json_reply(400, {"message": "Enter a valid email address."})
                if not mailing.mail_ready() or not self.site_url():
                    return self.json_reply(503, {"message": "Password reset email is unavailable. Contact a DraftRoom administrator for help."})
                account = c.execute("SELECT id,name FROM accounts WHERE email=?", (email,)).fetchone()
                if account:
                    raw = secrets.token_urlsafe(32)
                    c.execute("DELETE FROM password_resets WHERE account_id=?", (account["id"],))
                    c.execute("INSERT INTO password_resets VALUES (?,?,?)",
                              (digest(raw), account["id"], (now() + timedelta(minutes=30)).isoformat()))
                    mailing.send_mail(email, "Reset your DraftRoom password",
                        f"Hello {account['name']},\n\nUse this one-time link within 30 minutes to choose a new password:\n{self.site_url()}/#reset={raw}\n\nIf you did not request this, you can ignore this email.")
                return self.json_reply(200, {"message": "If an account matches that email, a password reset link has been sent."})
            if path == "/api/password-reset/complete":
                retry = self.rate_limited(c, "password-reset-complete", 10, 900)
                if retry:
                    return self.rate_reply(retry)
                raw, password = str(data.get("token", "")), str(data.get("password", ""))
                if not raw or not 12 <= len(password) <= 128:
                    return self.json_reply(400, {"message": "Use a reset link and a password between 12 and 128 characters."})
                reset = c.execute("SELECT account_id FROM password_resets WHERE token=? AND expires>?",
                                  (digest(raw), now().isoformat())).fetchone()
                if not reset:
                    return self.json_reply(400, {"message": "This reset link has expired or was already used. Request a new one."})
                c.execute("UPDATE accounts SET password=? WHERE id=?", (password_hash(password), reset["account_id"]))
                c.execute("DELETE FROM password_resets WHERE account_id=?", (reset["account_id"],))
                c.execute("DELETE FROM sessions WHERE account_id=?", (reset["account_id"],))
                return self.json_reply(200, {"message": "Password updated. Log in with your new password."})
            if path == "/api/login":
                email = str(data.get("email", "")).strip().lower()
                password = str(data.get("password", ""))
                retry = self.rate_limited(c, "login", 20, 900)
                if not retry and email:
                    retry = self.rate_limited(c, "login-email", 30, 900, email)
                if retry:
                    return self.rate_reply(retry)
                if not email or len(email) > 254 or not password or len(password) > 128:
                    return self.json_reply(400, {"message": "Email or password is incorrect."})
                account = c.execute("SELECT * FROM accounts WHERE email=?", (email,)).fetchone()
                if not account:
                    global DUMMY_PASSWORD_HASH
                    if DUMMY_PASSWORD_HASH is None:
                        DUMMY_PASSWORD_HASH = password_hash(secrets.token_urlsafe(16))
                    password_matches(password, DUMMY_PASSWORD_HASH)
                    return self.json_reply(400, {"message": "Email or password is incorrect."})
                if not password_matches(password, account["password"]):
                    return self.json_reply(400, {"message": "Email or password is incorrect."})
                return self.json_reply(200, {"message": "Logged in."}, self.new_session(c, account["id"]))
            if path == "/api/invite/accept":
                retry = self.rate_limited(c, "invite-accept", 20, 900)
                if retry:
                    return self.rate_reply(retry)
                return self.accept_invite(c, data)
            if path == "/api/logout":
                cookie = SimpleCookie(self.headers.get("Cookie", ""))
                if "draftroom_session" in cookie:
                    c.execute("DELETE FROM sessions WHERE token=?", (digest(cookie["draftroom_session"].value),))
                return self.json_reply(200, {"message": "Logged out."}, "expired")
            if not user:
                return self.json_reply(401, {"message": "Please log in first."})
            if path.startswith("/api/admin/") and user["role"] != "admin":
                return self.json_reply(403, {"message": "Administrator access required."})
            if path.startswith("/api/attendance/") and user["role"] not in ("admin", "attendance_manager"):
                return self.json_reply(403, {"message": "Attendance access is required."})
            if path == "/api/admin/launch":
                subject, body = str(data.get("subject", "")).strip(), str(data.get("body", "")).strip()
                if not subject or len(subject) > 150 or "\n" in subject or "\r" in subject or not body or len(body) > 10000:
                    return self.json_reply(400, {"message": "Enter a subject and launch message."})
                result = mailing.launch_batch(c, self.site_url(), subject, body)
                if result.get("unavailable"):
                    return self.json_reply(503, {"message": "Configure email delivery before sending."})
                return self.json_reply(200, result)
            if path == "/api/admin/mentor":
                name, email, focus = (str(data.get(k, "")).strip() for k in ("name", "email", "focus"))
                email = email.lower()
                if not 1 <= len(name) <= 100 or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) or len(focus) > 150:
                    return self.json_reply(400, {"message": "Enter a valid mentor name, email, and focus area."})
                if data.get("id"):
                    c.execute("UPDATE mentors SET name=?,email=?,focus=?,active=? WHERE id=?",
                              (name,email,focus,1 if data.get("active") is not False else 0,data["id"]))
                else:
                    c.execute("INSERT INTO mentors (name,email,focus,created) VALUES (?,?,?,?)",
                              (name,email,focus,now().isoformat()))
                return self.json_reply(200, {"message": "Mentor saved."})
            if path == "/api/admin/session":
                title, starts, mode = (str(data.get(k, "")).strip() for k in ("title", "starts_at", "mode"))
                meeting, location_name = str(data.get("meeting_url", "")).strip(), str(data.get("location", "")).strip()
                try:
                    valid_start = datetime.fromisoformat(starts).isoformat(timespec="minutes") == starts
                except ValueError:
                    valid_start = False
                if (not 1 <= len(title) <= 150 or not valid_start or mode not in ("online", "in-person")
                    or not safe_link(meeting) or len(location_name) > 200
                    or (mode == "online" and not meeting) or (mode == "in-person" and not location_name)):
                    return self.json_reply(400, {"message": "Enter a session title, valid date and time, and the required meeting link or location."})
                event_id = data.get("event_id") or None
                if event_id:
                    try:
                        event_id = int(event_id)
                    except (TypeError, ValueError):
                        return self.json_reply(400, {"message": "Choose a valid event."})
                    if not c.execute("SELECT id FROM content WHERE id=? AND category='events'", (event_id,)).fetchone():
                        return self.json_reply(400, {"message": "Choose a published event."})
                if data.get("id"):
                    c.execute("UPDATE event_sessions SET title=?,event_id=?,starts_at=?,mode=?,meeting_url=?,location=? WHERE id=?",
                              (title,event_id,starts.replace("T"," "),mode,meeting,location_name,data["id"]))
                    return self.json_reply(200, {"message": "Session updated."})
                c.execute("INSERT INTO event_sessions (title,event_id,starts_at,mode,meeting_url,location,created) VALUES (?,?,?,?,?,?,?)",
                          (title,event_id,starts.replace("T"," "),mode,meeting,location_name,now().isoformat()))
                return self.json_reply(200, {"message": "Session created. Assign mentors to record attendance."})
            if path == "/api/admin/session/mentors":
                try:
                    session_id = int(data.get("session_id", 0))
                    mentor_ids = sorted({int(value) for value in data.get("mentor_ids", [])})
                except (TypeError, ValueError):
                    return self.json_reply(400, {"message": "Choose a valid session and mentors."})
                if session_id < 1 or not c.execute("SELECT id FROM event_sessions WHERE id=?", (session_id,)).fetchone():
                    return self.json_reply(400, {"message": "Choose a valid session and mentors."})
                for mentor_id in mentor_ids:
                    if not c.execute("SELECT id FROM mentors WHERE id=? AND active=1", (mentor_id,)).fetchone():
                        return self.json_reply(400, {"message": "A selected mentor is no longer available."})
                existing = [row[0] for row in c.execute("SELECT mentor_id FROM mentor_event_attendance WHERE session_id=?", (session_id,))]
                for mentor_id in existing:
                    if mentor_id not in mentor_ids:
                        c.execute("DELETE FROM mentor_event_attendance WHERE session_id=? AND mentor_id=?", (session_id,mentor_id))
                c.executemany("INSERT OR IGNORE INTO mentor_event_attendance (mentor_id,session_id,status) VALUES (?,?,'assigned')",
                              [(mentor_id,session_id) for mentor_id in mentor_ids])
                return self.json_reply(200, {"message": "Mentors assigned to the session."})
            if path == "/api/admin/attendance-access":
                try:
                    account_id = int(data.get("account_id", 0))
                except (TypeError, ValueError):
                    account_id = 0
                if account_id < 1:
                    return self.json_reply(400, {"message": "Choose a member account."})
                role = "attendance_manager" if data.get("enabled") is True else "member"
                c.execute("UPDATE accounts SET role=? WHERE id=? AND role IN ('member','attendance_manager')", (role,account_id))
                return self.json_reply(200, {"message": "Attendance access " + ("granted." if role == "attendance_manager" else "removed.")})
            if path == "/api/attendance/mark":
                try:
                    attendance_id = int(data.get("attendance_id", 0))
                except (TypeError, ValueError):
                    attendance_id = 0
                status = str(data.get("status", ""))
                if attendance_id < 1 or status not in ("present", "absent", "assigned"):
                    return self.json_reply(400, {"message": "Choose a valid attendance status."})
                confirmed_by, confirmed_at = (None,None) if status == "assigned" else (user["id"],now().isoformat())
                c.execute("UPDATE mentor_event_attendance SET status=?,confirmed_by=?,confirmed_at=? WHERE id=?",
                          (status,confirmed_by,confirmed_at,attendance_id))
                return self.json_reply(200, {"message": "Attendance confirmation cleared." if status == "assigned" else "Attendance confirmed and recorded."})
            if path == "/api/admin/application":
                return self.review_application(c, data)
            if path == "/api/posts":
                return self.save_post(c, data, user)
            if path == "/api/posts/comment":
                try:
                    post_id = int(data.get("post_id", 0))
                except (TypeError, ValueError):
                    post_id = 0
                body = str(data.get("body", "")).strip()
                if post_id < 1 or not body or len(body) > 1000:
                    return self.json_reply(400, {"message": "Enter a valid comment."})
                if not c.execute("SELECT id FROM posts WHERE id=?", (post_id,)).fetchone():
                    return self.json_reply(400, {"message": "Post not found."})
                c.execute("INSERT INTO dr_post_comments (post_id,author_id,body,created) VALUES (?,?,?,?)",
                          (post_id, user["id"], body, now().isoformat()))
                return self.json_reply(200, {"message": "Comment added."})
            if path == "/api/posts/like":
                try:
                    post_id = int(data.get("post_id", 0))
                except (TypeError, ValueError):
                    post_id = 0
                if post_id < 1:
                    return self.json_reply(400, {"message": "Invalid post."})
                if not c.execute("SELECT id FROM posts WHERE id=?", (post_id,)).fetchone():
                    return self.json_reply(400, {"message": "Post not found."})
                existing = c.execute("SELECT id FROM dr_post_likes WHERE post_id=? AND author_id=?",
                                     (post_id, user["id"])).fetchone()
                if existing:
                    c.execute("DELETE FROM dr_post_likes WHERE id=?", (existing["id"],))
                    return self.json_reply(200, {"message": "Like removed.", "liked": False})
                c.execute("INSERT INTO dr_post_likes (post_id,author_id,created) VALUES (?,?,?)",
                          (post_id, user["id"], now().isoformat()))
                return self.json_reply(200, {"message": "Post liked.", "liked": True})
            if path == "/api/posts/share":
                try:
                    post_id = int(data.get("post_id", 0))
                except (TypeError, ValueError):
                    post_id = 0
                if post_id < 1:
                    return self.json_reply(400, {"message": "Invalid post."})
                if not c.execute("SELECT id FROM posts WHERE id=?", (post_id,)).fetchone():
                    return self.json_reply(400, {"message": "Post not found."})
                c.execute("INSERT INTO dr_post_shares (post_id,author_id,created) VALUES (?,?,?)",
                          (post_id, user["id"], now().isoformat()))
                return self.json_reply(200, {"message": "Post shared."})
            if path == "/api/admin/post":
                status = data.get("status")
                if status not in ("published", "rejected", "hidden"):
                    return self.json_reply(400, {"message": "Invalid decision."})
                c.execute("UPDATE posts SET status=? WHERE id=? AND status IN ('pending','published')", (status, data.get("id")))
                return self.json_reply(200, {"message": "Post reviewed."})
            if path == "/api/portfolio":
                return self.save_portfolio(c, data, user)
            if path == "/api/admin/portfolio":
                c.execute("UPDATE portfolios SET recommended=? WHERE account_id=?",
                          (1 if data.get("recommended") is True else 0, data.get("account_id")))
                return self.json_reply(200, {"message": "Recommendation updated."})
            if path == "/api/admin/content":
                return self.save_content(c, data)
            if path == "/api/admin/content/delete":
                try:
                    content_id = int(data.get("id", 0))
                except (TypeError, ValueError):
                    content_id = 0
                if content_id < 1:
                    return self.json_reply(400, {"message": "Select a content item to remove."})
                c.execute("DELETE FROM content WHERE id=?", (content_id,))
                return self.json_reply(200, {"message": "Website content removed."})
        return self.json_reply(404, {"message": "Page not found."})

    def map_platform_route(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/api/platform":
            route = parse_qs(parsed.query).get("route", [""])[0]
            self.path = "/api/" + route

    def apply(self, c, d):
        fields = {key: str(d.get(key, "")).strip() for key in
                  ("name", "email", "discipline", "phone", "portfolio", "reason", "journey")}
        fields["email"] = fields["email"].lower()
        f = fields
        if (not 1 <= len(f["name"]) <= 100 or len(f["email"]) > 254
            or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", f["email"])
            or not 1 <= len(f["discipline"]) <= 100 or len(f["phone"]) > 30
            or (f["phone"] and (not re.fullmatch(r"[+0-9 ()\-.]+", f["phone"])
                or not 7 <= len(re.sub(r"\D", "", f["phone"])) <= 15))
            or not safe_link(f["portfolio"]) or len(f["reason"]) > 1500
            or len(f["journey"]) > 1500):
            return self.json_reply(400, {"message": "Please complete all required fields."})
        if d.get("consent") not in (None, True, "on", False, "off", ""):
            return self.json_reply(400, {"message": "Please check your email preference."})
        stamp = now().isoformat()
        added = c.execute("""INSERT OR IGNORE INTO signups
          (name,email,discipline,phone,portfolio,reason,journey,commitment_at,consent_at,status)
          VALUES (?,?,?,?,?,?,?,?,?,'pending')""",
                  (f["name"], f["email"], f["discipline"], f["phone"], f["portfolio"],
                   f["reason"], f["journey"], stamp, stamp))
        receipt = "Application received. An administrator will review it and contact you if it is approved."
        if not added.rowcount:
            return self.json_reply(200, {"message": receipt})
        if d.get("consent") in (True, "on"):
            token = mailing.subscribe(c, f["email"], "waitlist")
            if token:
                mailing.send_mail(f["email"], "Welcome to DraftRoom updates",
                    "You opted in to DraftRoom launch news. We will send occasional community updates."
                    + mailing.unsubscribe_line(self.site_url(), token))
        return self.json_reply(200, {"message": receipt})

    def review_application(self, c, d):
        application = c.execute("SELECT * FROM signups WHERE id=?", (d.get("id"),)).fetchone()
        decision = d.get("status")
        if not application or decision not in ("approved", "rejected"):
            return self.json_reply(400, {"message": "Invalid application decision."})
        c.execute("UPDATE signups SET status=? WHERE id=?", (decision, application["id"]))
        if decision == "rejected":
            c.execute("DELETE FROM invites WHERE application_id=?", (application["id"],))
            return self.json_reply(200, {"message": "Application rejected."})
        existing = c.execute("SELECT id FROM accounts WHERE email=?", (application["email"],)).fetchone()
        if existing:
            return self.json_reply(200, {"message": "This applicant already has an account."})
        token = secrets.token_urlsafe(32)
        c.execute("DELETE FROM invites WHERE application_id=?", (application["id"],))
        c.execute("INSERT INTO invites VALUES (?,?,?)",
                  (digest(token), application["id"], (now() + timedelta(days=7)).isoformat()))
        base = os.getenv("APP_BASE_URL") or "http://" + self.headers.get("Host", "127.0.0.1:8765")
        link = base.rstrip("/") + "/#invite=" + token
        sent = send_invite(application["email"], application["name"], link)
        return self.json_reply(200, {"message": "Invitation emailed." if sent else
                                    "Approved. Email is not configured or delivery failed. Copy the invitation link.",
                                    "invite_link": link if not sent else None})

    def accept_invite(self, c, d):
        token = str(d.get("token", ""))
        password = str(d.get("password", ""))
        if not 12 <= len(password) <= 128:
            return self.json_reply(400, {"message": "Use a password between 12 and 128 characters."})
        row = c.execute("""SELECT s.* FROM invites i JOIN signups s ON s.id=i.application_id
          WHERE i.token=? AND i.expires>? AND s.status='approved'""", (digest(token), now().isoformat())).fetchone()
        if not row:
            return self.json_reply(400, {"message": "This invitation has expired or was already used."})
        if c.execute("SELECT id FROM accounts WHERE email=?", (row["email"],)).fetchone():
            return self.json_reply(400, {"message": "This account already exists. Please log in."})
        cursor = c.execute("INSERT INTO accounts (email,name,password,role,discipline) VALUES (?,?,?,'member',?)",
                           (row["email"], row["name"], password_hash(password), row["discipline"]))
        c.execute("DELETE FROM invites WHERE token=?", (digest(token),))
        c.execute("UPDATE signups SET status='active' WHERE id=?", (row["id"],))
        return self.json_reply(200, {"message": "Account created."}, self.new_session(c, cursor.lastrowid))

    def save_post(self, c, d, user):
        kind = d.get("kind")
        title, body = str(d.get("title", "")).strip(), str(d.get("body", "")).strip()
        if kind not in KINDS or not 1 <= len(title) <= 150 or not 1 <= len(body) <= 5000:
            return self.json_reply(400, {"message": "Please enter a title and post."})
        if kind == "discussion" and re.search(r"https?://|\b(upcoming|sponsor\w*|advertis\w*|register now|tickets?)\b", title + " " + body, re.I):
            kind = "promotion"
        status = "published" if kind == "discussion" or user["role"] == "admin" else "pending"
        cur = c.execute("INSERT INTO posts (author_id,kind,title,body,status,created) VALUES (?,?,?,?,?,?)",
                  (user["id"], kind, title, body, status, now().isoformat()))
        post_id = cur.lastrowid
        attachments = d.get("attachments") or []
        if isinstance(attachments, str):
            try:
                attachments = json.loads(attachments)
            except ValueError:
                attachments = []
        if isinstance(attachments, list) and len(attachments) <= 8:
            for att in attachments:
                if not isinstance(att, dict):
                    continue
                att_type = str(att.get("type", "")).strip()
                att_url = str(att.get("url", "")).strip()
                att_alt = str(att.get("alt_text", ""))[:200].strip()
                photo_ok = (att_type == "photo" and att_url.startswith("data:image/jpeg;base64,")
                            and len(att_url) <= 520000 and re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/]+=*", att_url))
                link_ok = att_type in ("video", "link") and safe_link(att_url)
                if (photo_ok or link_ok) and att_url:
                    c.execute("INSERT INTO dr_post_attachments (post_id,type,url,alt_text,created) VALUES (?,?,?,?,?)",
                              (post_id, att_type, att_url, att_alt, now().isoformat()))
        return self.json_reply(200, {"message": "Post published." if status == "published" else "Submitted for admin review."})

    def save_portfolio(self, c, d, user):
        bio, skills, link, avatar = (str(d.get(k, "")).strip() for k in ("bio", "skills", "link", "avatar_url"))
        projects = d.get("projects", [])
        if (len(bio) > 1500 or len(skills) > 500 or not safe_link(link) or len(avatar) > 520000
            or (avatar and not ((avatar.startswith("/assets/") and ".." not in avatar)
                or re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/]+=*", avatar)))
            or not isinstance(projects, list) or len(projects) > 20):
            return self.json_reply(400, {"message": "Please check your portfolio details."})
        clean = []
        for p in projects:
            if not isinstance(p, dict):
                return self.json_reply(400, {"message": "Invalid project."})
            title, description, url = (str(p.get(k, "")).strip() for k in ("title", "description", "url"))
            if not 1 <= len(title) <= 150 or len(description) > 1500 or not safe_link(url):
                return self.json_reply(400, {"message": "Please check your project details."})
            clean.append({"title": title, "description": description, "url": url})
        c.execute("""INSERT INTO portfolios (account_id,bio,skills,link,avatar_url,projects,recommended,updated)
          VALUES (?,?,?,?,?,?,0,?) ON CONFLICT(account_id) DO UPDATE SET bio=excluded.bio,
          skills=excluded.skills,link=excluded.link,avatar_url=excluded.avatar_url,projects=excluded.projects,recommended=0,updated=excluded.updated""",
                  (user["id"], bio, skills, link, avatar, json.dumps(clean), now().isoformat()))
        return self.json_reply(200, {"message": "Portfolio saved for members. An admin can recommend it publicly."})

    def save_content(self, c, d):
        category, title, body, link = (str(d.get(k, "")).strip() for k in ("category", "title", "body", "link"))
        event_date, image = str(d.get("event_date", "")).strip(), str(d.get("image_url", "")).strip()
        valid_date = False
        if category == "events":
            try:
                valid_date = datetime.fromisoformat(event_date).date().isoformat() == event_date
            except ValueError:
                valid_date = False
        image_ok = (len(image) <= 520000 and (not image or (image.startswith("/assets/") and ".." not in image)
                    or re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/]+=*", image)))
        if (category not in CONTENT_TYPES or not 1 <= len(title) <= 150 or not 1 <= len(body) <= 5000
            or not safe_link(link) or not image_ok or (category == "events" and not valid_date)):
            return self.json_reply(400, {"message": "Please check the content details."})
        published = 1 if d.get("published") is True else 0
        event_date = event_date if category == "events" else ""
        values = (category, title, body, link, published, event_date, image, now().isoformat())
        if d.get("id"):
            c.execute("UPDATE content SET category=?,title=?,body=?,link=?,published=?,event_date=?,image_url=?,updated=? WHERE id=?",
                      (*values, d["id"]))
        else:
            c.execute("INSERT INTO content (category,title,body,link,published,event_date,image_url,updated) VALUES (?,?,?,?,?,?,?,?)", values)
        return self.json_reply(200, {"message": "Website content saved."})
