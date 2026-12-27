const db = require('../config/database');
const dates = require('../utils/dateUtils');
const { hash, httpError } = require('../utils/security');
const { fimPeriodo } = require('./saasCalendarService');
const { limparAgendamento } = require('./saasPlanChangeService');
const { logArenaAuditEvent } = require('../utils/auditLogger');

async function resumo(tenantId, hoje = dates.getTodayString()) {
  const arena = await db.getAsync('SELECT * FROM Arenas WHERE id=? AND status != -1', [tenantId]);
  if (!arena) throw httpError(404, 'Arena não encontrada.');

  const invoices = await db.allAsync(`SELECT * FROM FaturasSaaS
    WHERE tenant_id=? ORDER BY data_vencimento, id`, [tenantId]);
  const paidCoverage = invoices.filter(f => f.status === 'Paga' && f.ajuste_plano !== 'proporcional'
    && !f.cancelada_por_encerramento && f.data_vencimento < (f.cobertura_substituida_em || fimPeriodo(f, arena.dia_vencimento)))
    .map(f => f.cobertura_substituida_em || fimPeriodo(f, arena.dia_vencimento));
  // Dates are stored as YYYY-MM-DD, so their string order matches calendar order.
  const encerraEm = arena.assinatura_encerra_em || [arena.trial_expira_em, ...paidCoverage]
    .reduce((maisTarde, data) => data && data > maisTarde ? data : maisTarde, hoje);
  const emAberto = invoices.filter(f => ['Pendente', 'Atrasada'].includes(f.status));
  const aCancelar = arena.assinatura_encerra_em
    ? []
    : emAberto.filter(f => f.data_vencimento >= encerraEm || f.ajuste_plano || f.id === arena.plano_agendado_fatura_id);
  const cancelarIds = new Set(aCancelar.map(f => f.id));
  const simplificar = f => ({ id: f.id, valor: f.valor / 100, data_vencimento: f.data_vencimento });
  const resultado = {
    encerra_em: encerraEm,
    cancelada_em: arena.assinatura_cancelada_em,
    encerrada: Boolean(arena.assinatura_encerra_em && encerraEm <= hoje),
    efeito_imediato: encerraEm <= hoje,
    faturas_a_cancelar: aCancelar.map(simplificar),
    faturas_em_aberto: emAberto.filter(f => !cancelarIds.has(f.id)).map(simplificar),
    troca_agendada: Boolean(arena.plano_agendado_id),
  };
  return { ...resultado, revisao: hash(JSON.stringify(resultado)) };
}

async function cancelar(req) {
  return db.transaction(async () => {
    if (typeof req.body?.senha_atual !== 'string' || !req.body.senha_atual || Buffer.byteLength(req.body.senha_atual, 'utf8') > 72) {
      throw httpError(403, 'Confirme sua senha atual para continuar.');
    }
    await require('../middlewares/reauthenticate').reauthenticate(req);
    const tenantId = req.user.tenant_id;
    const hoje = dates.getTodayString();
    const atual = await resumo(tenantId, hoje);
    if (atual.cancelada_em) return atual;
    if (req.body?.revisao !== atual.revisao) {
      throw httpError(409, 'A vigência ou as faturas mudaram. Confira os dados atualizados antes de confirmar.');
    }

    await cancelarRenovacao(tenantId, atual);
    await encerrarAssinaturasVencidas(hoje, tenantId);
    await logArenaAuditEvent(tenantId, req.user.id, 'SaaS: Assinatura Cancelada',
      `Fim da assinatura: ${atual.encerra_em}. Faturas canceladas: ${atual.faturas_a_cancelar.map(f => f.id).join(', ') || 'nenhuma'}.`, req.ip);
    return resumo(tenantId, hoje);
  });
}

async function cancelarRenovacao(tenantId, atual) {
    await db.runAsync(`UPDATE Arenas SET assinatura_encerra_em=?, assinatura_cancelada_em=?,
      fatura_plano_pendente_id=NULL, ${limparAgendamento} WHERE id=?`, [atual.encerra_em, new Date().toISOString(), tenantId]);
    for (const fatura of atual.faturas_a_cancelar) {
      // Keep the provider reference so a late payment can be reconciled.
      await db.runAsync(`UPDATE FaturasSaaS SET status='Cancelada',cancelada_por_encerramento=1,
        copia_cola=NULL,qr_expira_em=NULL WHERE id=?`, [fatura.id]);
    }
}

function encerrarAssinaturasVencidas(hoje, tenantId = null) {
  return db.runAsync(`UPDATE Arenas SET status=0,motivo_bloqueio='assinatura_encerrada'
    WHERE status=1 AND assinatura_encerra_em<=? AND (? IS NULL OR id=?)`, [hoje, tenantId, tenantId]);
}

module.exports = { resumo, cancelar, cancelarRenovacao, encerrarAssinaturasVencidas };
