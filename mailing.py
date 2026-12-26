"""Local newsletter delivery using the same SMTP settings as invitations."""
import os
import secrets
import smtplib
from email.message import EmailMessage


def mail_ready():
    return bool(os.getenv("SMTP_HOST") and os.getenv("SMTP_FROM"))


def send_mail(to, subject, body):
    if not mail_ready():
        return False
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = os.environ["SMTP_FROM"]
    message["To"] = to
    message.set_content(body)
    try:
        with smtplib.SMTP(os.environ["SMTP_HOST"], int(os.getenv("SMTP_PORT", "587")), timeout=15) as smtp:
            smtp.starttls()
            if os.getenv("SMTP_USER"):
                smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
            smtp.send_message(message)
        return True
    except (OSError, smtplib.SMTPException, KeyError, ValueError):
        return False


def subscribe(connection, email, source):
    row = connection.execute("""INSERT INTO dr_subscribers (email,unsubscribe_token,source,subscribed_at)
      VALUES (?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(email) DO UPDATE SET active=1,
      subscribed_at=CURRENT_TIMESTAMP WHERE dr_subscribers.active=0 RETURNING unsubscribe_token""",
      (email, secrets.token_urlsafe(24), source)).fetchone()
    return row[0] if row else None


def unsubscribe_line(base, token):
    return "\n\nUnsubscribe from DraftRoom updates: " + base + "/#unsubscribe=" + token


def launch_batch(connection, base, subject, body):
    if not mail_ready():
        return {"unavailable": True}
    rows = connection.execute("""SELECT email,unsubscribe_token FROM dr_subscribers
      WHERE active=1 AND launch_state<>'sent' ORDER BY subscribed_at LIMIT 10""").fetchall()
    sent = failed = 0
    for row in rows:
        ok = send_mail(row["email"], subject, body + unsubscribe_line(base, row["unsubscribe_token"]))
        if ok:
            connection.execute("UPDATE dr_subscribers SET launch_state='sent' WHERE email=?", (row["email"],))
            sent += 1
        else:
            failed += 1
    remaining = connection.execute("SELECT COUNT(*) FROM dr_subscribers WHERE active=1 AND launch_state<>'sent'").fetchone()[0]
    return {"sent": sent, "failed": failed, "remaining": remaining}
