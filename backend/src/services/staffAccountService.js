const db = require('../config/database');
const { hash, httpError, secret } = require('../utils/security');
const sessions = require('./sessionService');
const closing = require('./arenaClosureService');
const privacy = require('./privacyDeletion');
const { logArenaAuditEvent } = require('../utils/auditLogger');

const roles = new Set(['Administrador', 'Gerente', 'Recepcionista']);

function requireStaff(actor) {
  if (!roles.has(actor.perfil)) throw httpError(403, 'Esta opção é exclusiva da equipe de gestão.');
}

async function prove(req) {
  requireStaff(req.user);
  const password = req.body?.senha_atual;
  if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) throw httpError(403, 'Confirme sua senha atual.');
  await require('../middlewares/reauthenticate').reauthenticate(req);
}

const ownedArenas = id => db.allAsync(`SELECT a.id,a.nome,a.status,c.finalizado_em,c.corte
  FROM ResponsaveisCadastroArena o JOIN Arenas a ON a.id=o.arena_id
  LEFT JOIN ArenaClosures c ON c.tenant_id=a.id WHERE o.usuario_id=? ORDER BY a.id`, [id]);

async function preview(actor) {
  requireStaff(actor);
  const ownerships = await ownedArenas(actor.id);
  const team = actor.tenant_id && await db.getAsync('SELECT id,nome,status FROM Arenas WHERE id=?', [actor.tenant_id]);
  const memberships = await db.allAsync(`SELECT a.id,a.nome FROM ClientMemberships m JOIN Arenas a ON a.id=m.tenant_id
    WHERE m.usuario_id=? AND m.verified=1 ORDER BY a.id`, [actor.id]);
  const transfers = await db.allAsync(`SELECT t.id,t.tenant_id,t.titular_id,t.destinatario_id,t.expires,a.nome AS arena,
    u.nome AS destinatario FROM ArenaOwnershipTransfers t JOIN Arenas a ON a.id=t.tenant_id
    JOIN Usuarios u ON u.id=t.destinatario_id WHERE t.estado='pendente' AND t.expires>? AND (t.titular_id=? OR t.destinatario_id=?)
    ORDER BY t.tenant_id`, [Date.now(), actor.id, actor.id]);
  const arenas = [];
  const impedimentos = [];
  for (const arena of ownerships) {
    const concluida = Boolean(arena.finalizado_em);
    const removed = arena.status === -1 && !concluida;
    const item = { id: arena.id, nome: arena.nome, estado: concluida ? 'encerrada' : removed ? 'remocao_legada' : arena.corte ? 'em_encerramento' : 'ativa',
      candidatos: [] };
    if (removed) {
      impedimentos.push({ arena_id: arena.id, arena: arena.nome, tipo: 'remocao_legada' });
    } else if (!concluida && arena.corte) {
      impedimentos.push({ arena_id: arena.id, arena: arena.nome, tipo: 'encerramento_em_andamento',
        detalhes: (await closing.preview(arena.id)).impedimentos });
    } else if (!concluida) {
      item.candidatos = await db.allAsync(`SELECT id,nome FROM Usuarios WHERE tenant_id=? AND id!=? AND perfil IN ('Administrador','Gerente')
        AND ativo=1 AND activation_pending=0 ORDER BY nome,id`, [arena.id, actor.id]);
      impedimentos.push({ arena_id: arena.id, arena: arena.nome, tipo: 'transferir_ou_encerrar' });
    }
    arenas.push(item);
  }
  if (team && team.status !== -1 && actor.perfil === 'Administrador' && !ownerships.some(arena => arena.id === team.id)) {
    const owner = await db.getAsync(`SELECT 1 FROM ResponsaveisCadastroArena o JOIN Usuarios u ON u.id=o.usuario_id
      WHERE o.arena_id=? AND u.tenant_id=? AND u.ativo=1 AND u.perfil='Administrador' AND u.activation_pending=0`, [team.id, team.id]);
    const done = await db.getAsync('SELECT 1 FROM ArenaClosures WHERE tenant_id=? AND finalizado_em IS NOT NULL', [team.id]);
    if (!owner && !done) impedimentos.push({ arena_id: team.id, arena: team.nome, tipo: 'titularidade_nao_verificada' });
  }
  const result = { equipe: team || null, vinculos_cliente: memberships, titularidades: arenas, transferencias: transfers,
    impedimentos, pode_excluir: !impedimentos.length };
  return { ...result, revisao: hash(JSON.stringify(result)), usuario_id: actor.id };
}

async function removeSelf(req, res) {
  const person = req.user;
  const id = person.id;
  await db.transaction(async () => {
    await prove(req);
    const state = await preview(person);
    if (!state.pode_excluir) throw httpError(409, 'Resolva os impedimentos da conta antes de excluir.');
    if (state.revisao !== req.body.revisao) throw httpError(409, 'O impacto da exclusão mudou. Consulte o resumo atualizado.');
    await privacy.stage(id);
  });
  await privacy.complete(id);
  await sessions.logout(req, res);
  return { success: true };
}

async function requestTransfer(req) {
  const { arena_id: tenant, destinatario_id: candidate } = req.body || {};
  if (![tenant,candidate].every(id => Number.isSafeInteger(id) && id > 0) || candidate === req.user.id) throw httpError(400, 'Selecione outro administrador ou gerente da arena.');
  return db.transaction(async () => {
    await prove(req);
    const allowed = await db.getAsync(`SELECT 1 FROM ResponsaveisCadastroArena r JOIN Arenas a ON a.id=r.arena_id
      WHERE r.arena_id=? AND r.usuario_id=? AND a.status!=-1`, [tenant, req.user.id]);
    if (!allowed || req.user.perfil !== 'Administrador') throw httpError(403, 'Somente o titular pode solicitar a transferência.');
    await closing.assertOpen(tenant);
    if (!await eligible(tenant,candidate)) throw httpError(400, 'Selecione um administrador ou gerente ativo da mesma arena.');
    await db.runAsync("UPDATE ArenaOwnershipTransfers SET estado='cancelada' WHERE tenant_id=? AND estado='pendente'", [tenant]);
    await db.runAsync(`INSERT INTO ArenaOwnershipTransfers(id,tenant_id,titular_id,destinatario_id,expires,estado)
      VALUES (?,?,?,?,?,'pendente')`, [secret(),tenant,req.user.id,candidate,Date.now()+24*60*60*1000]);
    await logArenaAuditEvent(tenant,req.user.id,'Transferência de titularidade solicitada','Aguardando aceite do administrador indicado.');
    return preview(req.user);
  });
}

const eligible = (tenant,id) => db.getAsync(`SELECT perfil FROM Usuarios WHERE id=? AND tenant_id=? AND perfil IN ('Administrador','Gerente')
  AND ativo=1 AND activation_pending=0`, [id,tenant]);

async function decideTransfer(req) {
  const action = req.body?.acao;
  if (!['aceitar','recusar','cancelar'].includes(action)) throw httpError(400, 'Escolha uma ação válida.');
  return db.transaction(async () => {
    await prove(req);
    const t = await db.getAsync(`SELECT * FROM ArenaOwnershipTransfers WHERE id=? AND estado='pendente' AND expires>?
      AND ${action === 'cancelar' ? 'titular_id' : 'destinatario_id'}=?`, [req.params.id,Date.now(),req.user.id]);
    if (!t) throw httpError(404, 'Transferência indisponível ou expirada.');
    let promoted = false;
    if (action === 'aceitar') {
      await closing.assertOpen(t.tenant_id);
      const candidate = await eligible(t.tenant_id,t.destinatario_id);
      if (!candidate) throw httpError(409, 'O integrante indicado não está mais elegível.');
      const change = await db.runAsync(`UPDATE ResponsaveisCadastroArena SET usuario_id=? WHERE arena_id=? AND usuario_id=?
        AND EXISTS (SELECT 1 FROM Arenas WHERE id=? AND status!=-1)`, [t.destinatario_id,t.tenant_id,t.titular_id,t.tenant_id]);
      if (!change.changes) throw httpError(409, 'A titularidade ou a arena mudou.');
      if (candidate.perfil === 'Gerente') {
        await db.runAsync("UPDATE Usuarios SET perfil='Administrador' WHERE id=?", [t.destinatario_id]);
        await sessions.revokeUser(t.destinatario_id);
        promoted = true;
      }
    }
    const status = { aceitar:'aceita', recusar:'recusada', cancelar:'cancelada' }[action];
    await db.runAsync('UPDATE ArenaOwnershipTransfers SET estado=? WHERE id=?', [status,t.id]);
    await logArenaAuditEvent(t.tenant_id,req.user.id,'Transferência de titularidade',`Solicitação ${status}.`);
    if (promoted) return { novo_login: true };
    return preview(req.user);
  });
}

module.exports = { preview, removeSelf, requestTransfer, decideTransfer };
