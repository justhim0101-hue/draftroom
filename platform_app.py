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
          link TEXT NOT NULL, projects TEXT NOT NULL, recommended INTEGER NOT NULL DEFAULT 0,
          updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS content (
          id INTEGER PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL,
          body TEXT NOT NULL, link TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0,
          updated TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dr_subscribers (
          email TEXT PRIMARY KEY, unsubscribe_token TEXT UNIQUE NOT NULL, source TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1, subscribed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          launch_state TEXT NOT NULL DEFAULT 'pending'
        );
        CREATE TABLE IF NOT EXISTS dr_rate_limits (
          bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, reset_at TEXT NOT NULL
        );
        """)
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
                posts = [dict(r) for r in c.execute("""SELECT p.*,a.name AS author FROM posts p
                  JOIN accounts a ON a.id=p.author_id WHERE p.status='published' ORDER BY p.id DESC""")]
                return self.json_reply(200, {"posts": posts, "portfolios": self.portfolio_list(c),
                                             "mine": self.portfolio_list(c, account_id=user["id"])})
            if path == "/api/admin":
                if user["role"] != "admin":
                    return self.json_reply(403, {"message": "Administrator access required."})
                applications = [dict(r) for r in c.execute("SELECT * FROM signups ORDER BY id DESC")]
                posts = [dict(r) for r in c.execute("""SELECT p.*,a.name AS author FROM posts p
                  JOIN accounts a ON a.id=p.author_id ORDER BY p.id DESC""")]
                content = [dict(r) for r in c.execute("SELECT * FROM content ORDER BY id DESC")]
                return self.json_reply(200, {"applications": applications, "posts": posts,
                                             "portfolios": self.portfolio_list(c), "content": content,
                                             "stats": {"registrations": len(applications),
                                                       "members": c.execute("SELECT COUNT(*) FROM accounts WHERE role='member'").fetchone()[0],
                                                       "subscribers": c.execute("SELECT COUNT(*) FROM dr_subscribers WHERE active=1").fetchone()[0]},
                                             "mailReady": mailing.mail_ready()})
        return self.json_reply(404, {"message": "Page not found."})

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
            if not 0 < size <= 32768:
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
            if path == "/api/admin/launch":
                subject, body = str(data.get("subject", "")).strip(), str(data.get("body", "")).strip()
                if not subject or len(subject) > 150 or "\n" in subject or "\r" in subject or not body or len(body) > 10000:
                    return self.json_reply(400, {"message": "Enter a subject and launch message."})
                result = mailing.launch_batch(c, self.site_url(), subject, body)
                if result.get("unavailable"):
                    return self.json_reply(503, {"message": "Configure email delivery before sending."})
                return self.json_reply(200, result)
            if path == "/api/admin/application":
                return self.review_application(c, data)
            if path == "/api/posts":
                return self.save_post(c, data, user)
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
            or not re.fullmatch(r"[+0-9 ()\-.]+", f["phone"])
            or not 7 <= len(re.sub(r"\D", "", f["phone"])) <= 15
            or not safe_link(f["portfolio"]) or not 1 <= len(f["reason"]) <= 1500
            or not 1 <= len(f["journey"]) <= 1500
            or d.get("consent") not in (True, "on") or d.get("commitment") not in (True, "on")):
            return self.json_reply(400, {"message": "Please complete all required fields and confirm consent."})
        stamp = now().isoformat()
        added = c.execute("""INSERT OR IGNORE INTO signups
          (name,email,discipline,phone,portfolio,reason,journey,commitment_at,consent_at,status)
          VALUES (?,?,?,?,?,?,?,?,?,'pending')""",
                  (f["name"], f["email"], f["discipline"], f["phone"], f["portfolio"],
                   f["reason"], f["journey"], stamp, stamp))
        receipt = ("Application received. If this is a new application, check your email for confirmation."
                   if mailing.mail_ready() else
                   "Application received. Email confirmation is currently unavailable.")
        if not added.rowcount:
            return self.json_reply(200, {"message": receipt})
        token = mailing.subscribe(c, f["email"], "waitlist")
        if token:
            mailing.send_mail(f["email"], "Your DraftRoom waitlist registration",
                "Your DraftRoom waitlist registration has been received. We will email you when we launch."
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
        c.execute("INSERT INTO posts (author_id,kind,title,body,status,created) VALUES (?,?,?,?,?,?)",
                  (user["id"], kind, title, body, status, now().isoformat()))
        return self.json_reply(200, {"message": "Post published." if status == "published" else "Submitted for admin review."})

    def save_portfolio(self, c, d, user):
        bio, skills, link = (str(d.get(k, "")).strip() for k in ("bio", "skills", "link"))
        projects = d.get("projects", [])
        if len(bio) > 1500 or len(skills) > 500 or not safe_link(link) or not isinstance(projects, list) or len(projects) > 20:
            return self.json_reply(400, {"message": "Please check your portfolio details."})
        clean = []
        for p in projects:
            if not isinstance(p, dict):
                return self.json_reply(400, {"message": "Invalid project."})
            title, description, url = (str(p.get(k, "")).strip() for k in ("title", "description", "url"))
            if not 1 <= len(title) <= 150 or len(description) > 1500 or not safe_link(url):
                return self.json_reply(400, {"message": "Please check your project details."})
            clean.append({"title": title, "description": description, "url": url})
        c.execute("""INSERT INTO portfolios (account_id,bio,skills,link,projects,recommended,updated)
          VALUES (?,?,?,?,?,0,?) ON CONFLICT(account_id) DO UPDATE SET bio=excluded.bio,
          skills=excluded.skills,link=excluded.link,projects=excluded.projects,recommended=0,updated=excluded.updated""",
                  (user["id"], bio, skills, link, json.dumps(clean), now().isoformat()))
        return self.json_reply(200, {"message": "Portfolio saved for members. An admin can recommend it publicly."})

    def save_content(self, c, d):
        category, title, body, link = (str(d.get(k, "")).strip() for k in ("category", "title", "body", "link"))
        if category not in CONTENT_TYPES or not 1 <= len(title) <= 150 or not 1 <= len(body) <= 5000 or not safe_link(link):
            return self.json_reply(400, {"message": "Please check the content details."})
        published = 1 if d.get("published") is True else 0
        values = (category, title, body, link, published, now().isoformat())
        if d.get("id"):
            c.execute("UPDATE content SET category=?,title=?,body=?,link=?,published=?,updated=? WHERE id=?",
                      (*values, d["id"]))
        else:
            c.execute("INSERT INTO content (category,title,body,link,published,updated) VALUES (?,?,?,?,?,?)", values)
        return self.json_reply(200, {"message": "Website content saved."})
