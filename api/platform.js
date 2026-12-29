import { database } from '../lib/database.js';
import { mailReady, sendMail, subscribe, unsubscribeLine, sendLaunchBatch, siteUrl } from '../lib/newsletter.js';
import { randomBytes, pbkdf2Sync, timingSafeEqual, createHash } from 'node:crypto';

const hash = s => createHash('sha256').update(s).digest('hex');
const passwordHash = password => {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex');
};
function matches(password, stored) {
  try {
    const [salt, key] = stored.split(':');
    const actual = pbkdf2Sync(password, salt, 600000, 32, 'sha256');
    const expected = Buffer.from(key, 'hex');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}
const text = v => typeof v === 'string' ? v.trim() : '';
const emailOK = s => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
function linkOK(s) {
  if (!s) return true;
  try { const u = new URL(s); return s.length <= 2048 && ['http:', 'https:'].includes(u.protocol); }
  catch { return false; }
}
const categories = new Set(['homepage','learning','events','collaboration','agency']);
function safeImage(value) {
  return !value || (/^\/assets\/[a-zA-Z0-9_./-]+$/.test(value) && !value.includes('..')) ||
    (value.length <= 520000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value));
}
let dummyHash = '';
let schemaReady;
async function initialize(sql) {
  if (!schemaReady) schemaReady = sql.transaction([
    sql.query(`CREATE TABLE IF NOT EXISTS draftroom_signups (
      id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      discipline TEXT NOT NULL, consent_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`ALTER TABLE draftroom_signups ADD COLUMN IF NOT EXISTS phone TEXT,
      ADD COLUMN IF NOT EXISTS portfolio TEXT, ADD COLUMN IF NOT EXISTS reason TEXT,
      ADD COLUMN IF NOT EXISTS journey TEXT, ADD COLUMN IF NOT EXISTS commitment_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_accounts (
      id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      password TEXT NOT NULL, role TEXT NOT NULL, discipline TEXT NOT NULL DEFAULT '')`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_sessions (
      token TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires TIMESTAMPTZ NOT NULL)`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_invites (
      token TEXT PRIMARY KEY, application_id BIGINT NOT NULL, expires TIMESTAMPTZ NOT NULL)`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_posts (
      id SERIAL PRIMARY KEY, author_id INTEGER NOT NULL, kind TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_portfolios (
      account_id INTEGER PRIMARY KEY, bio TEXT NOT NULL, skills TEXT NOT NULL, link TEXT NOT NULL,
      avatar_url TEXT NOT NULL DEFAULT '', projects JSONB NOT NULL DEFAULT '[]', recommended BOOLEAN NOT NULL DEFAULT FALSE,
      updated TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_content (
      id SERIAL PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      link TEXT NOT NULL, published BOOLEAN NOT NULL DEFAULT FALSE, event_date DATE,
      image_url TEXT NOT NULL DEFAULT '', updated TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`ALTER TABLE dr_portfolios ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT ''`),
    sql.query(`ALTER TABLE dr_content ADD COLUMN IF NOT EXISTS event_date DATE, ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT ''`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_password_resets (
      token TEXT PRIMARY KEY, account_id INTEGER NOT NULL, expires TIMESTAMPTZ NOT NULL)`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_mentors (
      id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      focus TEXT NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT TRUE, created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_event_sessions (
      id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL, event_id INTEGER,
      starts_at TIMESTAMP NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('online','in-person')),
      meeting_url TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_mentor_event_attendance (
      id BIGSERIAL PRIMARY KEY, mentor_id BIGINT NOT NULL REFERENCES dr_mentors(id) ON DELETE CASCADE,
      session_id BIGINT NOT NULL REFERENCES dr_event_sessions(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','present','absent')),
      confirmed_by INTEGER REFERENCES dr_accounts(id) ON DELETE SET NULL, confirmed_at TIMESTAMPTZ,
      UNIQUE(mentor_id,session_id))`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_post_attachments (
      id BIGSERIAL PRIMARY KEY, post_id INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('photo','video','link')),
      url TEXT NOT NULL, alt_text TEXT NOT NULL DEFAULT '', created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_post_comments (
      id BIGSERIAL PRIMARY KEY, post_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL, body TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_post_likes (
      id BIGSERIAL PRIMARY KEY, post_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(post_id, author_id))`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_post_shares (
      id BIGSERIAL PRIMARY KEY, post_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`INSERT INTO dr_content (category,title,body,link,published,event_date,image_url)
      SELECT 'events', seed.title, seed.body, '', TRUE, seed.event_date::date, seed.image_url
      FROM (VALUES
        ('Creative Webinar 1.0','Creative Webinar 1.0 explored “The Future of Creativity: Adapting, Innovation and Thriving in a New Era.” Hosted on Google Meet, the session featured Oluwaferanmi Famawode and Ayodele Balogun, powered by the Global Impact Hub and Design With Vector.','2025-10-18','/assets/events/creative-webinar-1.jpeg'),
        ('Creatives Webinar 2.0','Creatives Webinar 2.0, themed “From Ideas to Impact,” took place on Google Meet. Balogun Ayodele, Oluwaferanmi Famawode, Ojindamola Tosan Okubajo and Ayodeji Emmanuel Abejide shared practical insights on turning creative ideas into lasting impact.','2026-02-28','/assets/events/creatives-webinar-2.jpeg'),
        ('Creating Without Limits','Creating Without Limits brought the DraftRoom community together. Convener Balogun Ayodele joined Osunmakinde Oluwanimilo and Oluwaferanmi Famawode for a session on pushing past creative boundaries and building work without limits.','2026-05-30','/assets/events/creating-without-limits.jpeg')
      ) AS seed(title,body,event_date,image_url)
      WHERE NOT EXISTS (SELECT 1 FROM dr_content WHERE category='events')`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_subscribers (
      email TEXT PRIMARY KEY, unsubscribe_token TEXT UNIQUE NOT NULL, source TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE, subscribed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      launch_state TEXT NOT NULL DEFAULT 'pending', launch_claimed_at TIMESTAMPTZ)`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_rate_limits (
      bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, reset_at TIMESTAMPTZ NOT NULL)`)
  ]).catch(e => { schemaReady = undefined; throw e; });
  await schemaReady;
}
function cookieToken(req) {
  return (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('draftroom_session='))?.slice(18) || '';
}
function setSession(res, token, clear = false) {
  res.setHeader('Set-Cookie', 'draftroom_session=' + token + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + (clear ? 0 : 604800));
}
function sameOrigin(req) {
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  try { return Boolean(host) && new URL(origin).host === host; } catch { return false; }
}
function clientIp(req) {
  const raw = req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  return String(Array.isArray(raw) ? raw[0] : raw).split(',')[0].trim() || 'unknown';
}
async function checkRate(q, key, limit, windowSeconds) {
  const bucket = hash(key);
  const seconds = Math.max(1, Math.floor(windowSeconds));
  const rows = await q(`INSERT INTO dr_rate_limits (bucket,hits,reset_at)
    VALUES ($1,1,NOW() + make_interval(secs => $2::int))
    ON CONFLICT (bucket) DO UPDATE SET
      hits = CASE WHEN dr_rate_limits.reset_at <= NOW() THEN 1 ELSE dr_rate_limits.hits + 1 END,
      reset_at = CASE WHEN dr_rate_limits.reset_at <= NOW() THEN NOW() + make_interval(secs => $2::int) ELSE dr_rate_limits.reset_at END
    RETURNING hits, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW())))::int AS retry_after`, [bucket, seconds]);
  if (Math.random() < 0.01) {
    try { await q("DELETE FROM dr_rate_limits WHERE reset_at < NOW() - INTERVAL '1 day'"); } catch {}
  }
  const row = rows[0];
  if (!row || Number(row.hits) <= limit) return 0;
  return Math.max(1, Number(row.retry_after) || seconds);
}
async function inviteEmail(email, name, url) {
  if (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {method:'POST',
      headers:{Authorization:'Bearer ' + process.env.RESEND_API_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({from:process.env.MAIL_FROM,to:[email],subject:'Your DraftRoom invitation',
        text:'Hello ' + name + ', your application was approved. Create your account within 7 days: ' + url})});
    return r.ok;
  } catch { return false; }
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
  const reply = (status, data) => res.status(status).json(JSON.parse(JSON.stringify(data, (key, value) =>
    ['id','account_id','author_id'].includes(key) && typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value)));
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) return reply(503,{message:'Database connection is not configured.'});
  try {
    const sql = database(connectionString);
    await initialize(sql);
    const q = (query, params = []) => sql.query(query, params);
    const limited = async (name, limit, windowSeconds, key = '') => {
      const retry = await checkRate(q, (key || clientIp(req)) + '|' + name, limit, windowSeconds);
      if (!retry) return false;
      res.setHeader('Retry-After', String(retry));
      reply(429, {message:'Too many attempts. Please try again shortly.'});
      return true;
    };
    const token = cookieToken(req);
    const user = token ? (await q(`SELECT a.id,a.name,a.email,a.role,a.discipline FROM dr_accounts a
      JOIN dr_sessions s ON s.account_id=a.id WHERE s.token=$1 AND s.expires>NOW()`,[hash(token)]))[0] : null;
    const route = text(req.query.route);
    const portfolios = async (mode, id) => q(`SELECT p.*,a.name,a.discipline FROM dr_portfolios p
      JOIN dr_accounts a ON a.id=p.account_id ` + (mode === 'public' ? 'WHERE p.recommended=TRUE' : mode === 'mine' ? 'WHERE p.account_id=$1' : '') +
      ' ORDER BY p.updated DESC', mode === 'mine' ? [id] : []);
    const postExtras = async rows => {
      if (!rows.length) return rows;
      const attachments = {}, comments = {};
      for (const r of await q('SELECT post_id,type,url,alt_text FROM dr_post_attachments ORDER BY id'))
        (attachments[r.post_id] ||= []).push({type:r.type,url:r.url,alt_text:r.alt_text});
      for (const r of await q(`SELECT c.post_id,c.author_id,c.body,c.created,a.name AS author_name
        FROM dr_post_comments c JOIN dr_accounts a ON a.id=c.author_id ORDER BY c.id`))
        (comments[r.post_id] ||= []).push({author_id:r.author_id,author_name:r.author_name,body:r.body,created:r.created});
      return rows.map(r => ({...r,attachments:attachments[r.id]||[],comments:comments[r.id]||[],
        user_liked:Boolean(r.user_liked)}));
    };
    const posts = async (all, uid) => postExtras(await q(`SELECT p.*,a.name AS author,
      (SELECT COUNT(*) FROM dr_post_comments WHERE post_id=p.id) AS comment_count,
      (SELECT COUNT(*) FROM dr_post_likes WHERE post_id=p.id) AS like_count,
      (SELECT COUNT(*) FROM dr_post_shares WHERE post_id=p.id) AS share_count,
      (SELECT COUNT(*) FROM dr_post_likes WHERE post_id=p.id AND author_id=$2) AS user_liked
      FROM dr_posts p JOIN dr_accounts a ON a.id=p.author_id ` +
      (all ? '' : "WHERE p.status='published' ") + 'ORDER BY p.id DESC', uid ? [uid] : [null]));
    const session = async id => {
      const t = randomBytes(32).toString('base64url');
      await q("INSERT INTO dr_sessions VALUES ($1,$2,NOW()+INTERVAL '7 days')",[hash(t),id]);
      setSession(res,t);
    };
    if (req.method === 'GET') {
      if (route === 'bootstrap') return reply(200,{user:user || null,
        content:await q('SELECT * FROM dr_content WHERE published=TRUE ORDER BY id DESC'), portfolios:await portfolios('public')});
      if (!user) return reply(401,{message:'Please log in first.'});
      if (route === 'member') return reply(200,{posts:await posts(false,user.id),portfolios:await portfolios('all'),mine:await portfolios('mine',user.id)});
      if (route === 'admin' && user.role === 'admin') return reply(200,{
        applications:await q('SELECT * FROM draftroom_signups ORDER BY id DESC'),
        posts:await posts(true,null),portfolios:await portfolios('all'),content:await q('SELECT * FROM dr_content ORDER BY id DESC'),
        mentors:await q('SELECT * FROM dr_mentors ORDER BY name'),
        accounts:await q("SELECT id,name,email,role FROM dr_accounts WHERE role IN ('member','attendance_manager') ORDER BY name"),
        sessions:await q(`SELECT s.*,c.title AS event_title FROM dr_event_sessions s LEFT JOIN dr_content c ON c.id=s.event_id ORDER BY s.starts_at DESC`),
        attendance:await q(`SELECT a.*,m.name AS mentor_name,m.email AS mentor_email,s.title AS session_title,
          s.starts_at,s.mode,ac.name AS confirmer_name FROM dr_mentor_event_attendance a
          JOIN dr_mentors m ON m.id=a.mentor_id JOIN dr_event_sessions s ON s.id=a.session_id
          LEFT JOIN dr_accounts ac ON ac.id=a.confirmed_by ORDER BY s.starts_at DESC,m.name`),
        stats:(await q(`SELECT (SELECT COUNT(*) FROM draftroom_signups) AS registrations,
          (SELECT COUNT(*) FROM dr_accounts WHERE role IN ('member','attendance_manager')) AS members,
          (SELECT COUNT(*) FROM dr_subscribers WHERE active=TRUE) AS subscribers`))[0],
        mailReady:mailReady() && Boolean(siteUrl())});
      if (route === 'attendance' && ['admin','attendance_manager'].includes(user.role)) return reply(200,{
        sessions:await q(`SELECT s.*,c.title AS event_title FROM dr_event_sessions s LEFT JOIN dr_content c ON c.id=s.event_id ORDER BY s.starts_at DESC`),
        attendance:await q(`SELECT a.*,m.name AS mentor_name,m.email AS mentor_email,s.title AS session_title,
          s.starts_at,s.mode,ac.name AS confirmer_name FROM dr_mentor_event_attendance a
          JOIN dr_mentors m ON m.id=a.mentor_id JOIN dr_event_sessions s ON s.id=a.session_id
          LEFT JOIN dr_accounts ac ON ac.id=a.confirmed_by ORDER BY s.starts_at DESC,m.name`)});
      return reply(403,{message:'Administrator access required.'});
    }
    if (req.method !== 'POST') return reply(405,{message:'Method not allowed.'});
    if (!sameOrigin(req)) return reply(403,{message:'Request origin is not allowed.'});
    if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || '')))
      return reply(415,{message:'Unsupported content type.'});
    if (Number(req.headers['content-length'] || 0) > 750000) return reply(413,{message:'Request is too large.'});
    const d = req.body || {};
    if (route === 'join') {
      if (await limited('join', 10, 600)) return;
      const name=text(d.name), email=text(d.email).toLowerCase(), discipline=text(d.discipline), phone=text(d.phone);
      const portfolio=text(d.portfolio), reason=text(d.reason), journey=text(d.journey);
      if (!name || name.length>100 || !emailOK(email) || !discipline || discipline.length>100 ||
          phone.length>30 || (phone && (!/^[+0-9 ()\-.]+$/.test(phone) || phone.replace(/\D/g,'').length<7 ||
          phone.replace(/\D/g,'').length>15)) || !linkOK(portfolio) || reason.length>1500 ||
          journey.length>1500 || (d.consent !== undefined && ![true,'on',false,'off',''].includes(d.consent)))
        return reply(400,{message:'Please complete all required fields.'});
      const added = await q(`INSERT INTO draftroom_signups (name,email,discipline,phone,portfolio,reason,journey,commitment_at,consent_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),NOW()) ON CONFLICT(email) DO NOTHING RETURNING id`,
        [name,email,discipline,phone,portfolio,reason,journey]);
      const receipt = 'Application received. An administrator will review it and contact you if it is approved.';
      if (!added.length) return reply(200,{message:receipt});
      if ([true,'on'].includes(d.consent)) {
        const token = await subscribe(q, email, 'waitlist');
        if (token) await sendMail(email, 'Welcome to DraftRoom updates',
          'You opted in to DraftRoom launch news. We will send occasional community updates.' + unsubscribeLine(token));
      }
      return reply(200,{message:receipt});
    }
    if (route === 'newsletter/subscribe') {
      if (await limited('newsletter-subscribe', 10, 600)) return;
      const email = text(d.email).toLowerCase();
      if (!emailOK(email) || ![true,'on'].includes(d.consent)) return reply(400,{message:'Enter a valid email and confirm your subscription.'});
      const token = await subscribe(q, email, 'newsletter');
      if (token) await sendMail(email, 'Welcome to DraftRoom updates',
        'You are subscribed to DraftRoom newsletter and launch updates.' + unsubscribeLine(token));
      const receipt = mailReady()
        ? 'Thanks. If this address is new, check your email for confirmation.'
        : 'Your subscription is recorded.';
      return reply(200,{message:receipt});
    }
    if (route === 'newsletter/unsubscribe') {
      if (await limited('newsletter-unsubscribe', 20, 600)) return;
      const token = text(d.token);
      if (!token) return reply(400,{message:'This unsubscribe link is invalid.'});
      await q('UPDATE dr_subscribers SET active=FALSE WHERE unsubscribe_token=$1',[token]);
      return reply(200,{message:'You have been unsubscribed from DraftRoom updates.'});
    }
    if (route === 'password-reset/request') {
      const email=text(d.email).toLowerCase();
      if (await limited('password-reset', 5, 900, email || clientIp(req))) return;
      if (!emailOK(email)) return reply(400,{message:'Enter a valid email address.'});
      if (!mailReady() || !siteUrl()) return reply(503,{message:'Password reset email is unavailable. Contact a DraftRoom administrator for help.'});
      const account=(await q('SELECT id,name FROM dr_accounts WHERE email=$1',[email]))[0];
      if (account) {
        const raw=randomBytes(32).toString('base64url');
        await sql.transaction([
          sql.query('DELETE FROM dr_password_resets WHERE account_id=$1',[account.id]),
          sql.query("INSERT INTO dr_password_resets (token,account_id,expires) VALUES ($1,$2,NOW()+INTERVAL '30 minutes')",[hash(raw),account.id])
        ]);
        await sendMail(email,'Reset your DraftRoom password',`Hello ${account.name},\n\nUse this one-time link within 30 minutes to choose a new password:\n${siteUrl()}/#reset=${raw}\n\nIf you did not request this, you can ignore this email.`);
      }
      return reply(200,{message:'If an account matches that email, a password reset link has been sent.'});
    }
    if (route === 'password-reset/complete') {
      if (await limited('password-reset-complete', 10, 900)) return;
      const raw=text(d.token), password=text(d.password);
      if (!raw || password.length<12 || password.length>128) return reply(400,{message:'Use a reset link and a password between 12 and 128 characters.'});
      const reset=(await q('SELECT account_id FROM dr_password_resets WHERE token=$1 AND expires>NOW()',[hash(raw)]))[0];
      if (!reset) return reply(400,{message:'This reset link has expired or was already used. Request a new one.'});
      await sql.transaction([
        sql.query('UPDATE dr_accounts SET password=$1 WHERE id=$2',[passwordHash(password),reset.account_id]),
        sql.query('DELETE FROM dr_password_resets WHERE account_id=$1',[reset.account_id]),
        sql.query('DELETE FROM dr_sessions WHERE account_id=$1',[reset.account_id])
      ]);
      return reply(200,{message:'Password updated. Log in with your new password.'});
    }
    if (route === 'login') {
      const email=text(d.email).toLowerCase(), password=text(d.password);
      if (await limited('login', 20, 900)) return;
      if (email && await limited('login-email', 30, 900, email)) return;
      if (!password || password.length > 128) return reply(400,{message:'Email or password is incorrect.'});
      if (email === text(process.env.ADMIN_EMAIL).toLowerCase() && email && process.env.ADMIN_PASSWORD?.length >= 12) {
        const found=await q('SELECT id FROM dr_accounts WHERE email=$1',[email]);
        if (!found.length) await q(`INSERT INTO dr_accounts (email,name,password,role) VALUES ($1,$2,$3,'admin')
          ON CONFLICT(email) DO NOTHING`,[email,'DraftRoom Admin',passwordHash(process.env.ADMIN_PASSWORD)]);
      }
      const account=(await q('SELECT * FROM dr_accounts WHERE email=$1',[email]))[0];
      if (!account) {
        if (!dummyHash) dummyHash = passwordHash('draftroom-dummy-password');
        matches(password, dummyHash);
        return reply(400,{message:'Email or password is incorrect.'});
      }
      if (!matches(password,account.password)) return reply(400,{message:'Email or password is incorrect.'});
      await session(account.id); return reply(200,{message:'Logged in.'});
    }
    if (route === 'invite/accept') {
      if (await limited('invite-accept', 20, 900)) return;
      const password=text(d.password), invite=hash(text(d.token));
      if (password.length<12 || password.length>128) return reply(400,{message:'Use a password between 12 and 128 characters.'});
      const row=(await q(`SELECT s.* FROM dr_invites i JOIN draftroom_signups s ON s.id=i.application_id
        WHERE i.token=$1 AND i.expires>NOW() AND s.status='approved'`,[invite]))[0];
      if (!row) return reply(400,{message:'This invitation has expired or was already used.'});
      const result=await sql.transaction([
        sql.query(`INSERT INTO dr_accounts (email,name,password,role,discipline) VALUES ($1,$2,$3,'member',$4) RETURNING id`,
          [row.email,row.name,passwordHash(password),row.discipline]),
        sql.query('DELETE FROM dr_invites WHERE token=$1',[invite]),
        sql.query("UPDATE draftroom_signups SET status='active' WHERE id=$1",[row.id])
      ]);
      await session(result[0][0].id); return reply(200,{message:'Account created.'});
    }
    if (route === 'logout') {
      if (token) await q('DELETE FROM dr_sessions WHERE token=$1',[hash(token)]);
      setSession(res,'expired',true); return reply(200,{message:'Logged out.'});
    }
    if (!user) return reply(401,{message:'Please log in first.'});
    if (route.startsWith('admin/') && user.role !== 'admin') return reply(403,{message:'Administrator access required.'});
    if (route.startsWith('attendance/') && !['admin','attendance_manager'].includes(user.role)) return reply(403,{message:'Attendance access is required.'});
    if (route === 'admin/launch') {
      const subject=text(d.subject), body=text(d.body);
      if (!subject || subject.length>150 || /[\r\n]/.test(subject) || !body || body.length>10000)
        return reply(400,{message:'Enter a subject and launch message.'});
      const result=await sendLaunchBatch(q, subject, body);
      if (result.unavailable) return reply(503,{message:'Configure email delivery and APP_BASE_URL before sending.'});
      return reply(200,result);
    }
    if (route === 'admin/mentor') {
      const name=text(d.name),email=text(d.email).toLowerCase(),focus=text(d.focus);
      if (!name || name.length>100 || !emailOK(email) || focus.length>150) return reply(400,{message:'Enter a valid mentor name, email, and focus area.'});
      if (d.id) await q('UPDATE dr_mentors SET name=$1,email=$2,focus=$3,active=$4 WHERE id=$5',[name,email,focus,d.active!==false,d.id]);
      else await q('INSERT INTO dr_mentors (name,email,focus) VALUES ($1,$2,$3)',[name,email,focus]);
      return reply(200,{message:'Mentor saved.'});
    }
    if (route === 'admin/session') {
      const title=text(d.title),starts=text(d.starts_at),mode=text(d.mode),meeting=text(d.meeting_url),locationName=text(d.location);
      const eventId=d.event_id?Number(d.event_id):null;
      if (!title || title.length>150 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(starts) || !['online','in-person'].includes(mode) ||
          !linkOK(meeting) || locationName.length>200 || (mode==='online' && !meeting) || (mode==='in-person' && !locationName))
        return reply(400,{message:'Enter a session title, valid date and time, and the required meeting link or location.'});
      if (eventId && (!Number.isInteger(eventId) || !(await q("SELECT id FROM dr_content WHERE id=$1 AND category='events'",[eventId])).length))
        return reply(400,{message:'Choose a valid event.'});
      if (d.id) {
        await q('UPDATE dr_event_sessions SET title=$1,event_id=$2,starts_at=$3,mode=$4,meeting_url=$5,location=$6 WHERE id=$7',
          [title,eventId,starts.replace('T',' '),mode,meeting,locationName,d.id]);
        return reply(200,{message:'Session updated.'});
      }
      await q('INSERT INTO dr_event_sessions (title,event_id,starts_at,mode,meeting_url,location) VALUES ($1,$2,$3,$4,$5,$6)',
        [title,eventId,starts.replace('T',' '),mode,meeting,locationName]);
      return reply(200,{message:'Session created. Assign mentors to record attendance.'});
    }
    if (route === 'admin/session/mentors') {
      const sessionId=Number(d.session_id),ids=Array.isArray(d.mentor_ids)?[...new Set(d.mentor_ids.map(Number))]:[];
      if (!Number.isInteger(sessionId) || sessionId<1 || ids.some(id=>!Number.isInteger(id)||id<1)) return reply(400,{message:'Choose a valid session and mentors.'});
      const sessionExists=(await q('SELECT id FROM dr_event_sessions WHERE id=$1',[sessionId])).length>0;
      const validMentors=(await q('SELECT id FROM dr_mentors WHERE active=TRUE AND id=ANY($1::bigint[])',[ids])).map(x=>Number(x.id));
      if (!sessionExists || validMentors.length!==ids.length) return reply(400,{message:'A selected session or mentor is no longer available.'});
      await sql.transaction([
        sql.query('DELETE FROM dr_mentor_event_attendance WHERE session_id=$1 AND mentor_id <> ALL($2::bigint[])',[sessionId,ids]),
        ...ids.map(id=>sql.query("INSERT INTO dr_mentor_event_attendance (mentor_id,session_id,status) VALUES ($1,$2,'assigned') ON CONFLICT (mentor_id,session_id) DO NOTHING",[id,sessionId]))
      ]);
      return reply(200,{message:'Mentors assigned to the session.'});
    }
    if (route === 'admin/attendance-access') {
      const accountId=Number(d.account_id),enabled=d.enabled===true;
      if (!Number.isInteger(accountId)||accountId<1) return reply(400,{message:'Choose a member account.'});
      if (enabled) await q("UPDATE dr_accounts SET role='attendance_manager' WHERE id=$1 AND role='member'",[accountId]);
      else await q("UPDATE dr_accounts SET role='member' WHERE id=$1 AND role='attendance_manager'",[accountId]);
      return reply(200,{message:enabled?'Attendance access granted.':'Attendance access removed.'});
    }
    if (route === 'attendance/mark') {
      const attendanceId=Number(d.attendance_id),status=text(d.status);
      if (!Number.isInteger(attendanceId)||attendanceId<1||!['present','absent','assigned'].includes(status)) return reply(400,{message:'Choose a valid attendance status.'});
      await q(`UPDATE dr_mentor_event_attendance SET status=$1,
        confirmed_by=CASE WHEN $1='assigned' THEN NULL ELSE $2 END,
        confirmed_at=CASE WHEN $1='assigned' THEN NULL ELSE NOW() END WHERE id=$3`,[status,user.id,attendanceId]);
      return reply(200,{message:status==='assigned'?'Attendance confirmation cleared.':'Attendance confirmed and recorded.'});
    }
    if (route === 'admin/application') {
      const row=(await q('SELECT * FROM draftroom_signups WHERE id=$1',[d.id]))[0];
      if (!row || !['approved','rejected'].includes(d.status)) return reply(400,{message:'Invalid decision.'});
      if (d.status === 'rejected') {
        await sql.transaction([sql.query("UPDATE draftroom_signups SET status='rejected' WHERE id=$1",[row.id]),
          sql.query('DELETE FROM dr_invites WHERE application_id=$1',[row.id])]);
        return reply(200,{message:'Application rejected.'});
      }
      if ((await q('SELECT id FROM dr_accounts WHERE email=$1',[row.email])).length)
        return reply(200,{message:'This applicant already has an account.'});
      const t=randomBytes(32).toString('base64url');
      await sql.transaction([sql.query("UPDATE draftroom_signups SET status='approved' WHERE id=$1",[row.id]),
        sql.query('DELETE FROM dr_invites WHERE application_id=$1',[row.id]),
        sql.query("INSERT INTO dr_invites VALUES ($1,$2,NOW()+INTERVAL '7 days')",[hash(t),row.id])]);
      const base=(process.env.APP_BASE_URL || ('https://' + process.env.VERCEL_URL)).replace(/\/$/,'');
      const url=base + '/#invite=' + t, sent=await inviteEmail(row.email,row.name,url);
      return reply(200,{message:sent?'Invitation emailed.':'Approved. Email is unavailable. Copy the invitation link.',invite_link:sent?null:url});
    }
    if (route === 'posts') {
      let kind=text(d.kind);
      const title=text(d.title),body=text(d.body);
      if (!['discussion','announcement','promotion'].includes(kind) || !title || title.length>150 || !body || body.length>5000)
        return reply(400,{message:'Please enter a title and post.'});
      if (kind==='discussion' && /https?:\/\/|\b(upcoming|sponsor\w*|advertis\w*|register now|tickets?)\b/i.test(title+' '+body)) kind='promotion';
      const status=kind==='discussion' || user.role==='admin' ? 'published' : 'pending';
      const result=await q('INSERT INTO dr_posts (author_id,kind,title,body,status) VALUES ($1,$2,$3,$4,$5) RETURNING id',[user.id,kind,title,body,status]);
      const postId=result[0][0].id;
      let attachments=d.attachments;
      if (typeof attachments==='string') { try { attachments=JSON.parse(attachments); } catch { attachments=[]; } }
      if (!Array.isArray(attachments)) attachments=[];
      for (const att of attachments.slice(0,8)) {
        if (!att || typeof att!=='object') continue;
        const attType=text(att.type), attUrl=text(att.url), attAlt=text(att.alt_text).slice(0,200);
        const photoOk=attType==='photo' && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(attUrl) && attUrl.length<=520000;
        const linkOk=(attType==='video'||attType==='link') && linkOK(attUrl);
        if (photoOk || linkOk) {
          await q('INSERT INTO dr_post_attachments (post_id,type,url,alt_text) VALUES ($1,$2,$3,$4)',
            [postId,attType,attUrl,attAlt]);
        }
      }
      return reply(200,{message:status==='published'?'Post published.':'Submitted for admin review.',id:postId});
    }
    if (route === 'admin/post') {
      if (!['published','rejected','hidden'].includes(d.status)) return reply(400,{message:'Invalid decision.'});
      await q("UPDATE dr_posts SET status=$1 WHERE id=$2 AND status IN ('pending','published')",[d.status,d.id]);
      return reply(200,{message:'Post reviewed.'});
    }
    if (route === 'posts/comment') {
      const postId=Number(d.post_id), body=text(d.body);
      if (!postId || postId<1 || !body || body.length>1000) return reply(400,{message:'Enter a valid comment.'});
      if (!(await q('SELECT id FROM dr_posts WHERE id=$1',[postId])).length) return reply(400,{message:'Post not found.'});
      await q('INSERT INTO dr_post_comments (post_id,author_id,body) VALUES ($1,$2,$3)',[postId,user.id,body]);
      return reply(200,{message:'Comment added.'});
    }
    if (route === 'posts/like') {
      const postId=Number(d.post_id);
      if (!postId || postId<1) return reply(400,{message:'Invalid post.'});
      if (!(await q('SELECT id FROM dr_posts WHERE id=$1',[postId])).length) return reply(400,{message:'Post not found.'});
      const existing=await q('SELECT id FROM dr_post_likes WHERE post_id=$1 AND author_id=$2',[postId,user.id]);
      if (existing.length) {
        await q('DELETE FROM dr_post_likes WHERE id=$1',[existing[0][0].id]);
        return reply(200,{message:'Like removed.',liked:false});
      }
      await q('INSERT INTO dr_post_likes (post_id,author_id) VALUES ($1,$2)',[postId,user.id]);
      return reply(200,{message:'Post liked.',liked:true});
    }
    if (route === 'posts/share') {
      const postId=Number(d.post_id);
      if (!postId || postId<1) return reply(400,{message:'Invalid post.'});
      if (!(await q('SELECT id FROM dr_posts WHERE id=$1',[postId])).length) return reply(400,{message:'Post not found.'});
      await q('INSERT INTO dr_post_shares (post_id,author_id) VALUES ($1,$2)',[postId,user.id]);
      return reply(200,{message:'Post shared.'});
    }
    if (route === 'portfolio') {
      const bio=text(d.bio),skills=text(d.skills),link=text(d.link),avatar=text(d.avatar_url),projects=d.projects || [];
      if (bio.length>1500 || skills.length>500 || !linkOK(link) || !safeImage(avatar) || !Array.isArray(projects) || projects.length>20)
        return reply(400,{message:'Please check your portfolio details.'});
      const clean=projects.map(p=>({title:text(p.title),description:text(p.description),url:text(p.url)}));
      if (clean.some(p=>!p.title || p.title.length>150 || p.description.length>1500 || !linkOK(p.url)))
        return reply(400,{message:'Please check your project details.'});
      await q(`INSERT INTO dr_portfolios (account_id,bio,skills,link,avatar_url,projects) VALUES ($1,$2,$3,$4,$5,$6::jsonb)
        ON CONFLICT(account_id) DO UPDATE SET bio=EXCLUDED.bio,skills=EXCLUDED.skills,link=EXCLUDED.link,avatar_url=EXCLUDED.avatar_url,
        projects=EXCLUDED.projects,recommended=FALSE,updated=NOW()`,[user.id,bio,skills,link,avatar,JSON.stringify(clean)]);
      return reply(200,{message:'Portfolio saved for members. An admin can recommend it publicly.'});
    }
    if (route === 'admin/portfolio') {
      await q('UPDATE dr_portfolios SET recommended=$1 WHERE account_id=$2',[d.recommended===true,d.account_id]);
      return reply(200,{message:'Recommendation updated.'});
    }
    if (route === 'admin/content') {
      const category=text(d.category),title=text(d.title),body=text(d.body),link=text(d.link),image=text(d.image_url),date=text(d.event_date),published=d.published===true;
      const parsedDate=date?new Date(date+'T00:00:00.000Z'):null;
      const validDate=!date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0,10)===date);
      if (!categories.has(category) || !title || title.length>150 || !body || body.length>5000 || !linkOK(link) ||
          !safeImage(image) || !validDate || (category==='events' && !date))
        return reply(400,{message:'Please check the content details.'});
      const eventDate=category==='events'?date:null, imageUrl=image;
      if (d.id) await q('UPDATE dr_content SET category=$1,title=$2,body=$3,link=$4,published=$5,event_date=$6,image_url=$7,updated=NOW() WHERE id=$8',
        [category,title,body,link,published,eventDate,imageUrl,d.id]);
      else await q('INSERT INTO dr_content (category,title,body,link,published,event_date,image_url) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [category,title,body,link,published,eventDate,imageUrl]);
      return reply(200,{message:'Website content saved.'});
    }
    if (route === 'admin/content/delete') {
      const id=Number(d.id);
      if (!Number.isInteger(id) || id<1) return reply(400,{message:'Select a content item to remove.'});
      await q('DELETE FROM dr_content WHERE id=$1',[id]);
      return reply(200,{message:'Website content removed.'});
    }
    return reply(404,{message:'Page not found.'});
  } catch (error) {
    console.error('DraftRoom request failed.', req?.method, req?.query?.route || 'unknown', error?.code || error?.name || 'Error', error?.message || String(error));
    return reply(503,{message:'The platform is temporarily unavailable. Please try again later.'});
  }
}
