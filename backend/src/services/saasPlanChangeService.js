const db = require('../config/database');
const dates = require('../utils/dateUtils');
const { httpError } = require('../utils/security');
const { fimPeriodo } = require('./saasCalendarService');
const { contarQuadrasAtivas } = require('./arenaPlanService');
const { valorDoCiclo } = require('./saasPlanPrice');

const dias = (inicio, fim) => (Date.parse(fim) - Date.parse(inicio)) / 86400000;

async function validarCapacidade(tenantId, plano) {
  const quadras = await contarQuadrasAtivas(tenantId);
  const { total: usuarios } = await db.getAsync(`SELECT COUNT(*) AS total FROM Usuarios
    WHERE tenant_id=? AND ativo=1 AND (perfil IS NULL OR LOWER(perfil) != 'cliente')`, [tenantId]);
  if (plano.max_quadras > 0 && quadras > plano.max_quadras) {
    throw httpError(400, `Sua arena tem ${quadras} quadras ativas. O plano ${plano.nome} permite até ${plano.max_quadras}. Desative ou arquive as quadras excedentes para continuar.`);
  }
  if (plano.max_usuarios > 0 && usuarios > plano.max_usuarios) {
    throw httpError(400, `Sua arena tem ${usuarios} usuários ativos da equipe. O plano ${plano.nome} permite até ${plano.max_usuarios}. Remova os usuários excedentes para continuar.`);
  }
}

function preco(plano, ciclo) {
  const valor = valorDoCiclo(plano, ciclo);
  if (!Number.isSafeInteger(valor) || valor <= 0 || /enterprise/i.test(plano.nome)) {
    throw httpError(409, 'Preço indisponível para este ciclo. Consulte os planos disponíveis.');
  }
  return valor;
}

async function cotarTroca(tenantId, planoId, ciclo = 'mensal', momento = 'agora') {
  if (!['mensal', 'anual'].includes(ciclo)) throw httpError(400, 'Ciclo inválido.');
  if (!['agora', 'renovacao'].includes(momento)) throw httpError(400, 'Momento da troca inválido.');
  const arena = await db.getAsync('SELECT * FROM Arenas WHERE id=? AND status != -1', [tenantId]);
  if (!arena) throw httpError(404, 'Arena não encontrada.');
  if (arena.assinatura_encerra_em) throw httpError(409, 'A renovação está cancelada. Não é possível trocar de plano.');
  const destino = await db.getAsync('SELECT * FROM PlanosSaaS WHERE id=?', [planoId]);
  if (!destino) throw httpError(404, 'Plano solicitado não encontrado.');
  const atual = await db.getAsync('SELECT * FROM PlanosSaaS WHERE id=?', [arena.plano_id]);
  const cicloAtual = arena.ciclo_cobranca || 'mensal';
  if (arena.plano_id === destino.id && cicloAtual === ciclo) {
    throw httpError(409, 'Este plano e ciclo já estão ativos. Consulte suas faturas para renovar.');
  }

  const integral = preco(destino, ciclo);
  const hoje = dates.getTodayString();
  const abertas = await db.allAsync(`SELECT * FROM FaturasSaaS WHERE tenant_id=?
    AND status IN ('Pendente','Atrasada') ORDER BY id DESC`, [tenantId]);
  const existente = abertas.find(fatura => fatura.id === arena.fatura_plano_pendente_id
    && fatura.plano_id === destino.id && fatura.ciclo === ciclo
    && (fatura.ajuste_plano === 'proporcional' || fatura.ajuste_plano === 'novo_ciclo' || fatura.valor === integral));
  if (abertas.some(fatura => fatura.id !== existente?.id)) {
    throw httpError(409, 'Regularize as faturas em aberto antes de trocar de plano ou ciclo. Os Pix emitidos continuam vinculados às faturas originais.');
  }
  if (existente?.ajuste_valido_ate && existente.ajuste_valido_ate <= hoje) {
    throw httpError(409, 'O período deste upgrade terminou. Consulte a fatura antes de fazer outra troca.');
  }

  const pagas = await db.allAsync(`SELECT * FROM FaturasSaaS WHERE tenant_id=? AND status='Paga'
    ORDER BY data_vencimento, id`, [tenantId]);
  let cobertura = hoje;
  const intervalos = pagas.map(fatura => ({
    ...fatura,
    fim: fatura.cobertura_substituida_em || fimPeriodo(fatura, arena.dia_vencimento || 10),
    fimOriginal: fimPeriodo(fatura, arena.dia_vencimento || 10),
  }));
  for (const fatura of intervalos) {
    if (fatura.ajuste_plano !== 'proporcional' && fatura.data_vencimento <= cobertura && fatura.fim > cobertura) {
      cobertura = fatura.fim;
    }
  }
  const renovacao = cobertura > hoje ? cobertura : arena.trial_expira_em > hoje ? arena.trial_expira_em : hoje;
  const downgrade = atual && destino.valor_mensal < atual.valor_mensal;
  const agendada = !existente && renovacao > hoje && (downgrade || momento === 'renovacao');
  const proporcional = !agendada && cobertura > hoje && cicloAtual === ciclo;
  let credito = 0;
  let valor = integral;
  let fim = dates.calcularProximaDataVencimento(hoje, Number(hoje.slice(8)), ciclo);

  if (agendada) {
    fim = dates.calcularProximaDataVencimento(renovacao, Number(renovacao.slice(8)), ciclo);
  } else if (proporcional) {
    let fronteira = hoje;
    const diferenca = integral - preco(atual, cicloAtual);
    let total = 0;
    for (const fatura of intervalos) {
      if (fatura.ajuste_plano === 'proporcional' || fatura.data_vencimento > fronteira || fatura.fim <= fronteira) continue;
      total += diferenca * dias(fronteira, fatura.fim) / dias(fatura.data_vencimento, fatura.fimOriginal);
      fronteira = fatura.fim;
    }
    valor = Math.round(total);
    fim = cobertura;
  } else if (cobertura > hoje) {
    credito = Math.round(intervalos.reduce((saldo, fatura) => {
      const inicio = fatura.data_vencimento > hoje ? fatura.data_vencimento : hoje;
      const limite = fatura.fim < cobertura ? fatura.fim : cobertura;
      if (limite <= inicio) return saldo;
      return saldo + fatura.valor * dias(inicio, limite) / dias(fatura.data_vencimento, fatura.fimOriginal);
    }, 0));
    valor = integral - credito;
    if (valor <= 0 && !existente) {
      throw httpError(409, 'O saldo já pago cobre o novo ciclo. Selecione a troca na próxima renovação.');
    }
  }
  const tipo = existente?.ajuste_plano || (existente ? 'integral' : agendada ? 'agendada' : proporcional ? 'proporcional'
    : cobertura > hoje ? 'novo_ciclo' : 'integral');
  return {
    tipo, destino, arena, ciclo, existente, integral, credito: tipo === 'novo_ciclo' ? integral - (existente?.valor ?? valor) : 0, cobertura,
    valor: existente?.valor ?? valor,
    inicio: existente?.data_vencimento ?? (agendada ? renovacao : hoje),
    fim: existente?.periodo_fim ?? fim,
  };
}

const limparAgendamento = `plano_agendado_id=NULL, plano_agendado_ciclo=NULL, plano_agendado_inicio=NULL,
  plano_agendado_valor=NULL, plano_agendado_fatura_id=NULL, plano_agendado_impedimento=NULL`;

async function encerrarAjusteVencido(tenantId, hoje) {
  const fatura = await db.getAsync(`SELECT f.* FROM Arenas a JOIN FaturasSaaS f ON f.id=a.fatura_plano_pendente_id
    WHERE a.id=? AND f.ajuste_valido_ate<=? AND f.status='Pendente'`, [tenantId, hoje]);
  if (!fatura) return;
  // An unconfirmed online payment remains available to reconciliation.
  const tentativa = await db.getAsync(`SELECT 1 FROM SaasPixAttempts WHERE invoice_id=?
    AND state IN ('creating','pending','unknown','paid') LIMIT 1`, [fatura.id]);
  if (tentativa || (fatura.gateway_ref && !String(fatura.gateway_ref).startsWith('SIM_SAAS_') &&
    !await db.getAsync('SELECT 1 FROM SaasPixAttempts WHERE invoice_id=?', [fatura.id]))) return;
  await db.runAsync("UPDATE FaturasSaaS SET status='Cancelada' WHERE id=?", [fatura.id]);
  await db.runAsync('UPDATE Arenas SET fatura_plano_pendente_id=NULL WHERE id=?', [tenantId]);
}

async function emitirFaturaAgendada(arena) {
  if (arena.assinatura_encerra_em) throw httpError(409, 'A renovação está cancelada.');
  const plano = await db.getAsync('SELECT * FROM PlanosSaaS WHERE id=?', [arena.plano_agendado_id]);
  await validarCapacidade(arena.id, plano);
  const inicio = arena.plano_agendado_inicio;
  const ciclo = arena.plano_agendado_ciclo;
  const fim = dates.calcularProximaDataVencimento(inicio, Number(inicio.slice(8)), ciclo);
  if (arena.plano_agendado_fatura_id) {
    const fatura = await db.getAsync('SELECT * FROM FaturasSaaS WHERE id=? AND tenant_id=?',
      [arena.plano_agendado_fatura_id, arena.id]);
    if (!fatura || !['Pendente', 'Atrasada', 'Paga'].includes(fatura.status)) {
      throw httpError(409, 'A fatura do plano agendado precisa ser regularizada.');
    }
    return { fatura, criada: false };
  }
  const descricao = `Assinatura Plano ${plano.nome} - ${dates.formatarCompetencia(inicio, ciclo)}`;
  const insert = await db.runAsync(`INSERT INTO FaturasSaaS
    (tenant_id,plano_id,valor,ciclo,descricao,data_vencimento,periodo_fim,status)
    VALUES (?,?,?,?,?,?,?,'Pendente')`, [arena.id, plano.id, arena.plano_agendado_valor, ciclo, descricao, inicio, fim]);
  await db.runAsync('UPDATE Arenas SET plano_agendado_fatura_id=? WHERE id=?', [insert.lastID, arena.id]);
  return {
    fatura: { id: insert.lastID, plano_nome: plano.nome, valor: arena.plano_agendado_valor, ciclo, descricao,
      data_vencimento: inicio, periodo_fim: fim, status: 'Pendente' },
    criada: true,
  };
}

async function aplicarAgendamento(arena) {
  let resultado;
  try {
    resultado = await emitirFaturaAgendada(arena);
  } catch (error) {
    if (![400, 409].includes(error.status)) throw error;
    await db.runAsync('UPDATE Arenas SET plano_agendado_impedimento=? WHERE id=?', [error.message, arena.id]);
    return null;
  }
  const dia = Number(arena.plano_agendado_inicio.slice(8));
  await db.runAsync(`UPDATE Arenas SET plano_id=?, ciclo_cobranca=?, dia_vencimento=?, trial_expira_em=NULL,
    ${limparAgendamento} WHERE id=?`, [arena.plano_agendado_id, arena.plano_agendado_ciclo, dia, arena.id]);
  return resultado;
}

module.exports = { cotarTroca, validarCapacidade, emitirFaturaAgendada, aplicarAgendamento, limparAgendamento, encerrarAjusteVencido };
