"""Local DraftRoom waitlist server. Run with Python 3.10 or newer."""
import argparse
import csv
import sqlite3
from contextlib import closing
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import platform_app

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = ROOT / "data"
DB = DATA / "waitlist.sqlite3"


def initialize():
    DATA.mkdir(exist_ok=True)
    with closing(sqlite3.connect(DB)) as connection, connection:
        connection.execute("""CREATE TABLE IF NOT EXISTS signups (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            discipline TEXT NOT NULL,
            consent_at TEXT NOT NULL
        )""")
        columns = {row[1] for row in connection.execute("PRAGMA table_info(signups)")}
        for column in ("phone", "portfolio", "reason", "journey", "commitment_at"):
            if column not in columns:
                connection.execute(f"ALTER TABLE signups ADD COLUMN {column} TEXT")
    platform_app.configure(DB)


class Handler(platform_app.PlatformMixin, SimpleHTTPRequestHandler):
    def list_directory(self, path):
        self.send_error(404)
        return None


def export_csv(destination):
    with closing(sqlite3.connect(DB)) as connection, open(destination, "w", newline="", encoding="utf-8-sig") as file:
        writer = csv.writer(file)
        writer.writerow(["Name", "Email", "Discipline", "Phone", "Portfolio", "Why join",
                         "Creative journey", "Commitment (UTC)", "Consent (UTC)", "Status"])
        for row in connection.execute("""SELECT name,email,discipline,phone,portfolio,reason,
                                       journey,commitment_at,consent_at,status FROM signups ORDER BY id"""):
            # Keep spreadsheet applications from treating user entries as formulas.
            writer.writerow(["'" + value if value and value.lstrip().startswith(("=", "+", "-", "@")) else value for value in row])
    print(f"Exported to {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run the DraftRoom waitlist.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--export", metavar="CSV_PATH", help="Export signups to a CSV and exit")
    parser.add_argument("--create-admin", metavar="EMAIL", help="Create a local administrator")
    args = parser.parse_args()
    initialize()
    if args.create_admin:
        from getpass import getpass
        name = input("Administrator name: ").strip()
        password = getpass("Password (at least 12 characters): ")
        if password != getpass("Confirm password: "):
            parser.error("Passwords did not match.")
        platform_app.create_admin(args.create_admin, name, password)
        print("Administrator created.")
    elif args.export:
        export_csv(args.export)
    else:
        server = ThreadingHTTPServer((args.host, args.port), partial(Handler, directory=str(STATIC)))
        print(f"DraftRoom is running at http://{args.host}:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
