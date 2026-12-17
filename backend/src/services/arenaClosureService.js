const db = require('../config/database');
const dates = require('../utils/dateUtils');
const { hash, httpError } = require('../utils/security');
const { logArenaAuditEvent } = require('../utils/auditLogger');
const subscription = require('./saasSubscriptionCancellation');
const bookings = require('./bookingCancellationService');
const ledger = require('./paymentLedgerService');

const find = (tenantId) => db.getAsync(`SELECT c.*, a.fuso_horario FROM ArenaClosures c
  JOIN Arenas a ON a.id=c.tenant_id WHERE c.tenant_id=?`, [tenantId]);
const reachedCutoff = closure => closure.corte <= dates.getTodayString(closure.fuso_horario || undefined);

async function assertOpen(tenantId) {
  if (await find(tenantId)) throw httpError(403, 'A arena está em encerramento e não aceita novas operações.');
}

async function requireOwner(actor) {
  const owner = actor.perfil === 'Administrador' && await db.getAsync(`SELECT 1 FROM ResponsaveisCadastroArena
    WHERE arena_id=? AND usuario_id=?`, [actor.tenant_id, actor.id]);
  if (!owner) throw httpError(403, 'Somente o titular verificado pode encerrar a arena. Consulte o suporte para validar a titularidade.');
}

const financialPending = tenant => db.allAsync(`SELECT 'pagamento' AS tipo,reserva_id FROM PaymentIntents
  WHERE tenant_id=? AND state IN ('creating','pending','unknown')
  UNION SELECT 'pagamento',t.reserva_id FROM TransacoesGateway t JOIN Reservas r ON r.id=t.reserva_id
    WHERE r.tenant_id=? AND t.status NOT IN ('Pago','Aprovado','Estornado','Chargeback','Cancelado','Rejeitado','Expirado')
  UNION SELECT 'estorno_online',t.reserva_id FROM RefundIntents f JOIN TransacoesGateway t ON t.gateway_ref=f.gateway_ref
    JOIN Reservas r ON r.id=t.reserva_id WHERE r.tenant_id=? AND f.state IN ('pending','unknown')
  ORDER BY reserva_id,tipo`, [tenant, tenant, tenant]);

async function blockers(closure, reservations, arena) {
  if (!closure || closure.finalizado_em) return [];
  const pending = await financialPending(closure.tenant_id);
  const items = reachedCutoff(closure) ? [] : [{ tipo: 'data_corte', data: closure.corte }];
  for (const row of reservations) {
    if (row.status === 'Cancelada' || pending.some(item => item.reserva_id === row.id)) continue;
    const tipo = { 'conciliação': 'pagamento', 'estorno online': 'estorno_online', 'estorno parcial em revisão': 'estorno_parcial',
      'revisão manual': row.saldo_centavos > 0 ? 'devolucao_manual' : 'revisao_registro', 'sem saldo': 'revisao_registro' }[row.classificacao];
    items.push({ tipo, reserva_id: row.id, saldo_centavos: row.saldo_centavos });
  }
  items.push(...pending);
  if (items.some(item => ['pagamento','estorno_online','estorno_parcial'].includes(item.tipo)) &&
      !arena.gateway_access_token && !require('./mercadoPagoOrdersSandbox').settings(arena.id)) {
    items.push({ tipo:'integracao_indisponivel' });
  }
  if (!items.length) items.push({ tipo: 'processamento' });
  return items;
}

async function bookingRows(tenant, cutoff, tracked) {
  const scope = tracked ? 'JOIN ArenaClosureReservations c ON c.reserva_id=r.id AND c.tenant_id=r.tenant_id' : '';
  const window = tracked ? '' : "AND r.data_reserva>=? AND r.status NOT IN ('Cancelada','Concluída','Concluida','Finalizada')";
  return db.allAsync(`SELECT r.id,r.grupo_id,r.data_reserva,r.status,r.status_pagamento,r.valor_total,
    COALESCE((SELECT SUM(p.valor) FROM Pagamentos p WHERE p.reserva_id=r.id),0) AS saldo_centavos,
    EXISTS(SELECT 1 FROM PaymentAllocations p WHERE p.reserva_id=r.id) AS online
    FROM Reservas r ${scope} WHERE r.tenant_id=? ${window} ORDER BY r.id`, tracked ? [tenant] : [tenant, cutoff]);
}

async function preview(tenantId, requestedCutoff) {
  const arena = await db.getAsync('SELECT * FROM Arenas WHERE id=? AND status!=-1', [tenantId]);
  if (!arena) throw httpError(404, 'Arena não encontrada.');
  const closure = await find(tenantId);
  const today = dates.getTodayString(arena.fuso_horario || undefined);
  const billing = await subscription.resumo(tenantId, today);
  const suggested = billing.encerra_em < today ? today : billing.encerra_em;
  const cutoff = closure?.corte || requestedCutoff || suggested;
  if (!closure && (typeof cutoff !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)
    || !(dates.diasEntreDatas(today, cutoff) >= 0) || dates.diasEntreDatas(today, cutoff) === null || cutoff > suggested)) {
    throw httpError(400, 'Escolha uma data entre hoje e o fim da vigência.');
  }
  const rows = await bookingRows(tenantId, cutoff, Boolean(closure));
  const reservations = await Promise.all(rows.map(async row => {
    const pending = await bookings.hasInFlight({ ...row, tenant_id: tenantId });
    const paid = row.saldo_centavos > 0 || (row.valor_total > 0 && row.status_pagamento === 'Pago' && !['Cancelada', 'Cancelamento pendente'].includes(row.status) && !row.online);
    const split = closure && row.online && row.saldo_centavos > 0 && await db.getAsync(`SELECT 1 FROM PaymentAllocations p
      JOIN PaymentAllocations other ON other.gateway_ref=p.gateway_ref AND other.amount_cents>0
      LEFT JOIN ArenaClosureReservations c ON c.reserva_id=other.reserva_id
      WHERE p.reserva_id=? AND p.amount_cents>0 AND c.reserva_id IS NULL`, [row.id]);
    return { ...row, pendente_provedor: pending, classificacao: pending ? 'conciliação' : paid
      ? (split ? 'estorno parcial em revisão' : row.online ? 'estorno online' : 'revisão manual') : 'sem saldo' };
  }));
  const result = { corte: cutoff, data_sugerida: suggested, hoje: today, antecipado: cutoff < suggested,
    reservas: reservations, faturas_em_aberto: billing.faturas_em_aberto,
    faturas_a_cancelar: billing.faturas_a_cancelar, meios: {
      mercado_pago: Boolean(arena.gateway_access_token || arena.gateway_user_id || arena.gateway_public_key),
      pix_manual: Boolean(arena.chave_pix), terminal: Boolean(arena.gateway_device_id),
    } };
  return { ...result, estado: closure ? (closure.finalizado_em ? 'encerrada' : 'em_encerramento') : 'disponivel',
    finalizado_em: closure?.finalizado_em || null, solicitado_em: closure?.solicitado_em || null,
    impedimentos: await blockers(closure, reservations, arena),
    revisao: hash(JSON.stringify(result)) };
}

async function confirm(req) {
  const actor = req.user;
  if (typeof req.body?.senha_atual !== 'string' || !req.body.senha_atual || Buffer.byteLength(req.body.senha_atual) > 72) {
    throw httpError(403, 'Confirme sua senha atual.');
  }
  return db.transaction(async () => {
    await requireOwner(actor);
    await require('../middlewares/reauthenticate').reauthenticate(req);
    const current = await preview(actor.tenant_id, req.body.corte);
    if (current.estado !== 'disponivel') return current;
    if (current.revisao !== req.body.revisao) throw httpError(409, 'O resumo mudou. Atualize e confira antes de confirmar.');
    if (current.antecipado && req.body.confirmar_antecipacao !== true) throw httpError(400, 'Confirme a antecipação da data de encerramento.');
    const tenant = actor.tenant_id;
    await db.runAsync('INSERT INTO ArenaClosures(tenant_id,usuario_id,corte,solicitado_em,revisao) VALUES (?,?,?,?,?)',
      [tenant, actor.id, current.corte, new Date().toISOString(), current.revisao]);
    await db.runAsync("UPDATE ArenaOwnershipTransfers SET estado='cancelada' WHERE tenant_id=? AND estado='pendente'", [tenant]);
    const billing = await subscription.resumo(tenant, current.hoje);
    if (!billing.cancelada_em) await subscription.cancelarRenovacao(tenant, billing);
    await db.runAsync('DELETE FROM OAuthStates WHERE tenant_id=?', [tenant]);
    for (const row of current.reservas) {
      await db.runAsync('INSERT INTO ArenaClosureReservations(tenant_id,reserva_id) VALUES (?,?)', [tenant, row.id]);
      await db.runAsync('INSERT OR IGNORE INTO ArenaClosureNotices(tenant_id,grupo,reserva_id) VALUES (?,?,?)',
        [tenant, row.grupo_id || `reserva:${row.id}`, row.id]);
      if (row.status_pagamento === 'Pago' && !row.saldo_centavos && row.classificacao === 'revisão manual' && !row.online) {
        const payment = await db.getAsync('SELECT 1 FROM Pagamentos WHERE reserva_id=?', [row.id]);
        if (!payment) continue;
      }
      await bookings.requestCancellation([row.id], { tenantId: tenant, reason: 'Encerramento da arena', onlySelected: true });
    }
    await logArenaAuditEvent(tenant, actor.id, 'SaaS: Encerramento da arena solicitado', `Data de corte: ${current.corte}.`, req.ip);
    return preview(tenant);
  });
}

async function processNotice({ tenant_id: tenant, grupo, reserva_id: id }) {
  const contact = await db.getAsync(`SELECT COALESCE(b.email,c.email) AS email,a.nome
    FROM Reservas r JOIN Arenas a ON a.id=r.tenant_id JOIN Clientes c ON c.id=r.cliente_id
    LEFT JOIN BookingContacts b ON b.grupo_id=r.grupo_id AND b.tenant_id=r.tenant_id
    WHERE r.id=? AND r.tenant_id=?`, [id, tenant]);
  const mail = require('../utils/transactionalEmail');
  const valid = mail.emailValido(contact?.email);
  const claim = await db.runAsync("UPDATE ArenaClosureNotices SET estado=? WHERE tenant_id=? AND grupo=? AND estado IN ('pendente','falhou')",
    [valid ? 'enviando' : 'sem_contato', tenant, grupo]);
  if (!valid || !claim.changes) return;
  const state = await mail.enviarComEstado(contact.email, 'Alteração na sua reserva',
    `<p>A arena ${mail.escapeHtml(contact.nome)} iniciou o encerramento. Um ou mais horários da sua reserva serão cancelados. Se você pagou, a devolução será analisada. Consulte o histórico da reserva ou fale com a arena.</p>`);
  await db.runAsync('UPDATE ArenaClosureNotices SET estado=? WHERE tenant_id=? AND grupo=?', [state, tenant, grupo]);
}

async function refundFullPayments(tenant, reservation) {
  if (reservation.status !== 'Cancelamento pendente' || !reservation.online || reservation.saldo_centavos <= 0) return;
  const quote = await require('./refundService').preview(reservation.id, tenant);
  const targets = [];
  for (const target of quote.targets) {
    const retained = await db.getAsync(`SELECT 1 FROM PaymentAllocations p
      LEFT JOIN ArenaClosureReservations c ON c.reserva_id=p.reserva_id AND c.tenant_id=?
      WHERE p.gateway_ref=? AND p.amount_cents>0 AND c.reserva_id IS NULL`, [tenant, target.gateway_ref]);
    if (!retained) targets.push(target);
  }
  if (targets.length) await require('./gatewayService').estornarPagamentoPix(reservation.id, tenant, { targets });
}

async function finalize(tenant) {
  return db.transaction(async () => {
    const closure = await find(tenant);
    if (!closure || closure.finalizado_em || !reachedCutoff(closure)) return false;
    await db.runAsync('UPDATE AuthSessions SET revoked=1 WHERE tenant_id=? AND usuario_id!=? AND perfil!=? AND revoked=0',
      [tenant, closure.usuario_id, 'Cliente']);
    await db.runAsync('DELETE FROM SessoesAtivas WHERE tenant_id=?', [tenant]);
    const open = await db.getAsync(`SELECT 1 FROM ArenaClosureReservations c JOIN Reservas r ON r.id=c.reserva_id
      WHERE c.tenant_id=? AND r.status!='Cancelada' LIMIT 1`, [tenant]);
    if (open || (await financialPending(tenant)).length) return false;
    await db.runAsync(`UPDATE Arenas SET status=0,motivo_bloqueio='arena_encerrada',gateway_access_token=NULL,
      gateway_public_key=NULL,gateway_user_id=NULL,gateway_device_id=NULL,chave_pix=NULL,titular_pix=NULL,cidade_pix=NULL,
      pix_checkout_mode='auto' WHERE id=?`, [tenant]);
    await db.runAsync('UPDATE ArenaClosures SET finalizado_em=? WHERE tenant_id=?', [new Date().toISOString(), tenant]);
    await logArenaAuditEvent(tenant, null, 'SaaS: Arena encerrada', 'Meios de pagamento removidos da arena e operação encerrada.');
    return true;
  });
}

async function processClosures(tenant) {
  const rows = await db.allAsync(`SELECT tenant_id,corte,finalizado_em FROM ArenaClosures WHERE
    (finalizado_em IS NULL OR EXISTS (SELECT 1 FROM ArenaClosureNotices n WHERE n.tenant_id=ArenaClosures.tenant_id
      AND n.estado IN ('pendente','falhou'))) AND (? IS NULL OR tenant_id=?) ORDER BY solicitado_em`, [tenant ?? null, tenant ?? null]);
  for (const row of rows) {
    try {
      const groups = new Set();
      for (const reservation of row.finalizado_em ? [] : await bookingRows(row.tenant_id, row.corte, true)) {
        if (reservation.status === 'Cancelamento pendente') await ledger.recompute(reservation.id);
        const group = reservation.grupo_id || `reserva:${reservation.id}`;
        if (groups.has(group) || !reservation.online || reservation.saldo_centavos <= 0) continue;
        groups.add(group);
        try { await refundFullPayments(row.tenant_id, reservation); }
        catch (error) { if (error.status !== 409) throw error; }
      }
      for (const notice of await db.allAsync("SELECT * FROM ArenaClosureNotices WHERE tenant_id=? AND estado IN ('pendente','falhou')", [row.tenant_id])) {
        await processNotice(notice);
      }
      await finalize(row.tenant_id);
    } catch (error) {
      require('../utils/safeLogger').forModule('arenaClosure').error('Falha ao processar encerramento.', error);
    }
  }
}

async function exportHistory(tenant) {
  if (!await find(tenant)) throw httpError(404, 'Encerramento não encontrado.');
  const reservations = await db.allAsync(`SELECT id,data_reserva,hora_inicio,hora_fim,status,status_pagamento,valor_total
    FROM Reservas WHERE tenant_id=? ORDER BY data_reserva,id`, [tenant]);
  const invoices = await db.allAsync(`SELECT id,data_vencimento,data_pagamento,periodo_fim,status,valor
    FROM FaturasSaaS WHERE tenant_id=? ORDER BY data_vencimento,id`, [tenant]);
  return { reservas: reservations, faturas: invoices };
}

async function recordManualRefund(req) {
  const tenant = req.user.tenant_id;
  const proof = req.body?.comprovante;
  if (typeof proof !== 'string' || !/^[\p{L}\p{N} ._/-]{5,120}$/u.test(proof.trim())) throw httpError(400, 'Informe a referência do comprovante da devolução.');
  return db.transaction(async () => {
    await requireOwner(req.user);
    await require('../middlewares/reauthenticate').reauthenticate(req);
    const row = await db.getAsync(`SELECT r.* FROM ArenaClosureReservations c JOIN Reservas r ON r.id=c.reserva_id
      WHERE c.tenant_id=? AND c.reserva_id=?`, [tenant, req.params.id]);
    if (!row) throw httpError(404, 'Reserva fora deste encerramento.');
    if (await bookings.hasInFlight(row) || await db.getAsync(`SELECT 1 FROM TransacoesGateway t JOIN Reservas r ON r.id=t.reserva_id
      WHERE r.tenant_id=? AND (r.id=? OR r.grupo_id=?) AND t.status NOT IN ('Estornado','Chargeback','Expirado','Rejeitado','Cancelado')`,
    [tenant, row.id, row.grupo_id])) throw httpError(409, 'Aguarde a conciliação pelo provedor.');
    const { total } = await db.getAsync('SELECT COALESCE(SUM(valor),0) AS total FROM Pagamentos WHERE reserva_id=?', [row.id]);
    if (total <= 0) throw httpError(409, 'Não há saldo manual comprovado. Solicite revisão dos registros.');
    await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo,registrado_por) VALUES (?,?,'Estorno',?)", [row.id, -total, req.user.id]);
    await ledger.recompute(row.id);
    await logArenaAuditEvent(tenant, req.user.id, 'Estorno manual no encerramento',
      JSON.stringify({ reserva_id: row.id, valor_centavos: total, comprovante: proof.trim() }), req.ip);
    return preview(tenant);
  });
}

async function verifyLegacyOwner(req) {
  if (typeof req.body?.senha_atual !== 'string' || !req.body.senha_atual || Buffer.byteLength(req.body.senha_atual) > 72) throw httpError(403, 'Confirme sua senha atual.');
  const tenant = Number(req.params.id);
  const id = req.body.usuario_id;
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, 'Informe o administrador verificado.');
  return db.transaction(async () => {
    await require('../middlewares/reauthenticate').reauthenticate(req);
    const user = await db.getAsync(`SELECT u.id FROM Usuarios u JOIN Arenas a ON a.id=u.tenant_id
      WHERE a.id=? AND a.status!=-1 AND u.id=? AND u.perfil='Administrador' AND u.ativo=1 AND u.activation_pending=0`, [tenant, id]);
    if (!user) throw httpError(404, 'Administrador ativo da arena não encontrado.');
    const update = await db.runAsync('INSERT OR IGNORE INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (?,?)', [tenant, id]);
    if (!update.changes) throw httpError(409, 'A arena já possui um responsável registrado.');
    await logArenaAuditEvent(tenant, req.user.id, 'SaaS: Titularidade de arena legada verificada', `Administrador verificado: ${id}.`, req.ip);
    return { usuario_id: id };
  });
}

module.exports = { find, reachedCutoff, assertOpen, requireOwner, preview, confirm, processClosures, recordManualRefund, verifyLegacyOwner, exportHistory };
