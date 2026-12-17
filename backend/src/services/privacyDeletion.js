const db = require('../config/database');
const journal = require('./privacyJournal');
const { hash, httpError, secret } = require('../utils/security');
const { logArenaAuditEvent } = require('../utils/auditLogger');
const googleIdentityPrivacy = require('./googleIdentityPrivacy');

const testing = process.env.NODE_ENV === 'test';
const state = () => db.getAsync('SELECT * FROM PrivacyRestoreState WHERE id=1');
const pending = () => db.allAsync('SELECT * FROM PrivacyPending ORDER BY subject');

function uploadDigest(url) {
  const match = typeof url === 'string' && /^\/uploads\/([a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp))$/i.exec(url);
  return match ? hash(match[1].toLowerCase()) : null;
}

const members = id => db.allAsync(`SELECT c.id, c.tenant_id, c.avatar_url FROM ClientMemberships m
  JOIN Clientes c ON c.id=m.cliente_id AND c.tenant_id=m.tenant_id WHERE m.usuario_id=? AND m.verified=1`, [id]);
const ownedUploads = subject => db.allAsync('SELECT digest FROM PrivacyPersonalUploads WHERE subject=? ORDER BY digest', [subject]);

const arenaState = `SELECT a.id, a.privacy_key, a.status=-1 AS removed, u.privacy_subject AS owner,
  c.solicitado_em AS closing, c.finalizado_em AS closed, c.corte AS cutoff,
  (a.gateway_access_token IS NOT NULL OR a.gateway_user_id IS NOT NULL OR a.gateway_device_id IS NOT NULL
    OR a.gateway_public_key IS NOT NULL OR a.chave_pix IS NOT NULL) AS payment_credentials
  FROM Arenas a LEFT JOIN ResponsaveisCadastroArena r ON r.arena_id=a.id
  LEFT JOIN Usuarios u ON u.id=r.usuario_id LEFT JOIN ArenaClosures c ON c.tenant_id=a.id`;

async function stage(id) {
  const account = await db.getAsync('SELECT id,privacy_subject,ativo,tenant_id FROM Usuarios WHERE id=?', [id]);
  if (!account?.ativo) throw httpError(401, 'Sessão expirada ou revogada.');
  if (!account.privacy_subject) throw httpError(503, 'A identidade ainda não foi vinculada ao registro de privacidade.');
  const dependencies = await db.allAsync(`${arenaState} WHERE a.id=? OR r.usuario_id=? ORDER BY a.id`, [account.tenant_id,id]);
  const uploads = (await ownedUploads(account.privacy_subject)).map(row => row.digest);
  const safeguards = dependencies.map(({ privacy_key, removed, owner, closing, closed, cutoff }) => ({
    arena: privacy_key, removed, owner, closing, closed, cutoff,
  }));
  const googleIdentities = await googleIdentityPrivacy.digestsForAccount(id);
  await googleIdentityPrivacy.remember(googleIdentities);
  const payload = JSON.stringify({ at: new Date().toISOString(), uploads, safeguards, googleIdentities });
  await db.runAsync('INSERT INTO PrivacyPending(subject,payload) VALUES (?,?)', [account.privacy_subject,payload]);
  await db.runAsync('UPDATE Usuarios SET ativo=0 WHERE id=?', [id]);
  await db.runAsync('UPDATE AuthSessions SET revoked=1 WHERE usuario_id=?', [id]);
}

async function verifyArenas(safeguards) {
  for (const expected of safeguards) {
    const arena = await db.getAsync(`${arenaState} WHERE a.privacy_key=?`, [expected.arena]);
    if (!arena) continue;
    if (arena.removed !== expected.removed || arena.owner !== expected.owner || arena.closing !== expected.closing ||
        arena.closed !== expected.closed || arena.cutoff !== expected.cutoff || (arena.closed && arena.payment_credentials)) {
      throw new journal.PrivacyRestoreError('Restauração exige revisão da titularidade ou do encerramento de uma arena.');
    }
  }
}

async function apply(event, { restored = false } = {}) {
  const { at, uploads, safeguards, googleIdentities = [] } = JSON.parse(event.payload);
  if (restored) await verifyArenas(safeguards);
  await googleIdentityPrivacy.remember(googleIdentities);
  for (const digest of uploads) await db.runAsync('INSERT OR IGNORE INTO PrivacyDeniedUploads(digest) VALUES (?)', [digest]);
  const account = await db.getAsync('SELECT id,tenant_id,perfil,account_deleted_at FROM Usuarios WHERE privacy_subject=?', [event.subject]);
  if (account && !account.account_deleted_at) {
    for (const { digest } of await ownedUploads(event.subject)) {
      await db.runAsync('INSERT OR IGNORE INTO PrivacyDeniedUploads(digest) VALUES (?)', [digest]);
    }
    for (const member of await members(account.id)) {
      await db.runAsync(`UPDATE Clientes SET nome='Conta removida',email=NULL,telefone=NULL,cpf=NULL,avatar_url=NULL,ativo=0
        WHERE id=? AND tenant_id=?`, [member.id,member.tenant_id]);
    }
    for (const table of ['RecoveryChallenges','ExternalIdentities','MfaEnrollment','MfaRecovery','ConvitesAtivacao','ClientMemberships','OAuthStates','SessoesAtivas']) {
      await db.runAsync(`DELETE FROM ${table} WHERE usuario_id=?`, [account.id]);
    }
    await db.runAsync('DELETE FROM SessionMfa WHERE token_hash IN (SELECT token_hash FROM AuthSessions WHERE usuario_id=?)', [account.id]);
    await db.runAsync('DELETE FROM AuthSessions WHERE usuario_id=?', [account.id]);
    await db.runAsync("UPDATE ArenaOwnershipTransfers SET estado='cancelada' WHERE estado='pendente' AND (titular_id=? OR destinatario_id=?)", [account.id,account.id]);
    await db.runAsync(`UPDATE Usuarios SET ativo=0,activation_pending=0,nome='Conta removida',email=?,senha_hash=?,
      cliente_id=NULL,tenant_id=NULL,two_factor_secret=NULL,reset_password_token=NULL,reset_password_expires=NULL,account_deleted_at=? WHERE id=?`,
    [`removida-${secret()}@invalid.local`,secret(),at,account.id]);
    for (const { arena } of safeguards) {
      const tenant = await db.getAsync('SELECT id FROM Arenas WHERE privacy_key=?', [arena]);
      if (tenant) await logArenaAuditEvent(tenant.id, account.id,
        account.perfil === 'Cliente' ? 'Conta de atleta excluída' : 'Conta de gestão excluída',
        'Acesso revogado e histórico operacional preservado.');
    }
  }
  await db.runAsync('DELETE FROM PrivacyPersonalUploads WHERE subject=?', [event.subject]);
  await db.runAsync('DELETE FROM PrivacyPending WHERE subject=?', [event.subject]);
  return Boolean(account);
}

async function invalidateRestoredAccess() {
  for (const table of ['AuthSessions','SessionMfa','SessoesAtivas','RecoveryChallenges','MfaEnrollment','OAuthStates','GuestAccess','ConvitesAtivacao']) {
    await db.runAsync(`DELETE FROM ${table}`);
  }
  await db.runAsync("UPDATE ArenaOwnershipTransfers SET estado='cancelada' WHERE estado='pendente'");
  await db.runAsync('UPDATE Usuarios SET reset_password_token=NULL,reset_password_expires=NULL');
}

async function synchronize({ startup = false } = {}) {
  if (testing) {
    await db.transaction(async () => { for (const event of await pending()) await apply(event); });
    return;
  }
  const original = await state();
  const localPending = await pending();
  if (startup && original?.restore_required) {
    const integrity = await db.getAsync('PRAGMA integrity_check');
    if (integrity.integrity_check !== 'ok' || (await db.allAsync('PRAGMA foreign_key_check')).length) {
      throw new journal.PrivacyRestoreError('Cópia restaurada falhou na verificação de integridade.');
    }
  }
  // Commit the independent record before changing the operational checkpoint.
  // Pending requests recovered from an old file are never appended as new events.
  await journal.withJournal(async current => {
    journal.checkCheckpoint(original, current);
    if (!original.restore_required) {
      const oldCopy = startup && current.events.slice(original.position).some(event => !localPending.some(item => item.subject === event.subject));
      if (!oldCopy) for (const event of localPending) await current.append(event.subject,event.payload);
    }
  }, { seal:true });
  await journal.withJournal(async current => db.transaction(async () => {
    const checkpoint = await state();
    journal.checkCheckpoint(checkpoint, current);
    if (startup) {
      // Restore the lookup index even when the operational checkpoint is already current.
      for (const event of current.events.slice(0, checkpoint.position)) {
        const { googleIdentities = [] } = JSON.parse(event.payload);
        await googleIdentityPrivacy.remember(googleIdentities);
      }
    }
    const unapplied = current.events.slice(checkpoint.position);
    const staged = await pending();
    const restoring = Boolean(checkpoint.restore_required) || (startup && unapplied.some(event => !staged.some(item => item.subject === event.subject)));
    if (restoring) {
      if (staged.some(item => !current.events.some(event => event.subject === item.subject && event.payload === item.payload))) {
        throw new journal.PrivacyRestoreError('A cópia contém uma exclusão pendente que não foi confirmada no registro independente.');
      }
      await invalidateRestoredAccess();
    }
    let absent = 0;
    for (const event of unapplied) {
      if (!await apply(event, { restored: restoring })) absent++;
    }
    if (restoring) {
      await db.runAsync('INSERT INTO PrivacyRestoreAudit(from_position,to_position,absent_accounts,verified_at) VALUES (?,?,?,?)',
        [checkpoint.position,current.head.position,absent,new Date().toISOString()]);
    }
    await db.runAsync('UPDATE PrivacyRestoreState SET position=?,signature=?,restore_required=0 WHERE id=1', [current.head.position,current.head.signature]);
  }));
}

let active;
function flush(options) {
  if (!active) active = synchronize(options).finally(() => { active = undefined; });
  return active;
}

async function complete(id) {
  try {
    await flush();
    // Another request may have staged its deletion during the previous flush.
    if (!(await db.getAsync('SELECT account_deleted_at FROM Usuarios WHERE id=?', [id]))?.account_deleted_at) await flush();
  }
  catch (error) {
    require('../utils/safeLogger').forModule('privacyDeletion').error('Exclusão aguardando registro durável.', error);
    throw httpError(503, 'A conta foi bloqueada. A exclusão aguarda confirmação do registro de privacidade.');
  }
  if (!(await db.getAsync('SELECT account_deleted_at FROM Usuarios WHERE id=?', [id]))?.account_deleted_at) {
    throw httpError(503, 'A conta foi bloqueada. A exclusão aguarda confirmação do registro de privacidade.');
  }
}

async function denyUpload(req, res, next) {
  const digest = uploadDigest(`/uploads${req.path}`);
  if (!digest) return next();
  try {
    if (await db.getAsync('SELECT 1 FROM PrivacyDeniedUploads WHERE digest=?', [digest])) return res.sendStatus(404);
    next();
  } catch (error) { next(error); }
}

module.exports = { stage, complete, flush, denyUpload, state };
