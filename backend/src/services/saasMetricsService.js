const db = require('../config/database');
const dates = require('../utils/dateUtils');
const calendar = require('./saasCalendarService');

function monthStart(date, offset = 0) {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
}

async function collectMetrics() {
  const today = dates.getTodayString();
  const previousDay = calendar.adicionarDias(today, -1);
  const month = monthStart(today);
  const previousMonth = monthStart(today, -1);
  const trendStart = monthStart(today, -11);
  const recentLimit = calendar.adicionarDias(today, -29);
  const [arenas, clients, courts, reservations, mrr, recentArenas, receipts, overdue] = await Promise.all([
    db.getAsync(`SELECT COUNT(*) AS total, COUNT(CASE WHEN status=1 THEN 1 END) AS active,
      COUNT(CASE WHEN status=0 THEN 1 END) AS blocked,
      COUNT(CASE WHEN status=1 AND date(trial_expira_em)>date(?) THEN 1 END) AS trial
      FROM Arenas WHERE status != -1`, [today]),
    db.allAsync(`SELECT COUNT(*) AS total FROM Clientes UNION ALL
      SELECT COUNT(*) FROM Clientes WHERE date(criado_em)>=date(?) AND date(criado_em)<=date(?)`, [recentLimit, today]),
    db.getAsync('SELECT COUNT(*) AS total FROM Quadras'),
    db.getAsync(`SELECT COUNT(CASE WHEN data_reserva=? THEN 1 END) AS today,
      COUNT(CASE WHEN data_reserva=? THEN 1 END) AS yesterday,
      COUNT(CASE WHEN data_reserva BETWEEN ? AND ? THEN 1 END) AS week,
      COUNT(CASE WHEN data_reserva BETWEEN ? AND ? THEN 1 END) AS month FROM Reservas`,
    [today, previousDay, calendar.adicionarDias(today, -6), today, month, today]),
    db.getAsync(`SELECT SUM(CASE WHEN a.ciclo_cobranca='anual' THEN
      COALESCE(f.valor/12.0, NULLIF(p.valor_anual, 0), p.valor_mensal)
      ELSE COALESCE(f.valor, p.valor_mensal) END) AS total
      FROM Arenas a JOIN PlanosSaaS p ON p.id=a.plano_id
      LEFT JOIN FaturasSaaS f ON f.id=(SELECT h.id FROM FaturasSaaS h
        WHERE h.tenant_id=a.id AND h.plano_id=a.plano_id AND h.status='Paga'
          AND COALESCE(h.ciclo, 'mensal')=COALESCE(a.ciclo_cobranca, 'mensal') AND h.data_pagamento<=?
          AND COALESCE(h.descricao, '') NOT LIKE '% (proporcional)'
        ORDER BY h.data_pagamento DESC, h.id DESC LIMIT 1)
      WHERE a.status=1 AND (a.trial_expira_em IS NULL OR date(a.trial_expira_em)<=date(?))`, [today, today]),
    db.allAsync(`SELECT criado_em FROM Arenas WHERE status != -1 AND criado_em>=?`, [calendar.adicionarDias(trendStart, -1)]),
    db.allAsync(`SELECT substr(data_pagamento, 1, 7) AS month, SUM(valor) AS total FROM FaturasSaaS
      WHERE status='Paga' AND date(data_pagamento) BETWEEN date(?) AND date(?)
      GROUP BY month ORDER BY month`, [monthStart(today, -5), today]),
    db.getAsync(`SELECT SUM(f.valor) AS total FROM FaturasSaaS f JOIN Arenas a ON a.id=f.tenant_id
      WHERE a.status != -1 AND f.status IN ('Pendente','Atrasada') AND date(f.data_vencimento)<date(?)`, [today]),
  ]);
  const growthChart = new Map();
  for (const arena of recentArenas) {
    const created = calendar.dataCadastro(arena.criado_em);
    if (created < trendStart || created > today) continue;
    const key = created.slice(0, 7);
    growthChart.set(key, (growthChart.get(key) || 0) + 1);
  }
  const receiptTotal = key => (receipts.find(item => item.month === key.slice(0, 7))?.total || 0) / 100;
  return {
    data_faturamento: today,
    totalArenas: arenas.total, arenasAtivas: arenas.active, arenasBloqueadas: arenas.blocked,
    arenasTrial: arenas.trial, totalClientes: clients[0].total, totalQuadras: courts.total,
    reservasHoje: reservations.today, reservasSemana: reservations.week, reservasMes: reservations.month,
    reservasVariacao: reservations.yesterday
      ? Math.round((reservations.today - reservations.yesterday) / reservations.yesterday * 100)
      : reservations.today ? null : 0,
    clientesNovos30d: clients[1].total,
    growthChart: Array.from(growthChart, ([month, count]) => ({ month, count })).sort((a, b) => a.month.localeCompare(b.month)),
    totalReceitaSaaS: Math.round(mrr.total || 0) / 100,
    recebimentosMes: receiptTotal(month), recebimentosMesAnterior: receiptTotal(previousMonth),
    saldoVencido: (overdue.total || 0) / 100,
    // Current rows cannot reconstruct previous contracts or establish commercial cancellation events.
    mrrVariacao: null, churnRate: null,
    faturamentoHistorico: receipts.map(item => ({ ...item, total: item.total / 100 })),
  };
}

module.exports = { collectMetrics };
