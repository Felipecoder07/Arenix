const db = require('../config/database');
const { getTodayString } = require('../utils/dateUtils');
const { httpError, cents } = require('../utils/security');
const { faturasQueSustentamBloqueio } = require('./saasDelinquencyService');
const { logArenaAuditEvent } = require('../utils/auditLogger');

// Called inside the same transaction that records payment.
async function aplicarPagamento(fatura) {
  const arena = await db.getAsync('SELECT * FROM Arenas WHERE id = ?', [fatura.tenant_id]);
  if (fatura.cancelada_por_encerramento) {
    await logArenaAuditEvent(arena.id, null, 'SaaS: Pagamento após cancelamento de fatura',
      `Fatura #${fatura.id} paga após cancelamento. A cobrança exige conciliação.`);
    return { arena_desbloqueada: false, plano_atualizado: false };
  }
  const closing = require('./arenaClosureService');
  const closure = await closing.find(arena.id);
  if ((closure && closing.reachedCutoff(closure)) || (arena.assinatura_encerra_em && arena.assinatura_encerra_em <= getTodayString())) {
    return { arena_desbloqueada: false, plano_atualizado: false };
  }
  if (fatura.ajuste_valido_ate && fatura.ajuste_valido_ate <= getTodayString()) {
    await db.runAsync('UPDATE FaturasSaaS SET cobertura_substituida_em=data_vencimento WHERE id=?', [fatura.id]);
    await db.runAsync('UPDATE Arenas SET fatura_plano_pendente_id=NULL WHERE id=? AND fatura_plano_pendente_id=?',
      [arena.id, fatura.id]);
    await logArenaAuditEvent(arena.id, null, 'SaaS: Pagamento de upgrade fora da vigência',
      `Fatura #${fatura.id} exige conciliação. O plano atual continua ativo.`);
    return { arena_desbloqueada: false, plano_atualizado: false };
  }
  let planoAtualizado = false;
  if (arena.status !== -1 && Number(arena.fatura_plano_pendente_id) === fatura.id) {
    if (fatura.ajuste_plano === 'proporcional') {
      await db.runAsync('UPDATE Arenas SET plano_id=?, fatura_plano_pendente_id=NULL WHERE id=?', [fatura.plano_id, arena.id]);
      return { arena_desbloqueada: false, plano_atualizado: true };
    }
    const inicio = getTodayString();
    const dia = Number(inicio.slice(8, 10));
    const fim = require('../utils/dateUtils').calcularProximaDataVencimento(inicio, dia, fatura.ciclo || 'mensal');
    // The full new cycle starts when payment is confirmed, even after Pix renewal.
    await db.runAsync('UPDATE FaturasSaaS SET data_vencimento = ?, periodo_fim = ? WHERE id = ?',
      [inicio, fim, fatura.id]);
    if (fatura.ajuste_plano === 'novo_ciclo') {
      await require('./saasCalendarService').congelarPeriodos(arena);
      await db.runAsync(`UPDATE FaturasSaaS SET cobertura_substituida_em=?
        WHERE tenant_id=? AND id<>? AND status='Paga' AND cobertura_substituida_em IS NULL AND
          (periodo_fim>? OR data_vencimento>=?)`, [inicio, arena.id, fatura.id, inicio, inicio]);
    }
    await db.runAsync(`UPDATE Arenas SET plano_id = ?, ciclo_cobranca = ?,
      dia_vencimento = ?, trial_expira_em = NULL, fatura_plano_pendente_id = NULL WHERE id = ?`,
    [fatura.plano_id, fatura.ciclo || 'mensal', dia, arena.id]);
    planoAtualizado = true;
  }
  const desbloquear = arena.status === 0 && ['inadimplencia', 'cadastro', 'estorno'].includes(arena.motivo_bloqueio) &&
    !(await faturasQueSustentamBloqueio(arena.id, arena.motivo_bloqueio)).length;
  if (desbloquear) {
    await db.runAsync('UPDATE Arenas SET status = 1, motivo_bloqueio = NULL WHERE id = ?', [arena.id]);
    await db.runAsync('INSERT INTO LogsAuditoria (tenant_id, evento, detalhes) VALUES (?, ?, ?)',
      [arena.id, 'SaaS: Arena Liberada Após Pagamento', `Fatura #${fatura.id}. Motivo anterior: ${arena.motivo_bloqueio}.`]);
  }
  return { arena_desbloqueada: desbloquear, plano_atualizado: planoAtualizado };
}

async function registrarPagamentoManual(id, usuarioId, ip) {
  return db.transaction(async () => {
    const fatura = await db.getAsync('SELECT * FROM FaturasSaaS WHERE id = ?', [id]);
    if (!fatura) throw httpError(404, 'Fatura não encontrada.');
    if (fatura.status === 'Paga') throw httpError(400, 'Fatura já está paga.');
    if (!['Pendente', 'Atrasada'].includes(fatura.status)) throw httpError(409, 'Fatura indisponível para pagamento.');
    await db.runAsync(`UPDATE FaturasSaaS SET status = 'Paga', data_pagamento = ?,
      registrado_por = ?, metodo_pagamento = 'Manual' WHERE id = ?`, [getTodayString(), usuarioId, id]);
    const resultado = await aplicarPagamento(fatura);
    await logArenaAuditEvent(fatura.tenant_id, usuarioId, 'SaaS: Fatura Paga', `Fatura #${fatura.id} marcada como paga manualmente.`, ip);
    return resultado;
  });
}

async function registrarEstorno(gatewayRef, payment) {
  const verifyReceiver = require('./saasPixService').verifyInvoiceReceiver;
  const order = require('./mercadoPagoOrdersSandbox').isOrderId(gatewayRef);
  if (!order && !await verifyReceiver({ gateway_ref: gatewayRef }, payment)) {
    throw httpError(400, 'Recebedor divergente do estorno.');
  }
  return db.transaction(async () => {
    const fatura = await db.getAsync('SELECT * FROM FaturasSaaS WHERE gateway_ref = ?', [gatewayRef]);
    if (!fatura) return;
    if (order && !await verifyReceiver(fatura, payment)) {
      throw httpError(400, 'Recebedor divergente do estorno.');
    }
    if (String(payment.id) !== String(gatewayRef) || payment.currency_id !== 'BRL' ||
        cents(payment.transaction_amount) !== Number(fatura.valor) ||
        !['refunded', 'charged_back'].includes(payment.status)) {
      throw httpError(400, 'Estorno divergente da fatura.');
    }
    // Keep the reversal attached to this payment after manual regularization.
    // Replayed notifications must neither reopen the debt nor undo a new payment.
    if (String(fatura.gateway_estornado_ref) === String(gatewayRef)) return;
    if (fatura.cancelada_por_encerramento) {
      await db.runAsync("UPDATE FaturasSaaS SET status='Cancelada', data_pagamento=NULL, gateway_estornado_ref=? WHERE id=?",
        [String(gatewayRef), fatura.id]);
      await logArenaAuditEvent(fatura.tenant_id, null, 'SaaS: Estorno após cancelamento de fatura', `Fatura #${fatura.id}.`);
      return;
    }
    await db.runAsync("UPDATE FaturasSaaS SET status = 'Atrasada', data_pagamento = NULL, gateway_estornado_ref = ? WHERE id = ?", [String(gatewayRef), fatura.id]);
    // Preserve a manual/unknown block and never resurrect a deleted arena.
    const bloqueio = await db.runAsync(`UPDATE Arenas SET status = 0, motivo_bloqueio = 'estorno'
      WHERE id = ? AND (status = 1 OR (status = 0 AND motivo_bloqueio IN ('cadastro', 'inadimplencia', 'estorno')))`, [fatura.tenant_id]);
    if (bloqueio.changes) {
      await db.runAsync('INSERT INTO LogsAuditoria (tenant_id, evento, detalhes) VALUES (?, ?, ?)',
        [fatura.tenant_id, 'SaaS: Bloqueio por Estorno', `Fatura #${fatura.id}.`]);
    }
  });
}

module.exports = { aplicarPagamento, registrarPagamentoManual, registrarEstorno };
