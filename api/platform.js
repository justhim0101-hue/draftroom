import { database } from '../lib/database.js';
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
      projects JSONB NOT NULL DEFAULT '[]', recommended BOOLEAN NOT NULL DEFAULT FALSE,
      updated TIMESTAMPTZ NOT NULL DEFAULT NOW())`),
    sql.query(`CREATE TABLE IF NOT EXISTS dr_content (
      id SERIAL PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      link TEXT NOT NULL, published BOOLEAN NOT NULL DEFAULT FALSE, updated TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
  ]).catch(e => { schemaReady = undefined; throw e; });
  await schemaReady;
}
function cookieToken(req) {
  return (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('draftroom_session='))?.slice(18) || '';
}
function setSession(res, token, clear = false) {
  res.setHeader('Set-Cookie', 'draftroom_session=' + token + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + (clear ? 0 : 604800));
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
  const reply = (status, data) => res.status(status).json(JSON.parse(JSON.stringify(data, (key, value) =>
    ['id','account_id','author_id'].includes(key) && typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value)));
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) return reply(503,{message:'Database connection is not configured.'});
  try {
    const sql = database(connectionString);
    await initialize(sql);
    const q = (query, params = []) => sql.query(query, params);
    const token = cookieToken(req);
    const user = token ? (await q(`SELECT a.id,a.name,a.email,a.role,a.discipline FROM dr_accounts a
      JOIN dr_sessions s ON s.account_id=a.id WHERE s.token=$1 AND s.expires>NOW()`,[hash(token)]))[0] : null;
    const route = text(req.query.route);
    const portfolios = async (mode, id) => q(`SELECT p.*,a.name,a.discipline FROM dr_portfolios p
      JOIN dr_accounts a ON a.id=p.account_id ` + (mode === 'public' ? 'WHERE p.recommended=TRUE' : mode === 'mine' ? 'WHERE p.account_id=$1' : '') +
      ' ORDER BY p.updated DESC', mode === 'mine' ? [id] : []);
    const posts = async all => q(`SELECT p.*,a.name AS author FROM dr_posts p JOIN dr_accounts a ON a.id=p.author_id ` +
      (all ? '' : "WHERE p.status='published' ") + 'ORDER BY p.id DESC');
    const session = async id => {
      const t = randomBytes(32).toString('base64url');
      await q("INSERT INTO dr_sessions VALUES ($1,$2,NOW()+INTERVAL '7 days')",[hash(t),id]);
      setSession(res,t);
    };
    if (req.method === 'GET') {
      if (route === 'bootstrap') return reply(200,{user:user || null,
        content:await q('SELECT * FROM dr_content WHERE published=TRUE ORDER BY id DESC'), portfolios:await portfolios('public')});
      if (!user) return reply(401,{message:'Please log in first.'});
      if (route === 'member') return reply(200,{posts:await posts(false),portfolios:await portfolios('all'),mine:await portfolios('mine',user.id)});
      if (route === 'admin' && user.role === 'admin') return reply(200,{
        applications:await q('SELECT * FROM draftroom_signups ORDER BY id DESC'),
        posts:await posts(true),portfolios:await portfolios('all'),content:await q('SELECT * FROM dr_content ORDER BY id DESC')});
      return reply(403,{message:'Administrator access required.'});
    }
    if (req.method !== 'POST') return reply(405,{message:'Method not allowed.'});
    const d = req.body || {};
    if (route === 'join') {
      const name=text(d.name), email=text(d.email).toLowerCase(), discipline=text(d.discipline), phone=text(d.phone);
      const portfolio=text(d.portfolio), reason=text(d.reason), journey=text(d.journey);
      if (!name || name.length>100 || !emailOK(email) || !discipline || discipline.length>100 ||
          phone.length>30 || !/^[+0-9 ()\-.]+$/.test(phone) || phone.replace(/\D/g,'').length<7 ||
          phone.replace(/\D/g,'').length>15 || !linkOK(portfolio) || !reason || reason.length>1500 ||
          !journey || journey.length>1500 || ![true,'on'].includes(d.consent) || ![true,'on'].includes(d.commitment))
        return reply(400,{message:'Please complete all required fields and confirm consent.'});
      await q(`INSERT INTO draftroom_signups (name,email,discipline,phone,portfolio,reason,journey,commitment_at,consent_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),NOW()) ON CONFLICT(email) DO NOTHING`,
        [name,email,discipline,phone,portfolio,reason,journey]);
      return reply(200,{message:'Application received. The DraftRoom team will review it.'});
    }
    if (route === 'login') {
      const email=text(d.email).toLowerCase(), password=text(d.password);
      if (email === text(process.env.ADMIN_EMAIL).toLowerCase() && email && process.env.ADMIN_PASSWORD?.length >= 12) {
        const found=await q('SELECT id FROM dr_accounts WHERE email=$1',[email]);
        if (!found.length) await q(`INSERT INTO dr_accounts (email,name,password,role) VALUES ($1,$2,$3,'admin')
          ON CONFLICT(email) DO NOTHING`,[email,'DraftRoom Admin',passwordHash(process.env.ADMIN_PASSWORD)]);
      }
      const account=(await q('SELECT * FROM dr_accounts WHERE email=$1',[email]))[0];
      if (!account || !matches(password,account.password)) return reply(400,{message:'Email or password is incorrect.'});
      await session(account.id); return reply(200,{message:'Logged in.'});
    }
    if (route === 'invite/accept') {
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
      await q('INSERT INTO dr_posts (author_id,kind,title,body,status) VALUES ($1,$2,$3,$4,$5)',[user.id,kind,title,body,status]);
      return reply(200,{message:status==='published'?'Post published.':'Submitted for admin review.'});
    }
    if (route === 'admin/post') {
      if (!['published','rejected','hidden'].includes(d.status)) return reply(400,{message:'Invalid decision.'});
      await q("UPDATE dr_posts SET status=$1 WHERE id=$2 AND status IN ('pending','published')",[d.status,d.id]);
      return reply(200,{message:'Post reviewed.'});
    }
    if (route === 'portfolio') {
      const bio=text(d.bio),skills=text(d.skills),link=text(d.link),projects=d.projects || [];
      if (bio.length>1500 || skills.length>500 || !linkOK(link) || !Array.isArray(projects) || projects.length>20)
        return reply(400,{message:'Please check your portfolio details.'});
      const clean=projects.map(p=>({title:text(p.title),description:text(p.description),url:text(p.url)}));
      if (clean.some(p=>!p.title || p.title.length>150 || p.description.length>1500 || !linkOK(p.url)))
        return reply(400,{message:'Please check your project details.'});
      await q(`INSERT INTO dr_portfolios (account_id,bio,skills,link,projects) VALUES ($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT(account_id) DO UPDATE SET bio=EXCLUDED.bio,skills=EXCLUDED.skills,link=EXCLUDED.link,
        projects=EXCLUDED.projects,recommended=FALSE,updated=NOW()`,[user.id,bio,skills,link,JSON.stringify(clean)]);
      return reply(200,{message:'Portfolio saved for members. An admin can recommend it publicly.'});
    }
    if (route === 'admin/portfolio') {
      await q('UPDATE dr_portfolios SET recommended=$1 WHERE account_id=$2',[d.recommended===true,d.account_id]);
      return reply(200,{message:'Recommendation updated.'});
    }
    if (route === 'admin/content') {
      const category=text(d.category),title=text(d.title),body=text(d.body),link=text(d.link),published=d.published===true;
      if (!categories.has(category) || !title || title.length>150 || !body || body.length>5000 || !linkOK(link))
        return reply(400,{message:'Please check the content details.'});
      if (d.id) await q('UPDATE dr_content SET category=$1,title=$2,body=$3,link=$4,published=$5,updated=NOW() WHERE id=$6',
        [category,title,body,link,published,d.id]);
      else await q('INSERT INTO dr_content (category,title,body,link,published) VALUES ($1,$2,$3,$4,$5)',
        [category,title,body,link,published]);
      return reply(200,{message:'Website content saved.'});
    }
    return reply(404,{message:'Page not found.'});
  } catch (error) {
    console.error('DraftRoom request failed.', req?.method, req?.query?.route || 'unknown', error?.code || error?.name || 'Error', error?.message || String(error));
    return reply(503,{message:'The platform is temporarily unavailable. Please try again later.'});
  }
}
