import { randomBytes } from 'node:crypto';

export function mailReady() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

export function siteUrl() {
  return (process.env.APP_BASE_URL || (process.env.VERCEL_URL ? 'https://' + process.env.VERCEL_URL : '')).replace(/\/$/, '');
}

export async function sendMail(to, subject, body) {
  if (!mailReady()) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, text: body })
    });
    return response.ok;
  } catch { return false; }
}

export async function subscribe(q, email, source) {
  const token = randomBytes(24).toString('base64url');
  const rows = await q(`INSERT INTO dr_subscribers (email, unsubscribe_token, source) VALUES ($1,$2,$3)
    ON CONFLICT(email) DO UPDATE SET active=TRUE, subscribed_at=NOW()
    WHERE dr_subscribers.active=FALSE RETURNING unsubscribe_token`, [email, token, source]);
  return rows[0]?.unsubscribe_token || null;
}

export function unsubscribeLine(token) {
  const base = siteUrl();
  return base ? '\n\nUnsubscribe from DraftRoom updates: ' + base + '/#unsubscribe=' + encodeURIComponent(token) : '';
}

export async function sendLaunchBatch(q, subject, body) {
  if (!mailReady() || !siteUrl()) return { unavailable: true, sent: 0, failed: 0, remaining: 0 };
  const rows = await q(`WITH batch AS (
    SELECT email FROM dr_subscribers WHERE active=TRUE AND launch_state <> 'sent'
      AND (launch_state='pending' OR launch_claimed_at < NOW()-INTERVAL '15 minutes')
    ORDER BY subscribed_at LIMIT 10 FOR UPDATE SKIP LOCKED
  ) UPDATE dr_subscribers s SET launch_state='sending', launch_claimed_at=NOW()
    FROM batch WHERE s.email=batch.email RETURNING s.email,s.unsubscribe_token`);
  const results = await Promise.all(rows.map(async row => {
    const ok = await sendMail(row.email, subject, body + unsubscribeLine(row.unsubscribe_token));
    await q(`UPDATE dr_subscribers SET launch_state=$1, launch_claimed_at=NULL WHERE email=$2`, [ok ? 'sent' : 'pending', row.email]);
    return ok;
  }));
  const count = (await q("SELECT COUNT(*) AS n FROM dr_subscribers WHERE active=TRUE AND launch_state <> 'sent'"))[0];
  return { sent: results.filter(Boolean).length, failed: results.filter(x => !x).length, remaining: Number(count.n) };
}
