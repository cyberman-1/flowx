import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { transaction } from './db.js';

const lifetime = 7 * 86400000;
const digest = token => createHash('sha256').update(token).digest('hex');
const derive = (password, salt) => scryptSync(password, salt, 64, { N: 32768, maxmem: 64 * 1024 ** 2 });

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + derive(password, salt).toString('hex');
}

function verify(password, hash) {
  const [salt, expected] = hash?.split(':') ?? ['unused', '00'.repeat(64)];
  return timingSafeEqual(derive(password, salt), Buffer.from(expected, 'hex')) && Boolean(hash);
}

function cookieOptions(req) {
  return { path: '/', httpOnly: true, sameSite: 'lax', secure: req.secure || process.env.NODE_ENV === 'production' };
}

export function registerAuth(app, db, now) {
  const lookup = db.prepare(`SELECT u.id, u.email, w.id AS workspace_id, w.name, w.slug
    FROM sessions s JOIN users u ON u.id=s.user_id
    JOIN workspaces w ON w.id=s.workspace_id AND w.owner_user_id=u.id
    WHERE s.id=? AND s.expires_at>?`);
  app.use((req, res, next) => {
    const token = req.headers.cookie?.match(/(?:^|;\s*)flowx_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (token) {
      req.sessionId = digest(token);
      const row = lookup.get(req.sessionId, now());
      if (row) {
        req.workspaceId = row.workspace_id;
        req.identity = { user: { id: row.id, email: row.email },
          workspace: { id: row.workspace_id, name: row.name, slug: row.slug } };
      }
    }
    next();
  });

  function issue(req, res, user, workspace, status) {
    const token = randomBytes(32).toString('hex');
    const at = now();
    db.prepare('DELETE FROM sessions WHERE id=? OR expires_at<=?').run(req.sessionId ?? null, at);
    db.prepare('INSERT INTO sessions(id,user_id,workspace_id,expires_at,created_at) VALUES(?,?,?,?,?)')
      .run(digest(token), user.id, workspace.id, at + lifetime, at);
    res.cookie('flowx_session', token, { ...cookieOptions(req), maxAge: lifetime });
    res.status(status).json({ user: { id: user.id, email: user.email }, workspace });
  }

  function credentials(req, res, register) {
    const { email: raw, password, workspaceName } = req.body ?? {};
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
        typeof password !== 'string' || password.length > 1024 || (register && password.length < 8)) {
      return res.status(400).json({ error: 'Enter a valid email and a password of at least 8 characters.' });
    }
    if (!register) {
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if (!verify(password, user?.password_hash)) return res.status(401).json({ error: 'Email or password is incorrect.' });
      const workspace = db.prepare('SELECT id,name,slug FROM workspaces WHERE owner_user_id=?').get(user.id);
      return issue(req, res, user, workspace, 200);
    }
    const user = { id: randomUUID(), email };
    const name = (typeof workspaceName === 'string' && workspaceName.trim().slice(0, 100)) || email.split('@')[0] + ' workspace';
    const prefix = name.toLowerCase().slice(0, 40).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'team';
    const workspace = { id: randomUUID(), name, slug: prefix + '-' + randomBytes(6).toString('hex') };
    const hash = hashPassword(password);
    const created = transaction(db, () => {
      if (!db.prepare('INSERT INTO users VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING')
        .run(user.id, email, hash, now()).changes) return false;
      db.prepare('INSERT INTO workspaces(id,name,slug,owner_user_id,created_at) VALUES(?,?,?,?,?)')
        .run(workspace.id, name, workspace.slug, user.id, now());
      return true;
    });
    if (!created) return res.status(409).json({ error: 'Email already registered. Sign in instead.' });
    issue(req, res, user, workspace, 201);
  }

  app.post('/api/auth/register', (req, res) => credentials(req, res, true));
  app.post('/api/auth/login', (req, res) => credentials(req, res, false));
  app.post('/api/auth/logout', (req, res) => {
    if (req.sessionId) db.prepare('DELETE FROM sessions WHERE id=?').run(req.sessionId);
    res.clearCookie('flowx_session', cookieOptions(req));
    res.status(204).end();
  });
  app.get('/api/auth/me', requireSession, (req, res) => res.json(req.identity));
}

export function requireSession(req, res, next) {
  if (!req.identity) return res.status(401).json({ error: 'Please sign in.' });
  next();
}
