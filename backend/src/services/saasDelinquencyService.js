const db = require('../config/database');
const { lerPolitica } = require('./saasCalendarService');
const dates = require('../utils/dateUtils');

const overdueInvoice = `f.status IN ('Pendente', 'Atrasada')
  AND f.ajuste_plano IS NOT 'proporcional' AND f.ajuste_plano IS NOT 'novo_ciclo'
  AND NOT EXISTS (SELECT 1 FROM Arenas ag WHERE ag.id=f.tenant_id AND ag.plano_agendado_fatura_id=f.id)
  AND date(f.data_vencimento, '+' || ? || ' days') < date(?)`;

async function billingWindow() {
  const { diasTolerancia } = await lerPolitica();
  return [diasTolerancia, dates.getTodayString()];
}

async function faturasQueSustentamBloqueio(arenaId, motivo) {
  const params = [arenaId];
  let filter = "f.status IN ('Pendente', 'Atrasada')";
  if (motivo === 'inadimplencia') {
    filter = overdueInvoice;
    params.push(...await billingWindow());
  } else if (motivo === 'estorno') {
    filter += " AND (f.gateway_estornado_ref IS NOT NULL OR f.data_vencimento < ? OR f.status='Atrasada')";
    params.push(dates.getTodayString());
  } else if (motivo !== 'cadastro') return [];
  return db.allAsync(`SELECT f.id, f.data_vencimento, f.valor, f.status FROM FaturasSaaS f
    WHERE f.tenant_id = ? AND ${filter} ORDER BY f.data_vencimento, f.id`, params);
}

const blockEvents = {
  manual: 'SaaS: Arena Bloqueada Manualmente',
  inadimplencia: 'SaaS: Bloqueio Automático por Inadimplência',
  estorno: 'SaaS: Bloqueio por Estorno',
};

async function detalharBloqueio(arena) {
  if (arena.status !== 0) return null;
  const motivo = ['manual', 'inadimplencia', 'estorno', 'cadastro'].includes(arena.motivo_bloqueio)
    ? arena.motivo_bloqueio : 'desconhecido';
  const registro = blockEvents[motivo] ? await db.getAsync(`SELECT l.criado_em, u.nome FROM LogsAuditoria l
    LEFT JOIN Usuarios u ON u.id=l.usuario_id WHERE l.tenant_id=? AND l.evento=?
    ORDER BY l.id DESC LIMIT 1`, [arena.id, blockEvents[motivo]]) : null;
  const faturas = await faturasQueSustentamBloqueio(arena.id, motivo);
  return {
    motivo, registrado_em: registro?.criado_em || (motivo === 'cadastro' ? arena.criado_em : null),
    responsavel: registro?.nome || (registro || motivo === 'cadastro' ? 'Sistema' : null),
    faturas: faturas.map(fatura => ({ ...fatura, valor: fatura.valor / 100 })),
  };
}

module.exports = { overdueInvoice, billingWindow, faturasQueSustentamBloqueio, detalharBloqueio };
