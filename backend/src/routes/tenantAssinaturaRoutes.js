const logger = require('../utils/safeLogger').forModule('tenantAssinaturaRoutes');
const { requirePermission } = require('../utils/permissions');
const { httpError, publicError, simulationAllowed } = require('../utils/security');
const express = require('express');
const router = express.Router();
const db = require('../config/database');
const { verifyToken } = require('../middlewares/auth');
const saasBillingService = require('../services/saasBillingService');
const { contarQuadrasAtivas } = require('../services/arenaPlanService');
const { cotarTroca, validarCapacidade, emitirFaturaAgendada, limparAgendamento } = require('../services/saasPlanChangeService');
const logAuditEvent = require('../utils/auditLogger');
const { formatarCompetencia, calcularProximaDataVencimento, diasEntreDatas, NOMES_MESES } = require('../utils/dateUtils');
const { fimPeriodo, alinharVencimento, duracaoTrial } = require('../services/saasCalendarService');
const subscriptionCancellation = require('../services/saasSubscriptionCancellation');

// Todas as rotas requerem usuário autenticado com perfil Administrador ou Gerente da Arena
router.use(verifyToken);
router.use(requirePermission('subscription.manage'));

router.get('/cancelamento', requirePermission('subscription.cancel'), async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await subscriptionCancellation.resumo(req.user.tenant_id));
  } catch (error) {
    res.status(error.status || 500).json({ error: publicError(error, 'Não foi possível consultar o cancelamento.') });
  }
});

router.post('/cancelamento', requirePermission('subscription.cancel'), require('../middlewares/rateLimiter').recoveryLimiter, async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await subscriptionCancellation.cancelar(req));
  } catch (error) {
    res.status(error.status || 500).json({ error: publicError(error, 'Não foi possível cancelar a assinatura.') });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. GET /api/tenant/assinatura/plano
// Retorna os dados do plano atual da arena, limites, uso e cálculo de vigência/cobertura.
// ─────────────────────────────────────────────────────────────────────────────
function calcularMetricasCoberturaEAssinatura({ arena, todasFaturas, faturasPagas, faturasPendentes, diaVenc, cicloArena, hojeStr }) {
  let coberturaAte = null;
  let proximoVencimento = null;
  let mesesAdiantados = 0;
  let proximaCompetencia = null;

  if (faturasPagas.length > 0) {
    coberturaAte = faturasPagas.map(f => f.cobertura_substituida_em || fimPeriodo(f, diaVenc)).sort().at(-1);
    proximoVencimento = alinharVencimento(coberturaAte, diaVenc);

    const [anoHoje, mesHoje] = hojeStr.split('-').map(Number);
    const [anoCob, mesCob] = coberturaAte.split('-').map(Number);
    const diffMeses = (anoCob - anoHoje) * 12 + (mesCob - mesHoje);
    mesesAdiantados = Math.max(0, diffMeses - 1);
  } else if (arena.trial_expira_em && arena.trial_expira_em > hojeStr) {
    coberturaAte = arena.trial_expira_em;
    proximoVencimento = arena.trial_expira_em;
    mesesAdiantados = 0;
  } else {
    proximoVencimento = calcularProximaDataVencimento(null, diaVenc, cicloArena);
    coberturaAte = null;
    mesesAdiantados = 0;
  }

  let faturaAtual = null;
  if (faturasPendentes.length > 0) {
    faturaAtual = faturasPendentes[0];
    const renovacaoPendente = faturasPendentes.find(f => !f.ajuste_plano);
    if (renovacaoPendente) proximoVencimento = renovacaoPendente.data_vencimento;
    if (proximoVencimento) proximaCompetencia = formatarCompetencia(proximoVencimento, renovacaoPendente?.ciclo || cicloArena);
  } else {
    const ultimaFatura = todasFaturas.length > 0 ? todasFaturas[todasFaturas.length - 1] : null;
    const dataProx = ultimaFatura 
      ? alinharVencimento(fimPeriodo(ultimaFatura, diaVenc), diaVenc)
      : arena.trial_expira_em || calcularProximaDataVencimento(null, diaVenc, cicloArena);
    proximoVencimento = dataProx;
    proximaCompetencia = formatarCompetencia(dataProx, cicloArena);
  }

  return { coberturaAte, proximoVencimento, mesesAdiantados, proximaCompetencia, faturaAtual };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. GET /api/tenant/assinatura/plano
// Retorna os dados do plano atual da arena, limites, uso e cálculo de vigência/cobertura.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/plano', async (req, res) => {
  const tenantId = req.user.tenant_id;
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }

  try {
    const arena = await db.getAsync(`
      SELECT a.id, a.nome, a.status as arena_status, a.dia_vencimento, a.criado_em, a.trial_expira_em, a.ciclo_cobranca,
             a.assinatura_encerra_em, a.assinatura_cancelada_em,
             p.id as plano_id, p.nome as plano_nome, p.max_quadras, p.max_usuarios, p.valor_mensal, p.valor_anual,
             a.plano_agendado_id, a.plano_agendado_ciclo, a.plano_agendado_inicio, a.plano_agendado_valor,
             a.plano_agendado_fatura_id, a.plano_agendado_impedimento, destino.nome AS plano_agendado_nome
      FROM Arenas a
      LEFT JOIN PlanosSaaS p ON a.plano_id = p.id
      LEFT JOIN PlanosSaaS destino ON destino.id = a.plano_agendado_id
      WHERE a.id = ?
    `, [tenantId]);

    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    const quadrasAtivas = await contarQuadrasAtivas(tenantId);
    const countUsuarios = await db.getAsync("SELECT COUNT(*) as total FROM Usuarios WHERE tenant_id = ? AND ativo = 1 AND (perfil IS NULL OR (perfil != 'Cliente' AND perfil != 'cliente'))", [tenantId]);

    const todasFaturas = await db.allAsync(`
      SELECT id, valor, data_vencimento, data_pagamento, status, ciclo, descricao, periodo_fim, ajuste_plano, cobertura_substituida_em
      FROM FaturasSaaS
      WHERE tenant_id = ?
      ORDER BY data_vencimento ASC, id ASC
    `, [tenantId]);

    const faturasCobertura = todasFaturas.filter(f => f.ajuste_plano !== 'proporcional' &&
      (f.ajuste_plano !== 'novo_ciclo' || f.status === 'Paga') && f.status !== 'Cancelada' &&
      (!f.cobertura_substituida_em || f.cobertura_substituida_em > f.data_vencimento));
    const faturasPagas = faturasCobertura.filter(f => f.status === 'Paga');
    const faturasPendentes = todasFaturas.filter(f => f.status === 'Pendente' || f.status === 'Atrasada');

    const diaVenc = arena.dia_vencimento || 10;
    const cicloArena = arena.ciclo_cobranca || 'mensal';
    const hojeStr = require('../utils/dateUtils').getTodayString();
    const diasAteExpirar = diasEntreDatas(hojeStr, arena.trial_expira_em);
    if (diasAteExpirar === null) arena.trial_expira_em = null;
    const diasRestantesTrial = Math.max(0, diasAteExpirar ?? 0);

    const { coberturaAte, proximoVencimento, mesesAdiantados, proximaCompetencia, faturaAtual } = calcularMetricasCoberturaEAssinatura({
      arena,
      todasFaturas: faturasCobertura,
      faturasPagas,
      faturasPendentes,
      diaVenc,
      cicloArena,
      hojeStr
    });

    res.json({
      arena_id: arena.id,
      arena_nome: arena.nome,
      arena_status: arena.assinatura_encerra_em && arena.assinatura_encerra_em <= hojeStr ? 0 : arena.arena_status,
      assinatura_encerra_em: arena.assinatura_encerra_em,
      assinatura_cancelada_em: arena.assinatura_cancelada_em,
      dia_vencimento: arena.dia_vencimento,
      trial_expira_em: arena.trial_expira_em,
      em_trial: diasRestantesTrial > 0,
      dias_restantes_trial: diasRestantesTrial,
      dias_totais_trial: duracaoTrial(arena.criado_em, arena.trial_expira_em, hojeStr),
      ciclo_cobranca: cicloArena,
      cobertura_ate: coberturaAte,
      troca_agendada: arena.plano_agendado_id ? {
        plano_nome: arena.plano_agendado_nome, ciclo: arena.plano_agendado_ciclo, inicio: arena.plano_agendado_inicio,
        valor: arena.plano_agendado_valor / 100, fatura_id: arena.plano_agendado_fatura_id,
        impedimento: arena.plano_agendado_impedimento,
      } : null,
      proximo_vencimento: proximoVencimento,
      meses_adiantados: mesesAdiantados,
      proxima_competencia: proximaCompetencia,
      plano: {
        id: arena.plano_id,
        nome: arena.plano_nome || 'Nenhum',
        valor_mensal: arena.valor_mensal ? arena.valor_mensal / 100 : 0,
        valor_anual: arena.valor_anual ? arena.valor_anual / 100 : 0,
        max_quadras: arena.max_quadras || 0,
        max_usuarios: arena.max_usuarios || 0,
      },
      uso: {
        quadras_usadas: quadrasAtivas,
        usuarios_usados: countUsuarios ? countUsuarios.total : 0,
      },
      fatura_atual: faturaAtual ? { ...faturaAtual, valor: faturaAtual.valor / 100 } : null,
    });
  } catch (err) {
    logger.error('[Tenant Assinatura API Error]', err);
    res.status(500).json({ error: 'Erro ao buscar dados da assinatura.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. GET /api/tenant/assinatura/faturas
// Retorna a lista de faturas do SaaS pertencentes exclusivamente à arena logada com competência.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/faturas', async (req, res) => {
  const tenantId = req.user.tenant_id;
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }

  try {
    const faturas = await db.allAsync(`
      SELECT f.id, f.valor, f.data_vencimento, f.data_pagamento, f.status, f.cancelada_por_encerramento,
             f.gateway_ref, f.copia_cola, f.qr_expira_em, f.metodo_pagamento,
             f.ciclo, f.descricao, f.periodo_fim,
             p.nome as plano_nome
      FROM FaturasSaaS f
      JOIN PlanosSaaS p ON f.plano_id = p.id
      WHERE f.tenant_id = ?
      ORDER BY f.data_vencimento DESC, f.id DESC
    `, [tenantId]);

    const hoje = require('../utils/dateUtils').getTodayString();
    const [anoH, mesH] = hoje.split('-').map(Number);

    const faturasFormatadas = faturas.map(f => {
      const periodoFim = fimPeriodo(f, Number(f.data_vencimento.slice(8, 10)));
      const formatDate = date => date.split('-').reverse().join('/');
      const competencia = `${formatDate(f.data_vencimento)} a ${formatDate(periodoFim)}`;
      const [anoV, mesV] = (f.data_vencimento || hoje).split('-').map(Number);
      const isAntecipada = (anoV > anoH) || (anoV === anoH && mesV > mesH);
      return {
        ...f,
        valor: f.valor / 100,
        periodo_fim: periodoFim,
        competencia,
        antecipada: isAntecipada
      };
    });

    res.json(faturasFormatadas);
  } catch (err) {
    logger.error('[Tenant Assinatura API Error]', err);
    res.status(500).json({ error: 'Erro ao buscar faturas da assinatura.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. POST /api/tenant/assinatura/faturas/:id/gerar-pix
// Gera (ou retorna Pix ativo) para a fatura informada.
// Validação rígida: a fatura DEVE pertencer ao tenant_id do usuário logado!
// ─────────────────────────────────────────────────────────────────────────────
router.get('/faturas/:id/pix', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Fatura inválida.' });
    const invoice = await db.getAsync('SELECT * FROM FaturasSaaS WHERE id=? AND tenant_id=?', [id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ error: 'Fatura não encontrada.' });
    const attempt = await require('../services/saasPixService').consult(id);
    const current = await db.getAsync('SELECT status FROM FaturasSaaS WHERE id=?', [id]);
    let pix = null;
    if (['Pendente', 'Atrasada'].includes(current.status) && attempt?.state === 'pending') {
      try { pix = JSON.parse(attempt.response_json); } catch { /* No usable cached QR. */ }
      if (!pix?.copia_cola || !(Date.parse(pix.expira_em) > Date.now())) pix = null;
    }
    let paymentError;
    try {
      const diagnostic = JSON.parse(attempt?.diagnostic_json || '{}');
      if (diagnostic.category === 'PIX_LEGACY_REVIEW_REQUIRED') {
        const errors = require('../utils/paymentProviderError');
        paymentError = errors.paymentErrorBody(errors.normalizePaymentError(errors.paymentError(diagnostic.category), attempt.id));
      }
    } catch { /* Preserve compatibility with older diagnostics. */ }
    res.json({ status: current.status, pago: current.status === 'Paga', payment_state: attempt?.state || 'none', pix,
      ...(!pix && paymentError ? { payment_error: paymentError } : {}) });
  } catch (error) { res.status(error.status || 500).json(require('../utils/paymentProviderError').paymentErrorBody(error)); }
});

async function gerarPixComFatura(faturaId) {
  try { return await saasBillingService.gerarPixFaturaSaaS(faturaId); }
  catch (error) { error.fatura_id = faturaId; throw error; }
}

router.post('/faturas/:id/gerar-pix', async (req, res) => {
  const tenantId = req.user.tenant_id;
  const faturaId = Number.parseInt(req.params.id, 10);

  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }
  if (isNaN(faturaId)) {
    return res.status(400).json({ error: 'ID de fatura inválido.' });
  }

  try {
    const fatura = await db.getAsync('SELECT tenant_id FROM FaturasSaaS WHERE id = ?', [faturaId]);
    if (!fatura) {
      return res.status(404).json({ error: 'Fatura não encontrada.' });
    }
    if (fatura.tenant_id !== tenantId) {
      return res.status(403).json({ error: 'Acesso negado. Esta fatura não pertence à sua arena.' });
    }

    const pixData = await gerarPixComFatura(faturaId);
    res.json(pixData);
  } catch (err) {
    logger.error('[Tenant Assinatura Gerar Pix Error]', err);
    res.status(err.status || 500).json(require('../utils/paymentProviderError').paymentErrorBody(err, 'Erro ao gerar Pix da fatura.'));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3.1 POST /api/tenant/assinatura/faturas/:id/simular-pagamento
// Simula a liquidação imediata da fatura para fins de teste/demonstração.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/faturas/:id/simular-pagamento', async (req, res) => {
  if (!simulationAllowed()) {
    return res.status(403).json({ error: 'A simulação de pagamentos está desabilitada em ambiente de produção.' });
  }

  const tenantId = req.user.tenant_id;
  const faturaId = Number.parseInt(req.params.id, 10);

  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }
  if (isNaN(faturaId)) {
    return res.status(400).json({ error: 'ID de fatura inválido.' });
  }

  try {
    const fatura = await db.getAsync(`
      SELECT f.id, f.tenant_id, f.plano_id, f.valor, f.status, f.gateway_ref,
             a.nome as arena_nome, a.status as arena_status, p.nome as plano_nome
      FROM FaturasSaaS f
      JOIN Arenas a ON f.tenant_id = a.id
      JOIN PlanosSaaS p ON f.plano_id = p.id
      WHERE f.id = ?
    `, [faturaId]);

    if (!fatura) {
      return res.status(404).json({ error: 'Fatura não encontrada.' });
    }

    if (fatura.tenant_id !== tenantId) {
      logAuditEvent(
        req.user.id,
        'SaaS: Tentativa Não Autorizada de Simulação',
        `Usuário tentou simular pagamento da fatura #${faturaId} de outra arena (Tenant Fatura: ${fatura.tenant_id}, Tenant Usuário: ${tenantId}).`,
        req.headers['x-forwarded-for'] || req.ip
      );
      return res.status(403).json({ error: 'Acesso negado. Esta fatura não pertence à sua arena.' });
    }

    if (fatura.status === 'Cancelada') return res.status(409).json({ error: 'Fatura indisponível para pagamento.' });
    let gatewayRef = fatura.gateway_ref;
    if (!gatewayRef) {
      gatewayRef = `SIM_SAAS_FATURA_${fatura.id}_${Date.now()}`;
      await db.runAsync(`
        UPDATE FaturasSaaS
        SET gateway_ref = ?, metodo_pagamento = 'Pix Online'
        WHERE id = ?
      `, [gatewayRef, fatura.id]);
    }

    const liquidacaoResult = await saasBillingService.liquidarFaturaSaaS(gatewayRef);

    logAuditEvent(
      req.user.id,
      'SaaS: Simulação de Pagamento',
      `Pagamento simulado para fatura #${faturaId} (Plano ${fatura.plano_nome}, R$ ${fatura.valor.toFixed(2)}) da Arena '${fatura.arena_nome}'.`,
      req.headers['x-forwarded-for'] || req.ip
    );

    res.json({
      message: 'Pagamento simulado e aprovado com sucesso!',
      fatura_id: fatura.id,
      status: 'Paga',
      pago: true,
      plano_nome: fatura.plano_nome,
      arena_desbloqueada: liquidacaoResult.arena_desbloqueada,
      plano_atualizado: liquidacaoResult.plano_atualizado,
    });
  } catch (err) {
    logger.error('[Tenant Assinatura Simular Pagamento Error]', err);
    res.status(400).json({ error: require('../utils/security').publicError(err, 'Erro ao processar simulação de pagamento.') });
  }
});

async function verificarStatusMercadoPagoAoVivo(fatura) {
  if (fatura.status === 'Paga' || !fatura.gateway_ref ||
      require('../services/mercadoPagoOrdersSandbox').isOrderId(fatura.gateway_ref)) return null;
  try {
    const token = await saasBillingService.getMasterAccessToken();
    if (token) {
      const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${fatura.gateway_ref}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (mpRes.ok) {
        const mpData = await mpRes.json();
        if (mpData.status === 'approved') {
          const resLiquida = await saasBillingService.liquidarFaturaSaaS(fatura.gateway_ref, mpData);
          const arena = await db.getAsync('SELECT status FROM Arenas WHERE id = ?', [fatura.tenant_id]);
          return {
            fatura_id: fatura.id,
            status: 'Paga',
            data_pagamento: require('../utils/dateUtils').getTodayString(),
            pago: true,
            arena_ativa: arena?.status === 1,
            arena_desbloqueada: resLiquida.arena_desbloqueada
          };
        }
      }
    }
  } catch (mpErr) {
    logger.error('[Status Polling MP Live Check Error]', mpErr.message);
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. GET /api/tenant/assinatura/status-pagamento/:gateway_ref
// Usado pelo Polling do frontend para verificar se o Pix da mensalidade foi pago.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/status-pagamento/:gateway_ref', async (req, res) => {
  const tenantId = req.user.tenant_id;
  const { gateway_ref } = req.params;

  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }

  try {
    let fatura = await db.getAsync(`
      SELECT f.id, f.status, f.data_pagamento, f.tenant_id, f.gateway_ref, a.status as arena_status
      FROM FaturasSaaS f
      JOIN Arenas a ON f.tenant_id = a.id
      WHERE f.gateway_ref = ? OR f.id = ?
    `, [gateway_ref, gateway_ref]);

    if (!fatura) {
      return res.status(404).json({ error: 'Fatura não encontrada.' });
    }
    if (fatura.tenant_id !== tenantId) {
      return res.status(403).json({ error: 'Acesso negado.' });
    }

    await require('../services/saasPixService').consult(fatura.id);
    fatura = { ...fatura, ...await db.getAsync('SELECT status,data_pagamento,gateway_ref FROM FaturasSaaS WHERE id=?', [fatura.id]) };
    const liveApproved = await verificarStatusMercadoPagoAoVivo(fatura);
    if (liveApproved) {
      return res.json(liveApproved);
    }

    const recheckArena = await db.getAsync('SELECT status FROM Arenas WHERE id = ?', [tenantId]);

    res.json({
      fatura_id: fatura.id,
      status: fatura.status,
      data_pagamento: fatura.data_pagamento,
      pago: fatura.status === 'Paga',
      arena_ativa: recheckArena ? recheckArena.status === 1 : fatura.arena_status === 1,
    });
  } catch (err) {
    logger.error('[Tenant Assinatura Status Polling Error]', err);
    res.status(500).json({ error: 'Erro ao consultar status do pagamento.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GET /api/tenant/assinatura/planos-disponiveis
// Retorna a lista de todos os planos SaaS disponíveis para upgrade/troca.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/planos-disponiveis', async (req, res) => {
  try {
    const planos = await db.allAsync(`
      SELECT id, nome, max_quadras, max_usuarios, valor_mensal, valor_anual
      FROM PlanosSaaS
      ORDER BY valor_mensal ASC
    `);
    res.json(planos.map(p => ({ ...p, valor_mensal: p.valor_mensal / 100, valor_anual: p.valor_anual / 100 })));
  } catch (err) {
    logger.error('[Tenant Assinatura Planos Error]', err);
    res.status(500).json({ error: 'Erro ao buscar planos disponíveis.' });
  }
});

function resumoTroca(c) {
  return {
    tipo: c.tipo, plano_nome: c.destino.nome, ciclo: c.ciclo, valor_centavos: c.valor,
    recorrencia_centavos: c.integral, credito_centavos: c.credito, inicio: c.inicio, fim: c.fim,
  };
}

router.post('/prever-troca', async (req, res) => {
  try {
    const { plano_id, ciclo, momento } = req.body;
    const cotacao = await cotarTroca(req.user.tenant_id, plano_id, ciclo, momento);
    await validarCapacidade(req.user.tenant_id, cotacao.destino);
    res.json(resumoTroca(cotacao));
  } catch (err) {
    res.status(err.status || 500).json({ error: publicError(err, 'Não foi possível calcular a troca de plano.') });
  }
});

router.delete('/troca-agendada', async (req, res) => {
  try {
    await db.transaction(async () => {
      const arena = await db.getAsync('SELECT * FROM Arenas WHERE id=?', [req.user.tenant_id]);
      if (!arena?.plano_agendado_id) return;
      if (arena.plano_agendado_fatura_id) {
        throw httpError(409, 'Já existe uma fatura vinculada à troca. Entre em contato para regularizar a alteração.');
      }
      await db.runAsync(`UPDATE Arenas SET ${limparAgendamento} WHERE id=?`, [arena.id]);
    });
    res.status(204).end();
  } catch (err) {
    res.status(err.status || 500).json({ error: publicError(err, 'Não foi possível cancelar o agendamento.') });
  }
});

router.post('/solicitar-upgrade', async (req, res) => {
  const tenantId = req.user.tenant_id;
  const { plano_id, ciclo, momento, valor_confirmado_centavos, inicio_confirmado, tipo_confirmado } = req.body;
  if (!tenantId || !plano_id) return res.status(400).json({ error: 'Informe o plano desejado.' });

  try {
    const { cotacao, fatura } = await db.transaction(async () => {
      const cotacao = await cotarTroca(tenantId, plano_id, ciclo, momento);
      await validarCapacidade(tenantId, cotacao.destino);
      if ((valor_confirmado_centavos !== undefined && valor_confirmado_centavos !== cotacao.valor) ||
          (inicio_confirmado !== undefined && inicio_confirmado !== cotacao.inicio) ||
          (tipo_confirmado !== undefined && tipo_confirmado !== cotacao.tipo)) {
        throw httpError(409, 'O valor ou a vigência da troca mudou. Consulte os planos e confirme novamente.');
      }
      if (cotacao.arena.plano_agendado_id) {
        if (cotacao.tipo === 'agendada' && cotacao.destino.id === cotacao.arena.plano_agendado_id &&
            cotacao.ciclo === cotacao.arena.plano_agendado_ciclo &&
            cotacao.inicio === cotacao.arena.plano_agendado_inicio &&
            cotacao.valor === cotacao.arena.plano_agendado_valor) return { cotacao };
        throw httpError(409, 'Cancele a troca agendada antes de solicitar outra alteração.');
      }
      if (cotacao.tipo === 'agendada') {
        await db.runAsync(`UPDATE Arenas SET plano_agendado_id=?, plano_agendado_ciclo=?,
          plano_agendado_inicio=?, plano_agendado_valor=? WHERE id=?`,
        [cotacao.destino.id, cotacao.ciclo, cotacao.inicio, cotacao.valor, tenantId]);
        return { cotacao };
      }
      if (cotacao.existente) return { cotacao, fatura: cotacao.existente };
      if (cotacao.tipo === 'proporcional' && cotacao.valor === 0) {
        await db.runAsync('UPDATE Arenas SET plano_id=? WHERE id=?', [cotacao.destino.id, tenantId]);
        return { cotacao };
      }
      const descricao = cotacao.tipo === 'proporcional'
        ? `Upgrade para ${cotacao.destino.nome} (diferença proporcional)`
        : `Assinatura Plano ${cotacao.destino.nome} (${cotacao.ciclo === 'anual' ? 'Anual - 12 meses' : 'Mensal'})`;
      const result = await db.runAsync(`INSERT INTO FaturasSaaS
        (tenant_id,plano_id,valor,ciclo,descricao,data_vencimento,periodo_fim,ajuste_plano,ajuste_valido_ate,status)
        VALUES (?,?,?,?,?,?,?,?,?,'Pendente')`, [tenantId, cotacao.destino.id, cotacao.valor, cotacao.ciclo,
        descricao, cotacao.inicio, cotacao.fim, cotacao.tipo === 'integral' ? null : cotacao.tipo,
        cotacao.tipo === 'integral' ? null : cotacao.cobertura]);
      await db.runAsync('UPDATE Arenas SET fatura_plano_pendente_id=? WHERE id=?', [result.lastID, tenantId]);
      return { cotacao, fatura: { id: result.lastID, descricao } };
    });

    const pix = fatura ? await gerarPixComFatura(fatura.id) : undefined;
    logAuditEvent(req.user.id, 'SaaS: Solicitação de Troca de Plano',
      `Arena #${tenantId}: ${cotacao.destino.nome}, ${cotacao.ciclo}, ${cotacao.tipo}, início ${cotacao.inicio}.`,
      req.headers['x-forwarded-for'] || req.ip);
    res.json({ ...resumoTroca(cotacao), valor: cotacao.valor / 100,
      fatura_id: fatura?.id, descricao: fatura?.descricao, pix });
  } catch (err) {
    logger.error('[Solicitar Troca de Plano Error]', err);
    res.status(err.status || 400).json({ ...require('../utils/paymentProviderError').paymentErrorBody(err, 'Erro ao processar a troca de plano.'), fatura_id: err.fatura_id });
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// 7.1 POST /api/tenant/assinatura/adiantar-fatura
// Permite que o gestor gere e pague a próxima fatura do plano antecipadamente.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/adiantar-fatura', async (req, res) => {
  const tenantId = req.user.tenant_id;
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }

  try {
    const { arena, planoNome, ciclo, valorFinal, faturaId, dataVencimento, descricaoFinal } = await db.transaction(async () => {
      const arena = await db.getAsync(`
        SELECT a.*,
               p.id as plano_id_real, p.nome as plano_nome, p.valor_mensal, p.valor_anual
        FROM Arenas a
        JOIN PlanosSaaS p ON a.plano_id = p.id
        WHERE a.id = ?
      `, [tenantId]);

      if (!arena) {
        throw require('../utils/security').httpError(404, 'Arena ou plano não encontrado.');
      }

      if (arena.assinatura_encerra_em) throw httpError(409, 'A renovação está cancelada. Consulte as faturas já emitidas.');

      if (arena.plano_agendado_id) {
        const { fatura } = await emitirFaturaAgendada(arena);
        if (fatura.status === 'Paga') throw httpError(409, 'A primeira mensalidade do plano agendado já está paga.');
        const plano = await db.getAsync('SELECT nome FROM PlanosSaaS WHERE id=?', [arena.plano_agendado_id]);
        return { arena, planoNome: plano.nome, ciclo: fatura.ciclo, valorFinal: fatura.valor, faturaId: fatura.id,
          dataVencimento: fatura.data_vencimento, descricaoFinal: fatura.descricao };
      }

      let ciclo = arena.ciclo_cobranca || 'mensal';
      let planoNome = arena.plano_nome;
      let valorFinal = arena.valor_mensal;

      if (ciclo === 'anual') {
        valorFinal = arena.valor_anual * 12;
      }

      // 1. Verificar se já existe uma fatura pendente/atrasada (Idempotência)
      let faturaPendente = await db.getAsync(`
        SELECT f.id, f.valor, f.plano_id, f.status, f.data_vencimento, f.ciclo, f.descricao, p.nome AS plano_nome
        FROM FaturasSaaS f LEFT JOIN PlanosSaaS p ON p.id = f.plano_id
        WHERE f.tenant_id = ? AND f.status IN ('Pendente', 'Atrasada')
        ORDER BY f.data_vencimento ASC, f.id ASC
        LIMIT 1
      `, [tenantId]);

      let faturaId;
      let dataVencimento;
      let descricaoFinal;

      if (faturaPendente) {
        // Reutiliza a fatura pendente existente
        faturaId = faturaPendente.id;
        valorFinal = faturaPendente.valor;
        ciclo = faturaPendente.ciclo || 'mensal';
        planoNome = faturaPendente.plano_nome || 'Plano da fatura';
        dataVencimento = faturaPendente.data_vencimento;
        descricaoFinal = faturaPendente.descricao || `Assinatura Plano ${planoNome} - ${formatarCompetencia(dataVencimento, ciclo)}`;
      } else {
        if (!Number.isSafeInteger(valorFinal) || valorFinal <= 0) {
          throw require('../utils/security').httpError(409, 'Preço indisponível para este ciclo. Solicite a configuração do plano antes de antecipar.');
        }
        // Busca a última fatura existente da arena para avançar +1 ciclo a partir dela
        const ultimaFaturaExistente = await db.getAsync(`
          SELECT data_vencimento, ciclo, periodo_fim
          FROM FaturasSaaS
          WHERE tenant_id = ? AND status IN ('Paga', 'Pendente', 'Atrasada')
            AND ajuste_plano IS NOT 'proporcional' AND cobertura_substituida_em IS NULL
          ORDER BY periodo_fim DESC, data_vencimento DESC, id DESC
          LIMIT 1
        `, [tenantId]);

        let dia = arena.dia_vencimento || 10;
        if (ultimaFaturaExistente && ultimaFaturaExistente.data_vencimento) {
          // Avança exatamente 1 ciclo a partir da última fatura registrada
          dataVencimento = alinharVencimento(fimPeriodo(ultimaFaturaExistente, dia), dia);
        } else {
          // Primeira fatura da arena: calcula a partir da data atual
          dataVencimento = arena.trial_expira_em || require('../utils/dateUtils').getTodayString();
          dia = Number(dataVencimento.slice(8, 10));
          await db.runAsync('UPDATE Arenas SET dia_vencimento = ? WHERE id = ?', [dia, tenantId]);
        }

        const competenciaNome = formatarCompetencia(dataVencimento, ciclo);
        descricaoFinal = `Assinatura Plano ${arena.plano_nome} - ${competenciaNome} (Antecipada)`;

        // Insere nova fatura antecipada
        const result = await db.runAsync(`
          INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, ciclo, descricao, data_vencimento, periodo_fim, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'Pendente')
        `, [tenantId, arena.plano_id, valorFinal, ciclo, descricaoFinal, dataVencimento,
          calcularProximaDataVencimento(dataVencimento, dia, ciclo)]);
        faturaId = result.lastID;
      }

      // 2. Gerar cobrança Pix
      return { arena, planoNome, ciclo, valorFinal, faturaId, dataVencimento, descricaoFinal };
    });

    const pixData = await gerarPixComFatura(faturaId);

    // 3. Log de auditoria
    logAuditEvent(
      req.user.id,
      'SaaS: Adiantamento de Fatura',
      `Arena '${arena.nome}' (ID: ${tenantId}) solicitou adiantamento da fatura #${faturaId} de R$ ${(valorFinal / 100).toFixed(2)} (Vencimento: ${dataVencimento}, Descrição: ${descricaoFinal}).`,
      req.headers['x-forwarded-for'] || req.ip
    );

    res.json({
      fatura_id: faturaId,
      valor: valorFinal / 100,
      ciclo: ciclo,
      descricao: descricaoFinal,
      data_vencimento: dataVencimento,
      competencia: formatarCompetencia(dataVencimento, ciclo),
      plano_nome: planoNome,
      pix: pixData
    });
  } catch (err) {
    logger.error('[Adiantar Fatura Error]', err);
    res.status(err.status || 400).json({ ...require('../utils/paymentProviderError').paymentErrorBody(err, 'Erro ao processar adiantamento de fatura.'), fatura_id: err.fatura_id });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. GET /api/tenant/assinatura/faturas/:id/recibo
// Retorna os dados completos da fatura liquidada para visualização/impressão do recibo.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/faturas/:id/recibo', async (req, res) => {
  const tenantId = req.user.tenant_id;
  const faturaId = Number.parseInt(req.params.id, 10);

  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant ID não associado ao usuário.' });
  }

  try {
    const fatura = await db.getAsync(`
      SELECT f.id, f.valor, f.data_vencimento, f.data_pagamento, f.status,
             f.gateway_ref, f.metodo_pagamento, f.ciclo, f.descricao, f.periodo_fim,
             p.nome as plano_nome, p.max_quadras, p.max_usuarios,
             a.nome as arena_nome, a.email as arena_email, a.telefone as arena_telefone, a.endereco as arena_endereco, a.slug as arena_slug
      FROM FaturasSaaS f
      JOIN PlanosSaaS p ON f.plano_id = p.id
      JOIN Arenas a ON f.tenant_id = a.id
      WHERE f.id = ? AND f.tenant_id = ?
    `, [faturaId, tenantId]);

    if (!fatura) {
      return res.status(404).json({ error: 'Fatura não encontrada.' });
    }
    if (!fatura.status || fatura.status.toLowerCase() !== 'paga') {
      return res.status(400).json({ error: 'O recibo só fica disponível após a confirmação do pagamento.' });
    }

    const valorNumerico = Number(fatura.valor) / 100;

    res.json({
      recibo_numero: `REC-${String(fatura.id).padStart(6, '0')}`,
      data_emissao: new Date().toISOString(),
      fatura: {
        id: fatura.id,
        valor: valorNumerico,
        ciclo: fatura.ciclo || 'mensal',
        descricao: fatura.descricao || `Assinatura Plano ${fatura.plano_nome}`,
        data_vencimento: fatura.data_vencimento,
        periodo_fim: fimPeriodo(fatura, Number(fatura.data_vencimento.slice(8, 10))),
        data_pagamento: fatura.data_pagamento,
        metodo_pagamento: fatura.metodo_pagamento || null,
        gateway_ref: fatura.gateway_ref || null,
        status: fatura.status
      },
      plano: {
        nome: fatura.plano_nome,
        max_quadras: fatura.max_quadras,
        max_usuarios: fatura.max_usuarios
      },
      arena: {
        nome: fatura.arena_nome,
        email: fatura.arena_email,
        telefone: fatura.arena_telefone,
        endereco: fatura.arena_endereco,
        slug: fatura.arena_slug
      },
      emissor: {
        empresa: process.env.BILLING_ISSUER_NAME || null,
        cnpj: process.env.BILLING_ISSUER_CNPJ || null,
        suporte: process.env.BILLING_SUPPORT_EMAIL || null
      }
    });
  } catch (err) {
    logger.error('[Tenant Assinatura Recibo Error]', err);
    res.status(500).json({ error: 'Erro ao gerar recibo da fatura.' });
  }
});

module.exports = router;
