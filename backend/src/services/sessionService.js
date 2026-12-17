const db = require('../config/database');
const { ensureSecuritySchema } = require('../config/securitySchema');
const { hash, secret, httpError, production } = require('../utils/security');
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(v => v.trim().split('=')).filter(v => v.length === 2));
}
async function createSession(user, req) {
  await ensureSecuritySchema(db);
  const token = secret(), csrf = secret();
  const maxAge = await db.transaction(async () => {
    const current = await db.getAsync('SELECT id, ativo, activation_pending, senha_hash, perfil, two_factor_secret, tenant_id,account_deleted_at FROM Usuarios WHERE id = ?', [user.id]);
    if (!current || current.ativo !== 1 || current.activation_pending || current.account_deleted_at) throw httpError(401, 'Conta indisponível.');
    if (!req.accountOnly && !current.tenant_id && ['Administrador','Gerente','Recepcionista'].includes(current.perfil)) {
      throw httpError(403, 'Acesse Minha conta para administrar seu cadastro pessoal.');
    }
    if (!req.accountOnly && current.tenant_id && current.perfil !== 'Cliente') {
      const closing = require('./arenaClosureService');
      const closure = await closing.find(current.tenant_id);
      if (closure && closing.reachedCutoff(closure) && current.id !== closure.usuario_id) throw httpError(403, 'A operação desta arena foi encerrada.');
    }
    if (user.senha_hash && (user.senha_hash !== current.senha_hash || user.perfil !== current.perfil || user.two_factor_secret !== current.two_factor_secret)) throw httpError(401, 'Credenciais alteradas. Faça login novamente.');
    const lifetime = (current.perfil === 'Cliente' ? 7 * 24 : 8) * 3600000;
    const now = Date.now();
    await db.runAsync('INSERT INTO AuthSessions(token_hash,csrf_hash,usuario_id,tenant_id,password_hash,perfil,expires,created,account_only) VALUES(?,?,?,?,?,?,?,?,?)',
      [hash(token), hash(csrf), current.id, current.tenant_id, hash(current.senha_hash), current.perfil, now + lifetime, now, Number(Boolean(req.accountOnly))]);
    return lifetime;
  });
  return { token, csrf, maxAge };
}
function setSessionCookies(res, { token, csrf, maxAge }) {
  res.set('Cache-Control', 'no-store');
  res.cookie('cm_session', token, { httpOnly: true, secure: production(), sameSite: 'lax', path: '/', maxAge });
  res.cookie('cm_csrf', csrf, { secure: production(), sameSite: 'lax', path: '/', maxAge });
}
async function issueSession(user, req, res) {
  setSessionCookies(res, await createSession(user, req));
}
async function authenticate(req) {
  await ensureSecuritySchema(db);
  const cookie = cookies(req);
  const token = cookie.cm_session;
  if (!token) throw httpError(401, 'Sessão não fornecida. Faça login novamente.');
  const result = await db.getAsync(`
    SELECT s.token_hash, s.csrf_hash, s.usuario_id, s.tenant_id, s.password_hash, s.perfil, s.expires, s.revoked,s.account_only,
      u.id, u.nome, u.email, u.perfil AS usuario_perfil, u.tenant_id AS usuario_tenant_id, u.ativo, u.activation_pending, u.senha_hash
    FROM AuthSessions s LEFT JOIN Usuarios u ON u.id = s.usuario_id
    WHERE s.token_hash = ? AND s.revoked = 0 AND s.expires > ?`, [hash(token), Date.now()]);
  if (!result) throw httpError(401, 'Sessão expirada ou revogada.');
  const { id, nome, email, usuario_perfil: perfil, usuario_tenant_id: tenant_id, ativo, activation_pending, senha_hash, ...session } = result;
  if (id === null || ativo !== 1 || activation_pending || hash(senha_hash) !== session.password_hash || perfil !== session.perfil || tenant_id !== session.tenant_id) throw httpError(401, 'Sessão revogada. Faça login novamente.');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (hash(req.headers['x-csrf-token'] || '') !== session.csrf_hash) throw httpError(403, 'Verificação de segurança inválida. Atualize a página.');
  }
  req.authSession = session;
  return { id, nome, email, perfil, tenant_id, ativo, activation_pending };
}
async function revokeUser(id) {
  await ensureSecuritySchema(db);
  await db.runAsync('UPDATE AuthSessions SET revoked = 1 WHERE usuario_id = ?', [id]);
}
async function logout(req, res) {
  if (req.authSession) await db.runAsync('UPDATE AuthSessions SET revoked = 1 WHERE token_hash = ?', [req.authSession.token_hash]);
  res.clearCookie('cm_session', { path: '/' });
  res.clearCookie('cm_csrf', { path: '/' });
}
module.exports = { issueSession, createSession, setSessionCookies, authenticate, revokeUser, logout, cookies };
